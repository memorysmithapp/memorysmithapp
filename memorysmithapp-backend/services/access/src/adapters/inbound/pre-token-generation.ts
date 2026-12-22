/**
 * The pre-token-generation trigger (INV-02).
 *
 * It is where the ACTIVE SUBSCRIPTION becomes a signed claim, and it is the
 * only place in the system that decides which subscription a session acts for.
 * Everything downstream reads the claim and never asks again, which is what
 * makes RN-SUB-002 hold: no request can name a subscription.
 *
 * It reads the LINKS of the user, which is exception 1 of INV-01, and the
 * status from the META item of the chosen subscription. Two consequences are
 * deliberate:
 *
 *  - A user with no link gets NO SUBSCRIPTION claim, and a session with no
 *    such claim reaches no workspace, notebook or note.
 *  - A member of `platform-admin` gets NO SUBSCRIPTION claim EITHER, whatever
 *    links it holds (INV-12, RN-SUB-016). An operator account is meant to hold
 *    none, and this is what keeps the impossibility structural if one ever
 *    does: the group only takes the claim away, never grants anything.
 *  - The status travels inside the token and therefore AGES WITH IT: a
 *    suspension takes effect on the next refresh. The delay is declared, and
 *    it is the same nature as the five minutes of the authorizer cache.
 *  - A member's storage of the enterprise subscription (#707) carries the
 *    status of its own META combined with the enterprise subscription's: while
 *    the enterprise subscription grants no access, the claim is its status,
 *    whatever the storage's says (RN-SUB-033).
 *
 * On an installation with the organization's identity provider it also takes
 * the face of a federated person again on every sign-in, never on a refresh
 * of the token (RN-ACC-046, #561), and nothing of that ever changes the
 * claims or fails the token.
 *
 * A refresh never reaches the provider, so on an installation that declares
 * its directory (`IDP_DIRECTORY`, only `entra` implemented) it asks that
 * directory, on every refresh of a federated account, whether the person is
 * still there and enabled, and refuses the token when the directory says they
 * are not (RN-ACC-047), ending every session of the account first (#739). A
 * directory it cannot ask refuses nothing.
 */

import { annotate, errorFieldsOf, observe } from '@memorysmithapp/observability';
import { DynamoDBClient } from '@aws-sdk/client-dynamodb';
import {
  AdminUserGlobalSignOutCommand,
  CognitoIdentityProviderClient,
} from '@aws-sdk/client-cognito-identity-provider';
import { GetSecretValueCommand, SecretsManagerClient } from '@aws-sdk/client-secrets-manager';
import { DynamoDBDocumentClient, GetCommand, QueryCommand } from '@aws-sdk/lib-dynamodb';
import { bytesSupport, PICTURE_MIME_TYPES } from '@memorysmithapp/contracts';
import { SubscriptionContext, UserId } from '@memorysmithapp/kernel';
import { SettleFreeSeat, type SignInLink } from '../../application/free.js';
import { AcceptMemberInvitation } from '../../application/member-invitations.js';
import { DynamoMemberInvitations } from '../outbound/dynamodb/DynamoMemberInvitations.js';
import { DynamoEnterprise } from '../outbound/dynamodb/DynamoEnterprise.js';
import { DynamoFreeSubscription } from '../outbound/dynamodb/DynamoFreeSubscription.js';
import {
  DynamoAvatarRepository,
  DynamoOnboarding,
  DynamoPlatformAdmin,
  DynamoShareRepository,
  DynamoUserLinkRepository,
} from '../outbound/dynamodb/DynamoAccess.js';
import { NULL_OUTBOX_SINK } from '../outbound/dynamodb/items.js';
import { CognitoAccountDirectory } from '../outbound/cognito/CognitoAccountDirectory.js';
import { noticesOf } from '../outbound/mail/MailedPlatformNotices.js';
import { refusesRefresh, type DirectoryStatus } from '../../application/directory-status.js';
import { RefreshFederatedFace, type DirectoryPictures } from '../../application/federated-face.js';
import { Email } from '../../domain/values.js';
import { GraphDirectoryPictures, type GraphApp } from '../outbound/graph/GraphDirectoryPictures.js';
import { GraphDirectoryStatus } from '../outbound/graph/GraphDirectoryStatus.js';
import { GooglePicture, googlePictureUrl } from '../outbound/google/GooglePicture.js';

interface TriggerEvent {
  triggerSource?: string;
  userPoolId?: string;
  userName?: string;
  request: {
    userAttributes: Record<string, string>;
    groupConfiguration?: { groupsToOverride?: string[] };
  };
  response?: unknown;
}

const PLATFORM_ADMIN = 'platform-admin';

const db = DynamoDBDocumentClient.from(new DynamoDBClient({}));
const tableName = process.env['ACCESS_TABLE'] ?? '';

/**
 * One line per token issued, named by the trigger that asked for it and
 * carrying the person's identifier and nothing of their attributes.
 */
export function handler(event: TriggerEvent): Promise<TriggerEvent> {
  const userId = event.request.userAttributes['sub'];
  return observe(
    {
      operation: String((event as { triggerSource?: unknown }).triggerSource ?? 'TokenGeneration'),
      ...(userId ? { userId } : {}),
    },
    () => claimsOf(event),
  );
}

async function claimsOf(event: TriggerEvent): Promise<TriggerEvent> {
  const userId = event.request.userAttributes['sub'];
  // Who the person is travels with EVERY token, subscription or not. The
  // access token carries no email of its own, and without it the API can only
  // invent an address from the identifier, which is what the screens would
  // then show the person as their own name.
  const identity: Record<string, string> = {};
  const email = event.request.userAttributes['email'];
  const name = event.request.userAttributes['name'];
  if (email) identity['email'] = email;
  if (name) identity['name'] = name;

  if (event.triggerSource === 'TokenGeneration_RefreshTokens') {
    await refuseWhoLeftTheDirectory(event);
  }

  if (!userId || !tableName) return withClaims(event, identity);
  if (event.request.groupConfiguration?.groupsToOverride?.includes(PLATFORM_ADMIN)) {
    return withClaims(event, identity);
  }

  const links = await db.send(
    new QueryCommand({
      TableName: tableName,
      KeyConditionExpression: 'PK = :pk AND begins_with(SK, :prefix)',
      ExpressionAttributeValues: { ':pk': `USER#${userId}`, ':prefix': 'SUB#' },
    }),
  );
  let items = links.Items ?? [];
  // The open edition settles the free subscription first (#705): a person with
  // no subscription of their own takes a seat of it, and one whose own has
  // started leaves it. Only a person of a provider ever takes one: the only
  // accounts with a password are the platform administrator's and, on the
  // project's staging, the functional suite's. A sign-in it cannot settle
  // goes on as the links were.
  if (process.env['FREE'] === 'on' && isFederated(event.request.userAttributes)) {
    items = await settledFree(event, userId, items).catch(() => items);
  }
  if (items.length === 0) return withClaims(event, identity);

  // One link is marked as the default and is assumed when no other choice is
  // recorded (RN-SUB-012). Switching is an explicit act that flips this flag
  // and takes a new token (RN-SUB-013).
  const chosen = items.find((item) => item['isDefault'] === true) ?? items[0];
  const subscriptionId = String(chosen?.['subscriptionId'] ?? '');
  if (!subscriptionId) return withClaims(event, identity);

  const meta = await db.send(
    new GetCommand({ TableName: tableName, Key: { PK: `S#${subscriptionId}`, SK: 'META' } }),
  );
  const status = await combinedStatus(meta.Item);

  if (process.env['FACES'] === 'on' && event.triggerSource !== 'TokenGeneration_RefreshTokens') {
    await refreshFace(event.request.userAttributes, userId, subscriptionId, status);
    if (meta.Item?.['enterpriseId']) await refreshMemberName(userId, name);
  }

  return withClaims(event, {
    ...identity,
    subscription_id: subscriptionId,
    subscription_status: status,
  });
}

const GRANTING = new Set(['trial', 'active']);

/**
 * The status the token carries for a subscription (RN-SUB-033): its own, or,
 * for a member's storage of the enterprise subscription (#707), the
 * enterprise subscription's while that one grants no access. A storage whose
 * enterprise subscription cannot be found keeps its own.
 */
export async function combinedStatus(meta: Record<string, unknown> | undefined): Promise<string> {
  const own = String(meta?.['status'] ?? 'pending_approval');
  const enterpriseId = meta?.['enterpriseId'];
  if (typeof enterpriseId !== 'string' || enterpriseId === '') return own;
  const enterprise = await db.send(
    new GetCommand({ TableName: tableName, Key: { PK: `S#${enterpriseId}`, SK: 'META' } }),
  );
  const governing = enterprise.Item?.['status'];
  if (typeof governing !== 'string' || GRANTING.has(governing)) return own;
  return governing;
}

/**
 * The links of the person after the free subscription is settled, each with
 * the status of the subscription it reaches, which the settling reads.
 */
async function settledFree(
  event: TriggerEvent,
  userId: string,
  items: Record<string, unknown>[],
): Promise<Record<string, unknown>[]> {
  const user = UserId.create(userId);
  if (!user.ok) return items;
  const links: SignInLink[] = [];
  for (const item of items) {
    const subscriptionId = String(item['subscriptionId'] ?? '');
    const meta = await db.send(
      new GetCommand({ TableName: tableName, Key: { PK: `S#${subscriptionId}`, SK: 'META' } }),
    );
    links.push({
      subscriptionId,
      isOwner: item['isOwner'] === true,
      isDefault: item['isDefault'] === true,
      status: String(meta.Item?.['status'] ?? 'pending_approval'),
    });
  }
  const accepted = await acceptedInvitation(event, user.value, links);
  const directory = event.userPoolId ? new CognitoAccountDirectory(event.userPoolId, '') : null;
  const settled = await new SettleFreeSeat(
    new DynamoFreeSubscription(db, tableName, NULL_OUTBOX_SINK),
    new DynamoUserLinkRepository(db, tableName),
    noticesOf(process.env, async () => (directory ? directory.platformAdministrators() : [])),
  ).execute({ user: user.value, links: accepted });
  return settled.map((link) => ({ ...link }));
}

/**
 * The links of the person after the invitation their address has open, if any,
 * is accepted (#741, RN-SUB-038): their own subscription started, before the
 * free one is settled, so that they leave it or never take a seat.
 *
 * The address is the provider's word: only a person of a provider gets here,
 * and no client of the pool may change an address (none asks for
 * `aws.cognito.signin.user.admin`). A failure leaves the invitation open for
 * the next sign-in, and is named on the line of this one.
 */
async function acceptedInvitation(
  event: TriggerEvent,
  user: UserId,
  links: SignInLink[],
): Promise<SignInLink[]> {
  const email = Email.create(event.request.userAttributes['email'] ?? '');
  if (!email.ok) return links;
  try {
    return await new AcceptMemberInvitation({
      store: new DynamoMemberInvitations(db, tableName),
      onboarding: new DynamoOnboarding(db, tableName, NULL_OUTBOX_SINK),
      platform: new DynamoPlatformAdmin(db, tableName, NULL_OUTBOX_SINK),
      links: new DynamoUserLinkRepository(db, tableName),
      shares: new DynamoShareRepository(db, tableName, NULL_OUTBOX_SINK),
    }).execute({ user, email: email.value, links });
  } catch (error) {
    annotate(errorFieldsOf(error));
    return links;
  }
}

/** Whether the account is held through the organization's provider: it names a linked identity. */
export function isFederated(attributes: Record<string, string | undefined>): boolean {
  try {
    const identities: unknown = JSON.parse(attributes['identities'] ?? '[]');
    return Array.isArray(identities) && identities.length > 0;
  } catch {
    return false;
  }
}

let secret: Promise<string> | null = null;

/**
 * The app of the provider in Microsoft Graph, when the provider is Entra ID
 * and the installation named its tenant, or none. The secret is the
 * provider's own, read once per container and read again after a failure.
 */
function graphApp(): GraphApp | null {
  const tenant = process.env['PICTURES_TENANT'];
  const secretId = process.env['PICTURES_SECRET_ID'];
  if (!tenant || !secretId) return null;
  return {
    tenant,
    clientId: process.env['PICTURES_CLIENT_ID'] ?? '',
    secret: () =>
      (secret ??= new SecretsManagerClient({})
        .send(new GetSecretValueCommand({ SecretId: secretId }))
        .then((found) => found.SecretString ?? '')
        .catch((error: unknown) => {
          secret = null;
          throw error;
        })),
  };
}

/**
 * Where the face of a federated person comes from: the organization's Entra
 * ID when the installation names its tenant, the photo of a Google account
 * otherwise (#705), or nowhere, which gives the initials.
 */
function directory(attributes: Record<string, string>): DirectoryPictures | null {
  const app = graphApp();
  if (app) return new GraphDirectoryPictures(app);
  const picture = attributes['picture'];
  if (!picture) return null;
  const google = googlePictureUrl(picture);
  // A Microsoft personal account sends the address of its photo in Graph,
  // which only a token of the person's own reads, and the pool hands none to
  // a trigger: that sign-in draws the initials, never the photo another
  // provider of the same account gave before.
  return google ? new GooglePicture(google) : NO_PICTURE;
}

/** The provider of this sign-in keeps a photo MemorySmith cannot read. */
const NO_PICTURE: DirectoryPictures = { pictureOf: async () => ({ kind: 'none' }) };

/**
 * The directory the installation declares (`IDP_DIRECTORY`, RN-ACC-047), by
 * its adapter: Microsoft Entra ID asked through Graph, the one implemented,
 * or none, and then a refresh asks nobody. Another provider is one adapter.
 */
export function declaredDirectory(): DirectoryStatus | null {
  switch (process.env['DIRECTORY']) {
    case 'entra': {
      const app = graphApp();
      return app ? new GraphDirectoryStatus(app) : null;
    }
    default:
      return null;
  }
}

/**
 * Refuses the refresh of a federated account whose person the directory no
 * longer holds or has disabled (RN-ACC-047). The pool answers the refresh
 * with the error, the interface signs the person out, and the connector's
 * client has to connect again, through a provider that refuses them.
 */
async function refuseWhoLeftTheDirectory(event: TriggerEvent): Promise<void> {
  const attributes = event.request.userAttributes;
  if (!isFederated(attributes)) return;
  const directory = declaredDirectory();
  const email = Email.create(attributes['email'] ?? '');
  if (!directory || !email.ok) return;
  const standing = await directory.standingOf(email.value);
  if (refusesRefresh(standing)) {
    await endEverySession(event);
    throw new Error(
      standing === 'gone'
        ? 'The directory of the organization no longer holds this person'
        : 'The directory of the organization has disabled this person',
    );
  }
}

const cognito = new CognitoIdentityProviderClient({});

/**
 * Revokes every refresh token of the account before the refusal (#739). The
 * token endpoint answers a trigger that failed with an error the interface
 * cannot tell from a trigger that failed for a moment, which it tries again
 * (#525), and so would the client of a connector; a revoked refresh token is
 * answered `invalid_grant`, which ends the session at the next try, and the
 * trigger is not called again. A failure leaves the refusal as it is.
 */
async function endEverySession(event: TriggerEvent): Promise<void> {
  if (!event.userPoolId || !event.userName) return;
  try {
    await cognito.send(
      new AdminUserGlobalSignOutCommand({
        UserPoolId: event.userPoolId,
        Username: event.userName,
      }),
    );
  } catch {
    // The refresh is refused all the same; the interface ends it later (#525).
  }
}

/**
 * The face of a federated person in the subscription this session acts for,
 * keyed by the subscription the links just named (INV-01, INV-02). A failure
 * is swallowed: the face is never a reason to refuse a sign-in.
 */
async function refreshFace(
  attributes: Record<string, string>,
  userId: string,
  subscriptionId: string,
  status: string,
): Promise<void> {
  if (!isFederated(attributes)) return;
  const email = Email.create(attributes['email'] ?? '');
  const context = SubscriptionContext.fromClaims({
    sub: userId,
    subscription_id: subscriptionId,
    subscription_status: status,
  });
  if (!email.ok || !context.ok) return;
  try {
    await new RefreshFederatedFace(
      new DynamoAvatarRepository(context.value, db, tableName),
      directory(attributes),
      { accepted: PICTURE_MIME_TYPES, supports: bytesSupport },
    ).execute({ person: context.value.userId, email: email.value });
  } catch {
    // The token is issued as it would have been; the next sign-in tries again.
  }
}

/**
 * The name a member of the enterprise subscription is found by (#738), kept on
 * their item under it so a search of the members reads no account of the
 * pool; written only when it changed. A failure is swallowed: the name is
 * never a reason to refuse a sign-in.
 */
async function refreshMemberName(userId: string, name: string | undefined): Promise<void> {
  const user = UserId.create(userId);
  if (!user.ok || !name?.trim()) return;
  try {
    await new DynamoEnterprise(db, tableName, NULL_OUTBOX_SINK).rename(user.value, name.trim());
  } catch {
    // The member keeps the name they had; the next sign-in tries again.
  }
}

function withClaims(event: TriggerEvent, claims: Record<string, string>): TriggerEvent {
  event.response = {
    claimsAndScopeOverrideDetails: {
      idTokenGeneration: { claimsToAddOrOverride: claims },
      accessTokenGeneration: { claimsToAddOrOverride: claims },
    },
  };
  return event;
}
