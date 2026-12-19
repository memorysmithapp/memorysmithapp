/**
 * The maintenance job of the accounts of an open installation (#705). It
 * lists by default, and changes something only with --apply.
 *
 *   pnpm tools accounts --environment production [--days 7] [--idle-days 30] [--apply]
 *
 * Two kinds of account are looked for:
 *
 * - **Accounts that never signed in** within `--days` of their creation (7):
 *   one still waiting for its first password (an invitation of an enterprise
 *   installation, or of before #705), and one an open installation invited
 *   whose person never signed in with a provider, read off the invitations
 *   the core records and the identity linked to the account. With --apply
 *   each subscription it owns is cancelled through the route of the platform,
 *   never deleted (INV-11), its links go, then the account, and then the
 *   record of its invitation. This is how an invitation stops holding after
 *   its 7 days. The record of an invitation that was accepted goes too.
 * - **People of the free subscription with no activity** for more than
 *   `--idle-days` (30), by the day of their last request. With --apply their
 *   seat comes back, through the route of the platform, which takes their link
 *   to the free subscription away; signing in again gives them one, if a seat
 *   is free.
 *
 * It never runs by itself on any installation: whoever operates one runs it,
 * and on production only on the owner's go-ahead in the session. It signs in
 * as the platform administrator for the routes of the platform, and reads the
 * pool and the links with the credentials of the account of the environment.
 */

import {
  AdminDeleteUserCommand,
  AdminGetUserCommand,
  ListUsersCommand,
  ListUsersInGroupCommand,
  type UserType,
} from '@aws-sdk/client-cognito-identity-provider';
import {
  DeleteItemCommand,
  DynamoDBClient,
  QueryCommand,
  type AttributeValue,
} from '@aws-sdk/client-dynamodb';
import { unmarshall } from '@aws-sdk/util-dynamodb';
import { parseArgs } from 'node:util';
import { physicalNameOf } from './lib/environments.js';
import {
  FREE_SUBSCRIPTION_ID,
  hasLinkedIdentity,
  idlePeople,
  invitationVerdict,
  neverSignedIn,
  parseDays,
  type FreePerson,
  type Invitation,
  type InvitedAccount,
  type PoolUser,
} from './lib/free.js';
import { adminSession, fail, platformEnvironment, Prompts, say } from './lib/platform.js';

const { values } = parseArgs({
  options: {
    environment: { type: 'string', default: 'staging' },
    days: { type: 'string', default: '7' },
    'idle-days': { type: 'string', default: '30' },
    apply: { type: 'boolean', default: false },
  },
});
const days = parseDays(values.days, '--days');
if (!days.ok) fail(days.error);
const windowDays = days.value;
const idleDays = parseDays(values['idle-days'], '--idle-days');
if (!idleDays.ok) fail(idleDays.error);

const environment = await platformEnvironment(values.environment);
const table = physicalNameOf(environment.name, 'mv-access');
const db = new DynamoDBClient({ region: environment.region });
say(
  `\nEnvironment ${environment.name}: ${environment.apiOrigin}, user pool ${environment.userPoolId}` +
    `${values.apply ? '' : ', as a report'}.`,
);
const prompts = new Prompts();
const token = await adminSession(environment, prompts);
prompts.close();

// ---- Reading -----------------------------------------------------------------

const attribute = (user: UserType, name: string): string =>
  user.Attributes?.find((found) => found.Name === name)?.Value ?? '';

async function poolUsers(): Promise<PoolUser[]> {
  const users: PoolUser[] = [];
  let next: string | undefined;
  do {
    const page = await environment.cognito.send(
      new ListUsersCommand({ UserPoolId: environment.userPoolId, PaginationToken: next }),
    );
    for (const user of page.Users ?? []) {
      users.push({
        username: user.Username ?? '',
        sub: attribute(user, 'sub'),
        email: attribute(user, 'email'),
        status: user.UserStatus ?? '',
        createdAt: user.UserCreateDate ?? new Date(),
      });
    }
    next = page.PaginationToken;
  } while (next);
  return users;
}

async function administrators(): Promise<Set<string>> {
  const names = new Set<string>();
  let next: string | undefined;
  do {
    const page = await environment.cognito.send(
      new ListUsersInGroupCommand({
        UserPoolId: environment.userPoolId,
        GroupName: 'platform-admin',
        NextToken: next,
      }),
    );
    for (const user of page.Users ?? []) names.add(user.Username ?? '');
    next = page.NextToken;
  } while (next);
  return names;
}

interface LinkItem {
  readonly PK: string;
  readonly SK: string;
  readonly subscriptionId?: string;
  readonly isOwner?: boolean;
}

/** Every item under the person, the links of INV-01's first exception. */
async function itemsOf(sub: string): Promise<LinkItem[]> {
  const items: LinkItem[] = [];
  let start: Record<string, AttributeValue> | undefined;
  do {
    const page = await db.send(
      new QueryCommand({
        TableName: table,
        KeyConditionExpression: 'PK = :pk',
        ExpressionAttributeValues: { ':pk': { S: `USER#${sub}` } },
        ExclusiveStartKey: start,
      }),
    );
    for (const item of page.Items ?? []) items.push(unmarshall(item) as LinkItem);
    start = page.LastEvaluatedKey;
  } while (start);
  return items;
}

/** The people of the free subscription, or none on an installation that has none. */
async function freePeople(): Promise<FreePerson[]> {
  return environment.api
    .call<FreePerson[]>('GET', '/access/platform/free/people', token)
    .catch((error: unknown) => {
      say(`The free subscription answered no people: ${String(error)}`);
      return [];
    });
}

const now = new Date();
const admins = await administrators();
const stale = neverSignedIn({
  users: await poolUsers(),
  administrators: admins,
  now,
  days: windowDays,
});
const idle = idlePeople({ people: await freePeople(), now, idleDays: idleDays.value });

// ---- Accounts that never signed in --------------------------------------------

const freeLink = `SUB#${FREE_SUBSCRIPTION_ID}`;

/**
 * The removal of an account nobody signed in with: each subscription it owns
 * cancelled, never deleted (INV-11), its links taken away, then the account.
 */
async function remove(user: { readonly username: string; readonly sub: string }): Promise<void> {
  const items = await itemsOf(user.sub);
  const owned = items.filter((item) => item.SK.startsWith('SUB#') && item.isOwner === true);
  const shared = items.filter((item) => item.SK.startsWith('SHARED#'));
  for (const item of owned) {
    await environment.api.call(
      'PUT',
      `/access/platform/subscriptions/${item.subscriptionId}/status`,
      token,
      {
        status: 'canceled',
        reason: `The account never signed in within ${windowDays} days of its creation.`,
      },
    );
  }
  for (const item of items) {
    if (item.SK === freeLink) {
      // Its seat comes back with the link, which only the platform's route keeps counted.
      await environment.api.call(
        'DELETE',
        `/access/platform/free/people/${encodeURIComponent(user.sub)}`,
        token,
      );
      continue;
    }
    await db.send(
      new DeleteItemCommand({
        TableName: table,
        Key: { PK: { S: item.PK }, SK: { S: item.SK } },
      }),
    );
  }
  await environment.cognito.send(
    new AdminDeleteUserCommand({ UserPoolId: environment.userPoolId, Username: user.username }),
  );
  say(
    `    removed; ${owned.length} subscription(s) cancelled` +
      (shared.length > 0 ? '; each share stays listed for its owner until revoked' : ''),
  );
}

async function describeLinks(sub: string): Promise<string> {
  const items = await itemsOf(sub);
  const owned = items.filter((item) => item.SK.startsWith('SUB#') && item.isOwner === true);
  const shared = items.filter((item) => item.SK.startsWith('SHARED#'));
  return (
    `${items.length} link(s), owns ${owned.map((item) => item.subscriptionId).join(', ') || 'no subscription'}` +
    (shared.length > 0 ? `, ${shared.length} notebook(s) shared with it` : '')
  );
}

say(
  `\n${stale.length} account(s) still waiting for their first password ${windowDays} day(s) after their creation.`,
);
for (const user of stale) {
  say(
    `  ${user.email || user.username}  created ${user.createdAt.toISOString().slice(0, 10)}  ${await describeLinks(user.sub)}`,
  );
  if (values.apply) await remove(user);
}

// ---- Invitations ----------------------------------------------------------------

/**
 * An invited account is prepared for a provider and holds a password nobody
 * knows, so whether its person signed in is read off the identity linked to
 * it, not off its status. The core records each invitation it sends.
 */
const invitations = await environment.api
  .call<Invitation[]>('GET', '/access/platform/invitations', token)
  .catch((error: unknown) => {
    say(`The invitations could not be read: ${String(error)}`);
    return [];
  });
const removed = new Set(stale.map((user) => user.sub));
say(`\n${invitations.length} invitation(s) recorded.`);
for (const invitation of invitations) {
  const found = await environment.cognito
    .send(
      new AdminGetUserCommand({ UserPoolId: environment.userPoolId, Username: invitation.email }),
    )
    .catch((error: { name?: string }) => {
      if (error.name === 'UserNotFoundException') return null;
      throw error;
    });
  const account: InvitedAccount | null =
    found === null || removed.has(invitation.userId)
      ? null
      : {
          username: found.Username ?? invitation.email,
          linked: hasLinkedIdentity(
            found.UserAttributes?.find((attribute) => attribute.Name === 'identities')?.Value,
          ),
        };
  const verdict = invitationVerdict({
    invitation,
    account,
    administrators: admins,
    now,
    days: windowDays,
  });
  say(`  ${invitation.email}  invited ${invitation.invitedAt.slice(0, 10)}  ${verdict}`);
  if (!values.apply || verdict === 'waiting' || verdict === 'administrator') continue;
  if (verdict === 'unaccepted' && account) {
    say(`    ${await describeLinks(invitation.userId)}`);
    await remove({ username: account.username, sub: invitation.userId });
  }
  await environment.api.call(
    'DELETE',
    `/access/platform/invitations/${invitation.subscriptionId}`,
    token,
  );
  say('    invitation record removed');
}

// ---- People of the free subscription with no activity ---------------------------

say(
  `\n${idle.length} person(s) of the free subscription idle for more than ${idleDays.value} day(s).`,
);
for (const person of idle) {
  say(
    `  ${person.userId}  last active ${person.lastActiveOn ?? `never (seat taken ${person.joinedAt.slice(0, 10)})`}`,
  );
  if (!values.apply) continue;
  await environment.api.call(
    'DELETE',
    `/access/platform/free/people/${encodeURIComponent(person.userId)}`,
    token,
  );
  say('    seat released');
}

if (!values.apply && (stale.length > 0 || idle.length > 0)) {
  say('\nNothing was changed: --apply does it.');
}
