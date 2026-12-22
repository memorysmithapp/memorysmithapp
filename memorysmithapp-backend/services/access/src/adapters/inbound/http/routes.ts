/**
 * HTTP surface of svc-access.
 *
 * NO ROUTE TAKES A subscriptionId: it always comes from the token. The single
 * exception is POST /session/subscription, which is a session operation, not a
 * business one, and it names the subscription the user is switching TO
 * (RN-SUB-013).
 *
 * The platform routes are the other named exception: they run under a session
 * with no subscription claim at all, and they read only subscription metadata.
 */

import { Hono } from 'hono';
import {
  AgentIdentity,
  Authorship,
  DomainError,
  err,
  httpStatusFor,
  Instant,
  NotebookId,
  SubscriptionContext,
  SubscriptionId,
  UserId,
  type Result,
} from '@memorysmithapp/kernel';
import type { Context } from 'hono';
import type {
  RequestSubscription,
  GetSession,
  SwitchActiveSubscription,
} from '../../../application/onboarding.js';
import type { ListPlatformQueue, ReviewSubscription } from '../../../application/platform.js';
import type {
  ConfigureFree,
  DescribeFree,
  ListFreePeople,
  ReleaseFreeSeat,
} from '../../../application/free.js';
import type {
  DescribeEnterprise,
  ListEnterpriseMemberFaces,
  ListEnterpriseMembers,
  ListPlatformEnterpriseMembers,
  MigrateToEnterprise,
  OpenEnterprise,
  RemoveEnterpriseMember,
} from '../../../application/enterprise.js';
import type {
  ForgetInvitation,
  InviteToSubscription,
  ListInvitations,
} from '../../../application/invitations.js';
import type {
  CancelInvitation,
  ListNotebookInvitations,
  ListOwnInvitations,
  ListPlatformMemberInvitations,
  ResendInvitation,
  SetDailyEmails,
} from '../../../application/member-invitations.js';
import { outcomeOf } from '../../../application/member-invitations.js';
import type {
  ChangeMemberRole,
  ListMembers,
  RemoveMember,
  TransferOwnership,
} from '../../../application/members.js';
import type {
  BindConnector,
  ConnectorOfSession,
  RebindConnector,
  ListConnections,
  DisconnectConnection,
  TokenCredential,
} from '../../../application/connectors.js';
import type {
  ChangePassword,
  ChooseLanguage,
  EditProfile,
  ReadProfile,
  RecordWelcome,
  SetProfilePicture,
} from '../../../application/account.js';
import type { UserProfile } from '../../../domain/ports/index.js';
import type {
  AnswerShare,
  AnswerShareIncrease,
  ChangeShareProfile,
  DismissRevokedShare,
  DismissShareAnswer,
  LeaveShare,
  ListIncomingShares,
  ListNotebookShares,
  ListNotifications,
  ListSubscriptionShares,
  RevokeShare,
  ShareNotebook,
} from '../../../application/shares.js';
import { noticeAt } from '../../../application/shares.js';
import type { Share } from '../../../domain/share/Share.js';
import {
  connectorBindingRequestSchema,
  enterpriseMemberFaceListSchema,
  enterpriseMemberListSchema,
  enterpriseMigrationSchema,
  platformEnterpriseMemberListSchema,
  platformEnterpriseSchema,
  incomingShareSchema,
  leaveShareRequestSchema,
  notificationListSchema,
  memberInvitationSchema,
  notebookInvitationSchema,
  outgoingShareSchema,
  shareNotebookRequestSchema,
  changeShareProfileRequestSchema,
  profileSchema,
  sessionSchema,
  subscriptionUsageSchema,
  type SubscriptionUsageDto,
} from '@memorysmithapp/contracts';
import type { TokenVerifier } from './authentication.js';

/** What the auth middleware puts on the request. */
export interface AccessRequest {
  readonly profile: UserProfile;
  readonly context: SubscriptionContext | null;
  /** The app client and the identifier of the token this request carries. */
  readonly credential: TokenCredential;
}

/**
 * What fills the space of the active subscription (#197, RN-SUB-024). Access
 * owns the route and none of the answer: the content is Knowledge's, the kept
 * exports are Portability's and the quota is this context's, and the three are
 * joined by the composition root, which is what hands this in.
 */
export interface SubscriptionUsageQuery {
  execute(): Promise<Result<SubscriptionUsageDto, DomainError>>;
}

/**
 * Every use case is a FACTORY over the request, because the repositories
 * behind it are built per request from the subscription in the token (PE2).
 */
export interface AccessUseCases {
  readonly requestSubscription: (request: AccessRequest) => RequestSubscription;
  readonly getSession: (request: AccessRequest) => GetSession;
  readonly switchSubscription: (request: AccessRequest) => SwitchActiveSubscription;
  readonly chooseLanguage: (request: AccessRequest) => ChooseLanguage;
  readonly recordWelcome: (request: AccessRequest) => RecordWelcome;
  readonly readProfile: (request: AccessRequest) => ReadProfile;
  readonly editProfile: (request: AccessRequest) => EditProfile;
  readonly setProfilePicture: (request: AccessRequest) => SetProfilePicture;
  readonly changePassword: (request: AccessRequest) => ChangePassword;
  readonly listPlatformQueue: (request: AccessRequest) => ListPlatformQueue;
  readonly reviewSubscription: (request: AccessRequest) => ReviewSubscription;
  readonly listMembers: (request: AccessRequest) => ListMembers;
  readonly changeMemberRole: (request: AccessRequest) => ChangeMemberRole;
  readonly removeMember: (request: AccessRequest) => RemoveMember;
  readonly transferOwnership: (request: AccessRequest) => TransferOwnership;
  readonly connectorOfSession: (request: AccessRequest) => ConnectorOfSession;
  /** The assistants connected to the person's account, and disconnecting one (#695). */
  readonly listConnections: (request: AccessRequest) => ListConnections;
  readonly disconnectConnection: (request: AccessRequest) => DisconnectConnection;
  readonly subscriptionUsage: (request: AccessRequest) => SubscriptionUsageQuery;
  /**
   * The edition of the installation and its free subscription (#705). Absent,
   * the installation is enterprise and has none.
   */
  readonly free?: {
    readonly edition: 'open' | 'enterprise';
    readonly describe: () => DescribeFree;
    readonly configure: () => ConfigureFree;
    readonly people: () => ListFreePeople;
    readonly release: () => ReleaseFreeSeat;
    readonly invite: () => InviteToSubscription;
    readonly invitations: () => ListInvitations;
    readonly forgetInvitation: () => ForgetInvitation;
  };
  /**
   * The enterprise subscription of an organization's installation and its
   * members (#707). Absent, nothing of it exists, and every route answers 404.
   */
  readonly enterprise?: {
    /** The members, to a member of it (RN-ACC-050). */
    readonly members: (request: AccessRequest) => ListEnterpriseMembers;
    /** The pictures of some members, asked apart from the list (#738). */
    readonly faces: (request: AccessRequest) => ListEnterpriseMemberFaces;
    readonly describe: () => DescribeEnterprise;
    readonly open: () => OpenEnterprise;
    readonly platformMembers: () => ListPlatformEnterpriseMembers;
    readonly remove: () => RemoveEnterpriseMember;
    readonly migrate: () => MigrateToEnterprise;
  };
  // Sharing a notebook with a person of another subscription (RN-ACC-024 to RN-ACC-030).
  readonly shareNotebook: (request: AccessRequest) => ShareNotebook;
  readonly listNotebookShares: (request: AccessRequest) => ListNotebookShares;
  readonly listSubscriptionShares: (request: AccessRequest) => ListSubscriptionShares;
  readonly revokeShare: (request: AccessRequest) => RevokeShare;
  readonly dismissShareAnswer: (request: AccessRequest) => DismissShareAnswer;
  readonly listIncomingShares: (request: AccessRequest) => ListIncomingShares;
  readonly answerShare: (request: AccessRequest) => AnswerShare;
  readonly changeShareProfile: (request: AccessRequest) => ChangeShareProfile;
  readonly answerShareIncrease: (request: AccessRequest) => AnswerShareIncrease;
  readonly leaveShare: (request: AccessRequest) => LeaveShare;
  readonly dismissRevokedShare: (request: AccessRequest) => DismissRevokedShare;
  readonly listNotifications: (request: AccessRequest) => ListNotifications;
  /**
   * The invitations of the people of an open installation (#741). Absent, no
   * person invites, and every route of theirs answers 404.
   */
  readonly memberInvitations?: {
    readonly ofNotebook: () => ListNotebookInvitations;
    readonly resend: () => ResendInvitation;
    readonly cancel: () => CancelInvitation;
    readonly own: () => ListOwnInvitations;
    readonly platform: () => ListPlatformMemberInvitations;
    readonly setDailyEmails: () => SetDailyEmails;
  };
}

/** One line of the owner's Share dialog. */
function outgoingOf(share: Share) {
  return outgoingShareSchema.parse({
    notebookId: share.notebookId.value,
    granteeUserId: share.granteeUserId.value,
    granteeEmail: share.granteeEmail.value,
    profile: share.profile,
    pendingProfile: share.pendingProfile,
    state: share.state,
    sharedAt: share.sharedAt.toISOString(),
    answeredAt: share.answeredAt?.toISOString() ?? null,
  });
}

function notebookIdOf(raw: string): Result<NotebookId, DomainError> {
  return NotebookId.create(raw);
}

type Variables = { access: AccessRequest };

/** Translates the taxonomy into HTTP once, for every route. */
export function respond<T>(c: Context, result: Result<T, DomainError>, okStatus = 200): Response {
  if (result.ok) {
    return result.value === undefined
      ? new Response(null, { status: okStatus === 200 ? 204 : okStatus })
      : c.json(result.value as object, okStatus as 200);
  }
  const status = httpStatusFor(result.error);
  return c.json(
    {
      code: result.error.code,
      message: result.error.message,
      ...(result.error.details ? { details: result.error.details } : {}),
    },
    status as 400,
  );
}

function requireContext(request: AccessRequest): Result<SubscriptionContext, DomainError> {
  if (!request.context) {
    // A platform session carries no subscription: no key can be built, and the
    // failure happens before any role check (RN-SUB-016).
    return {
      ok: false,
      error: DomainError.forbidden('This session carries no active subscription'),
    };
  }
  return { ok: true, value: request.context };
}

export function createAccessRoutes(useCases: AccessUseCases): Hono<{ Variables: Variables }> {
  const app = new Hono<{ Variables: Variables }>();

  // ---- Session -------------------------------------------------------------

  /**
   * The one call the SPA makes to render its shell. The use case answers in
   * the vocabulary of the domain, where an email is a value object and the
   * links are links; the DTO is the vocabulary of the contract, and mapping
   * between the two is the job of this adapter. Handing the domain view
   * straight to `c.json` is how an email reaches the browser as `{value: ...}`
   * and a declared field arrives under another name.
   */
  app.get('/session', async (c) => {
    const request = c.get('access');
    const view = await useCases
      .getSession(request)
      .execute({ profile: request.profile, context: request.context });
    if (!view.ok) return respond(c, view);

    const activeId = request.context?.subscriptionId.value ?? null;
    const dto = {
      user: {
        userId: view.value.user.userId.value,
        email: view.value.user.email.value,
        name: view.value.name,
        isPlatformAdmin: view.value.user.isPlatformAdmin,
        avatar: view.value.avatar,
        picture: view.value.picture,
      },
      // The active subscription is the one the TOKEN names, never the one the
      // list happens to start with (RN-SUB-002).
      activeSubscription: view.value.links.find((link) => link.subscriptionId === activeId) ?? null,
      subscriptions: view.value.links,
      role: view.value.role,
      usedBytes: view.value.usedBytes,
      welcomeSeen: view.value.welcomeSeen,
      edition: view.value.edition,
      freePlacesTaken: view.value.freePlacesTaken,
      inEnterprise: view.value.inEnterprise,
    };
    // Parsed, not cast. A cast would let the shape drift from the declared
    // contract in silence, which is exactly how this response came to send
    // `links` where the contract says `subscriptions`.
    return c.json(sessionSchema.parse(dto), 200);
  });

  /**
   * What fills the space of the subscription the token names (RN-SUB-024):
   * by kind, by notebook and in counts, from counters and never from content.
   * Any role reads it; the lines per notebook are the ones the requester sees.
   */
  app.get('/usage', async (c) => {
    const request = c.get('access');
    const context = requireContext(request);
    if (!context.ok) return respond(c, context);
    const usage = await useCases.subscriptionUsage(request).execute();
    if (!usage.ok) return respond(c, usage);
    // Parsed, not cast, for the reason the session is.
    return c.json(subscriptionUsageSchema.parse(usage.value), 200);
  });

  app.post('/session/subscription', async (c) => {
    const request = c.get('access');
    const body = (await c.req.json().catch(() => ({}))) as { subscriptionId?: string };
    const subscriptionId = SubscriptionId.fromClaim(String(body.subscriptionId ?? ''));
    if (!subscriptionId.ok) return respond(c, subscriptionId);
    return respond(
      c,
      await useCases.switchSubscription(request).execute({
        user: request.profile.userId,
        subscriptionId: subscriptionId.value,
      }),
      204,
    );
  });

  /**
   * The language of the account, which every message the product sends it is
   * written in (RN-ACC-018). The interface records it when the person chooses a
   * language, and a session with no subscription records it like any other.
   */
  app.put('/session/locale', async (c) => {
    const request = c.get('access');
    const body = (await c.req.json().catch(() => ({}))) as { locale?: string };
    return respond(
      c,
      await useCases.chooseLanguage(request).execute({
        profile: request.profile,
        locale: String(body.locale ?? ''),
      }),
      204,
    );
  });

  /**
   * The person has been shown what the product is (#167). Recorded when the
   * welcome surface opens by itself, and never when it is opened from the user
   * menu: what this date answers is whether it still has to open on its own.
   */
  app.post('/session/welcomed', async (c) => {
    const request = c.get('access');
    return respond(
      c,
      await useCases.recordWelcome(request).execute({ profile: request.profile }),
      204,
    );
  });

  // ---- The person --------------------------------------------------------

  /**
   * The profile of whoever is signed in (RN-ACC-021, RN-ACC-022). The name is
   * read from the ACCOUNT and not from the token, because a token minted
   * before the last edit still carries what it replaced.
   */
  app.get('/profile', async (c) => {
    const request = c.get('access');
    const view = await useCases.readProfile(request).execute({ profile: request.profile });
    if (!view.ok) return respond(c, view);
    return c.json(profileSchema.parse(view.value), 200);
  });

  app.put('/profile', async (c) => {
    const request = c.get('access');
    if (useCases.free?.edition === 'open') return respond(c, providerProfileOnly());
    const body = (await c.req.json().catch(() => ({}))) as { name?: string; avatar?: string };
    return respond(
      c,
      await useCases.editProfile(request).execute({
        profile: request.profile,
        name: String(body.name ?? ''),
        avatar: String(body.avatar ?? ''),
      }),
      204,
    );
  });

  /**
   * The picture itself, base64 in the body: the interface has already drawn it
   * down to a side that fits in a request, and the type it declares is checked
   * against the bytes, because what a file is called establishes nothing.
   */
  app.put('/profile/picture', async (c) => {
    const request = c.get('access');
    if (useCases.free?.edition === 'open') return respond(c, providerProfileOnly());
    const body = (await c.req.json().catch(() => ({}))) as { mime?: string; bytes?: string };
    let bytes: Uint8Array;
    try {
      bytes = new Uint8Array(Buffer.from(String(body.bytes ?? ''), 'base64'));
    } catch {
      return respond(c, {
        ok: false,
        error: DomainError.validation('The picture is not base64'),
      });
    }
    return respond(
      c,
      await useCases
        .setProfilePicture(request)
        .execute({ profile: request.profile, mime: String(body.mime ?? ''), bytes }),
      204,
    );
  });

  /**
   * Changing a password ends the other sessions of the account, which the
   * screen says before it happens. Nothing here is stored and nothing is
   * logged: the two passwords cross this handler and end in the pool.
   */
  app.post('/password', async (c) => {
    const request = c.get('access');
    if (useCases.free?.edition === 'open') return respond(c, providerProfileOnly());
    const body = (await c.req.json().catch(() => ({}))) as { current?: string; next?: string };
    return respond(
      c,
      await useCases.changePassword(request).execute({
        profile: request.profile,
        current: String(body.current ?? ''),
        next: String(body.next ?? ''),
      }),
    );
  });

  /**
   * The connector this session acts through, which `whoami` names. A session
   * that is not a connector's, or whose connector was never recorded, answers
   * NOT_FOUND: the connector is then unidentified, and nothing else the token
   * carries is named in its place.
   */
  app.get('/connector', async (c) => {
    const request = c.get('access');
    const found = await useCases.connectorOfSession(request).execute(request.credential);
    return respond(c, found.ok ? { ok: true as const, value: found.value.toJSON() } : found);
  });

  /**
   * The assistants connected to the person's account (#695): each one
   * authorization of a connector, newest first. Only the person's own.
   */
  app.get('/connections', async (c) => {
    const request = c.get('access');
    const connections = await useCases.listConnections(request).execute(request.profile.userId);
    return c.json({
      connections: connections.map((connection) => ({
        connectionId: connection.connectionId,
        clientName: connection.agent.clientName,
        clientId: connection.agent.clientId,
        connectedAt: connection.connectedAt.toISOString(),
        lastUsedAt: connection.lastUsedAt.toISOString(),
        unexpectedAddresses: connection.unexpectedAddresses,
      })),
    });
  });

  /**
   * Disconnects one of the person's assistants (#695). An assistant never
   * reaches it: a connector's token writes nothing under /access.
   */
  app.delete('/connections/:id', async (c) => {
    const request = c.get('access');
    return respond(
      c,
      await useCases.disconnectConnection(request).execute({
        user: request.profile.userId,
        connectionId: c.req.param('id'),
      }),
      204,
    );
  });

  // ---- Onboarding ----------------------------------------------------------

  app.post('/subscriptions', async (c) => {
    const request = c.get('access');
    const body = (await c.req.json().catch(() => ({}))) as {
      type?: string;
      quota?: string;
    };
    const created = await useCases.requestSubscription(request).execute({
      profile: request.profile,
      // Absent is not the same as invalid: the use case reads it as "the
      // default plan", and only a value that exists is validated. A request
      // with no body at all is therefore a valid one.
      ...(body.type ? { type: String(body.type) } : {}),
      ...(body.quota ? { quota: String(body.quota) } : {}),
      by: Authorship.byHuman(request.profile.userId),
    });
    return respond(
      c,
      created.ok
        ? { ok: true as const, value: { subscriptionId: created.value.subscriptionId.value } }
        : created,
      201,
    );
  });

  // ---- The enterprise subscription (#707) -----------------------------------

  /**
   * The members of the enterprise subscription, to a member (RN-ACC-050), a
   * page at a time and searched on the server (#738): `q` holds at least two
   * letters, `limit` is at most 50, `cursor` continues the previous page.
   * Name and e-mail, and nothing of their notebooks. A session that is not of
   * a member's storage is told nothing exists (INV-09).
   */
  app.get('/enterprise/members', async (c) => {
    const request = c.get('access');
    if (!useCases.enterprise) return respond(c, notOpen());
    const limit = c.req.query('limit');
    const query = c.req.query('q');
    const cursor = c.req.query('cursor');
    const listed = await useCases.enterprise.members(request).execute({
      context: request.context,
      ...(query !== undefined ? { query } : {}),
      ...(cursor ? { cursor } : {}),
      ...(limit !== undefined ? { limit: Number(limit) } : {}),
    });
    if (!listed.ok) return respond(c, listed);
    return c.json(enterpriseMemberListSchema.parse(listed.value), 200);
  });

  /**
   * The pictures of at most 20 members, named by `ids` separated by commas
   * (#738), each read under the storage the member's item names (INV-01); a
   * person who is no member is left out of the answer (INV-09).
   */
  app.get('/enterprise/members/pictures', async (c) => {
    const request = c.get('access');
    if (!useCases.enterprise) return respond(c, notOpen());
    const ids = (c.req.query('ids') ?? '')
      .split(',')
      .map((id) => id.trim())
      .filter(Boolean);
    const listed = await useCases.enterprise
      .faces(request)
      .execute({ context: request.context, userIds: ids });
    if (!listed.ok) return respond(c, listed);
    return c.json(enterpriseMemberFaceListSchema.parse({ faces: listed.value }), 200);
  });

  // ---- Members -------------------------------------------------------------

  app.get('/members', async (c) => {
    const request = c.get('access');
    const context = requireContext(request);
    if (!context.ok) return respond(c, context);

    const listed = await useCases.listMembers(request).execute({ context: context.value });
    return respond(
      c,
      listed.ok
        ? {
            ok: true as const,
            value: listed.value.map((member) => ({
              userId: member.userId.value,
              email: member.email.value,
              role: member.role.name,
              invitedBy: member.invitedBy?.value ?? null,
              joinedAt: member.joinedAt.toISOString(),
            })),
          }
        : listed,
    );
  });

  app.patch('/members/:user', async (c) => {
    const request = c.get('access');
    const context = requireContext(request);
    if (!context.ok) return respond(c, context);

    const userId = UserId.create(c.req.param('user'));
    if (!userId.ok) return respond(c, userId);

    const body = (await c.req.json().catch(() => ({}))) as { role?: string };
    return respond(
      c,
      await useCases.changeMemberRole(request).execute({
        context: context.value,
        userId: userId.value,
        role: String(body.role ?? ''),
        by: Authorship.byHuman(request.profile.userId),
      }),
      204,
    );
  });

  app.delete('/members/:user', async (c) => {
    const request = c.get('access');
    const context = requireContext(request);
    if (!context.ok) return respond(c, context);

    const userId = UserId.create(c.req.param('user'));
    if (!userId.ok) return respond(c, userId);

    return respond(
      c,
      await useCases.removeMember(request).execute({
        context: context.value,
        userId: userId.value,
        by: Authorship.byHuman(request.profile.userId),
      }),
      204,
    );
  });

  app.post('/subscriptions/:s/ownership', async (c) => {
    const request = c.get('access');
    const context = requireContext(request);
    if (!context.ok) return respond(c, context);
    // The path carries the subscription for readability, but the operation
    // acts on the one in the token: a different id is simply not found.
    if (c.req.param('s') !== context.value.subscriptionId.value) {
      return respond(c, { ok: false, error: DomainError.notFound('Subscription not found') });
    }

    const body = (await c.req.json().catch(() => ({}))) as { toUserId?: string };
    const toUserId = UserId.create(String(body.toUserId ?? ''));
    if (!toUserId.ok) return respond(c, toUserId);

    return respond(
      c,
      await useCases.transferOwnership(request).execute({
        context: context.value,
        toUserId: toUserId.value,
        by: Authorship.byHuman(request.profile.userId),
      }),
      204,
    );
  });

  // ---- Platform ------------------------------------------------------------

  // ---- Shares (RN-ACC-024 to RN-ACC-030) -------------------------------------
  //
  // The owner's routes are under the notebook, in the owner's own
  // subscription; the grantee's are under /shared, keyed by the grantee's own
  // identifier. No route names the subscription of the other side.

  app.get('/shares', async (c) => {
    const request = c.get('access');
    const context = requireContext(request);
    if (!context.ok) return respond(c, context);
    const listed = await useCases
      .listSubscriptionShares(request)
      .execute({ context: context.value });
    return respond(
      c,
      listed.ok ? { ok: true as const, value: listed.value.map(outgoingOf) } : listed,
    );
  });

  app.get('/notebooks/:v/shares', async (c) => {
    const request = c.get('access');
    const context = requireContext(request);
    if (!context.ok) return respond(c, context);
    const notebookId = notebookIdOf(c.req.param('v'));
    if (!notebookId.ok) return respond(c, notebookId);
    const listed = await useCases
      .listNotebookShares(request)
      .execute({ context: context.value, notebookId: notebookId.value });
    return respond(
      c,
      listed.ok ? { ok: true as const, value: listed.value.map(outgoingOf) } : listed,
    );
  });

  app.post('/notebooks/:v/shares', async (c) => {
    const request = c.get('access');
    const context = requireContext(request);
    if (!context.ok) return respond(c, context);
    const notebookId = notebookIdOf(c.req.param('v'));
    if (!notebookId.ok) return respond(c, notebookId);
    const body = shareNotebookRequestSchema.safeParse(await c.req.json().catch(() => null));
    if (!body.success) {
      return respond(c, err(DomainError.validation('A share takes an e-mail and a profile')));
    }
    return respond(
      c,
      await useCases.shareNotebook(request).execute({
        context: context.value,
        ownerEmail: request.profile.email.value,
        notebookId: notebookId.value,
        email: body.data.email,
        profile: body.data.profile,
        acceptLicence: body.data.acceptLicence ?? false,
        invite: body.data.invite ?? false,
        ownerName: request.profile.name,
        locale: body.data.locale ?? '',
        by: Authorship.byHuman(request.profile.userId),
      }),
    );
  });

  // ---- Invitations of a person, in the open edition (#741) ------------------

  /** The people a notebook is offered to who have no subscription yet. */
  app.get('/notebooks/:v/invitations', async (c) => {
    const request = c.get('access');
    const context = requireContext(request);
    if (!context.ok) return respond(c, context);
    if (!useCases.memberInvitations) return respond(c, notOpen());
    const notebookId = notebookIdOf(c.req.param('v'));
    if (!notebookId.ok) return respond(c, notebookId);
    const listed = await useCases.memberInvitations
      .ofNotebook()
      .execute({ context: context.value, notebookId: notebookId.value });
    const now = Instant.now();
    return respond(
      c,
      listed.ok
        ? {
            ok: true as const,
            value: listed.value.map((offer) =>
              notebookInvitationSchema.parse({
                invitee: offer.key,
                email: offer.email,
                profile: offer.profile,
                invitedAt: offer.invitedAt.toISOString(),
                expiresAt: offer.expiresAt.toISOString(),
                expired: !offer.expiresAt.isAfter(now),
              }),
            ),
          }
        : listed,
    );
  });

  app.post('/notebooks/:v/invitations/:invitee/message', async (c) => {
    const request = c.get('access');
    const context = requireContext(request);
    if (!context.ok) return respond(c, context);
    if (!useCases.memberInvitations) return respond(c, notOpen());
    const notebookId = notebookIdOf(c.req.param('v'));
    if (!notebookId.ok) return respond(c, notebookId);
    const body = (await c.req.json().catch(() => ({}))) as { locale?: unknown } | null;
    return respond(
      c,
      await useCases.memberInvitations.resend().execute({
        context: context.value,
        owner: { email: request.profile.email, name: request.profile.name },
        notebookId: notebookId.value,
        key: c.req.param('invitee'),
        locale: String(body?.locale ?? ''),
      }),
    );
  });

  app.delete('/notebooks/:v/invitations/:invitee', async (c) => {
    const request = c.get('access');
    const context = requireContext(request);
    if (!context.ok) return respond(c, context);
    if (!useCases.memberInvitations) return respond(c, notOpen());
    const notebookId = notebookIdOf(c.req.param('v'));
    if (!notebookId.ok) return respond(c, notebookId);
    return respond(
      c,
      await useCases.memberInvitations.cancel().execute({
        context: context.value,
        notebookId: notebookId.value,
        key: c.req.param('invitee'),
        by: Authorship.byHuman(request.profile.userId),
      }),
    );
  });

  /** Who the person invited, and what became of each (RN-SUB-039). */
  app.get('/invitations', async (c) => {
    const request = c.get('access');
    const context = requireContext(request);
    if (!context.ok) return respond(c, context);
    if (!useCases.memberInvitations) return respond(c, notOpen());
    const listed = await useCases.memberInvitations.own().execute({ context: context.value });
    const now = Instant.now();
    return respond(
      c,
      listed.ok
        ? {
            ok: true as const,
            value: listed.value.map((invitation) =>
              memberInvitationSchema.parse({
                invitationId: invitation.invitationId,
                email: invitation.email,
                notebookName: invitation.notebookName,
                invitedAt: invitation.invitedAt.toISOString(),
                expiresAt: invitation.expiresAt.toISOString(),
                outcome: outcomeOf(invitation, now),
                joinedAt: invitation.joinedAt?.toISOString() ?? null,
              }),
            ),
          }
        : listed,
    );
  });

  app.delete('/notebooks/:v/shares/:user', async (c) => {
    const request = c.get('access');
    const context = requireContext(request);
    if (!context.ok) return respond(c, context);
    const notebookId = notebookIdOf(c.req.param('v'));
    if (!notebookId.ok) return respond(c, notebookId);
    const grantee = UserId.create(c.req.param('user'));
    if (!grantee.ok) return respond(c, grantee);
    return respond(
      c,
      await useCases.revokeShare(request).execute({
        context: context.value,
        notebookId: notebookId.value,
        grantee: grantee.value,
        by: Authorship.byHuman(request.profile.userId),
      }),
    );
  });

  app.put('/notebooks/:v/shares/:user/profile', async (c) => {
    const request = c.get('access');
    const context = requireContext(request);
    if (!context.ok) return respond(c, context);
    const notebookId = notebookIdOf(c.req.param('v'));
    if (!notebookId.ok) return respond(c, notebookId);
    const grantee = UserId.create(c.req.param('user'));
    if (!grantee.ok) return respond(c, grantee);
    const body = changeShareProfileRequestSchema.safeParse(await c.req.json().catch(() => null));
    if (!body.success) {
      return respond(c, err(DomainError.validation('A change of a share takes a profile')));
    }
    return respond(
      c,
      await useCases.changeShareProfile(request).execute({
        context: context.value,
        notebookId: notebookId.value,
        grantee: grantee.value,
        profile: body.data.profile,
        acceptLicence: body.data.acceptLicence ?? false,
        by: Authorship.byHuman(request.profile.userId),
      }),
    );
  });

  app.post('/notebooks/:v/shares/:user/seen', async (c) => {
    const request = c.get('access');
    const context = requireContext(request);
    if (!context.ok) return respond(c, context);
    const notebookId = notebookIdOf(c.req.param('v'));
    if (!notebookId.ok) return respond(c, notebookId);
    const grantee = UserId.create(c.req.param('user'));
    if (!grantee.ok) return respond(c, grantee);
    return respond(
      c,
      await useCases.dismissShareAnswer(request).execute({
        context: context.value,
        notebookId: notebookId.value,
        grantee: grantee.value,
      }),
    );
  });

  app.get('/shared', async (c) => {
    const request = c.get('access');
    const context = requireContext(request);
    if (!context.ok) return respond(c, context);
    const listed = await useCases
      .listIncomingShares(request)
      .execute({ user: request.profile.userId });
    if (!listed.ok) return respond(c, listed);
    return respond(c, {
      ok: true as const,
      value: listed.value.map(({ share, notebook }) =>
        incomingShareSchema.parse({
          notebookId: share.notebookId.value,
          name: notebook.name,
          description: notebook.description,
          ownerEmail: share.ownerEmail.value,
          profile: share.profile,
          pendingProfile: share.isOpen ? share.pendingProfile : null,
          state: share.state,
          sharedAt: share.sharedAt.toISOString(),
          // A pending share shows its name and description and nothing else
          // (RN-ACC-026).
          noteCount: share.isOpen ? notebook.noteCount : null,
          updatedAt: share.isOpen ? notebook.updatedAt : null,
          tags: share.isOpen ? [...(notebook.tags ?? [])] : [],
        }),
      ),
    });
  });

  for (const answer of ['accept', 'reject'] as const) {
    app.post(`/shared/:v/${answer}`, async (c) => {
      const request = c.get('access');
      const context = requireContext(request);
      if (!context.ok) return respond(c, context);
      const notebookId = notebookIdOf(c.req.param('v'));
      if (!notebookId.ok) return respond(c, notebookId);
      return respond(
        c,
        await useCases.answerShare(request).execute({
          user: request.profile.userId,
          notebookId: notebookId.value,
          accept: answer === 'accept',
          by: Authorship.byHuman(request.profile.userId),
        }),
      );
    });
  }

  for (const answer of ['accept', 'reject'] as const) {
    app.post(`/shared/:v/increase/${answer}`, async (c) => {
      const request = c.get('access');
      const context = requireContext(request);
      if (!context.ok) return respond(c, context);
      const notebookId = notebookIdOf(c.req.param('v'));
      if (!notebookId.ok) return respond(c, notebookId);
      return respond(
        c,
        await useCases.answerShareIncrease(request).execute({
          user: request.profile.userId,
          notebookId: notebookId.value,
          accept: answer === 'accept',
          by: Authorship.byHuman(request.profile.userId),
        }),
      );
    });
  }

  app.post('/shared/:v/leave', async (c) => {
    const request = c.get('access');
    const context = requireContext(request);
    if (!context.ok) return respond(c, context);
    const notebookId = notebookIdOf(c.req.param('v'));
    if (!notebookId.ok) return respond(c, notebookId);
    const body = leaveShareRequestSchema.safeParse(await c.req.json().catch(() => null));
    if (!body.success) {
      return respond(c, err(DomainError.validation('Say whether the owner is told: notifyOwner')));
    }
    return respond(
      c,
      await useCases.leaveShare(request).execute({
        user: request.profile.userId,
        notebookId: notebookId.value,
        notifyOwner: body.data.notifyOwner,
        by: Authorship.byHuman(request.profile.userId),
      }),
    );
  });

  app.delete('/shared/:v', async (c) => {
    const request = c.get('access');
    const context = requireContext(request);
    if (!context.ok) return respond(c, context);
    const notebookId = notebookIdOf(c.req.param('v'));
    if (!notebookId.ok) return respond(c, notebookId);
    return respond(
      c,
      await useCases
        .dismissRevokedShare(request)
        .execute({ user: request.profile.userId, notebookId: notebookId.value }),
    );
  });

  app.get('/notifications', async (c) => {
    const request = c.get('access');
    const context = requireContext(request);
    if (!context.ok) return respond(c, context);
    const listed = await useCases
      .listNotifications(request)
      .execute({ user: request.profile.userId, context: context.value });
    if (!listed.ok) return respond(c, listed);
    return respond(c, {
      ok: true as const,
      value: notificationListSchema.parse({
        notifications: listed.value.map(({ kind, share, notebookName }) => {
          const ownerSide = kind === 'accepted' || kind === 'rejected' || kind === 'left';
          return {
            kind,
            notebookId: share.notebookId.value,
            notebookName,
            person: ownerSide ? share.granteeEmail.value : share.ownerEmail.value,
            granteeUserId: ownerSide ? share.granteeUserId.value : null,
            at: noticeAt({ kind, share, notebookName }),
          };
        }),
      }),
    });
  });

  app.get('/platform/subscriptions', async (c) => {
    const request = c.get('access');
    return respond(
      c,
      await useCases.listPlatformQueue(request).execute({
        actor: {
          userId: request.profile.userId,
          isPlatformAdmin: request.profile.isPlatformAdmin,
        },
        status: c.req.query('status') ?? 'pending_approval',
      }),
    );
  });

  app.post('/platform/subscriptions/:s/approve', async (c) =>
    platformAction(c, useCases, 'approve'),
  );
  app.post('/platform/subscriptions/:s/reject', async (c) => platformAction(c, useCases, 'reject'));
  app.post('/platform/subscriptions/:s/suspend', async (c) =>
    platformAction(c, useCases, 'suspend'),
  );
  app.post('/platform/subscriptions/:s/reactivate', async (c) =>
    platformAction(c, useCases, 'reactivate'),
  );
  /**
   * The administrative override, and the one route that sets a status with no
   * transition machine in the way (RN-SUB-018). It is a PUT and not a POST
   * because it names the state it wants, not the review that led to it.
   */
  app.put('/platform/subscriptions/:s/status', async (c) => platformAction(c, useCases, 'status'));
  app.patch('/platform/subscriptions/:s/plan', async (c) => platformAction(c, useCases, 'plan'));

  // ---- The free subscription of the open edition (#705) ---------------------

  const platformActor = (request: AccessRequest) => ({
    userId: request.profile.userId,
    isPlatformAdmin: request.profile.isPlatformAdmin,
  });
  app.get('/platform/free', async (c) => {
    const request = c.get('access');
    if (useCases.free?.edition !== 'open') return respond(c, notOpen());
    return respond(c, await useCases.free.describe().execute({ actor: platformActor(request) }));
  });

  /** Opens the free subscription when there is none, and sets its limits; null clears one. */
  app.put('/platform/free', async (c) => {
    const request = c.get('access');
    if (useCases.free?.edition !== 'open') return respond(c, notOpen());
    const body = (await c.req.json().catch(() => ({}))) as {
      dailyLimit?: unknown;
      seatCeiling?: unknown;
    };
    return respond(
      c,
      await useCases.free.configure().execute({
        actor: platformActor(request),
        ...('dailyLimit' in body ? { dailyLimit: body.dailyLimit } : {}),
        ...('seatCeiling' in body ? { seatCeiling: body.seatCeiling } : {}),
        by: Authorship.byHuman(request.profile.userId),
      }),
      204,
    );
  });

  app.get('/platform/free/people', async (c) => {
    const request = c.get('access');
    if (useCases.free?.edition !== 'open') return respond(c, notOpen());
    const listed = await useCases.free.people().execute({ actor: platformActor(request) });
    return respond(
      c,
      listed.ok
        ? {
            ok: true as const,
            value: listed.value.map((person) => ({
              userId: person.userId.value,
              joinedAt: person.joinedAt,
              lastActiveOn: person.lastActiveOn,
            })),
          }
        : listed,
    );
  });

  app.delete('/platform/free/people/:user', async (c) => {
    const request = c.get('access');
    if (useCases.free?.edition !== 'open') return respond(c, notOpen());
    const user = UserId.create(c.req.param('user'));
    if (!user.ok) return respond(c, user);
    return respond(
      c,
      await useCases.free.release().execute({ actor: platformActor(request), user: user.value }),
      204,
    );
  });

  /** Tells a person that the subscription prepared for them waits (#705), and records it. */
  app.post('/platform/invitations', async (c) => {
    const request = c.get('access');
    if (useCases.free?.edition !== 'open') return respond(c, notOpen());
    const body = (await c.req.json().catch(() => ({}))) as { email?: unknown; locale?: unknown };
    const invited = await useCases.free.invite().execute({
      actor: platformActor(request),
      email: String(body.email ?? ''),
      locale: String(body.locale ?? 'pt_BR'),
      at: new Date().toISOString(),
    });
    return respond(c, invited.ok ? { ok: true as const, value: undefined } : invited, 204);
  });

  app.get('/platform/invitations', async (c) => {
    const request = c.get('access');
    if (useCases.free?.edition !== 'open') return respond(c, notOpen());
    const listed = await useCases.free.invitations().execute({ actor: platformActor(request) });
    return respond(
      c,
      listed.ok
        ? {
            ok: true as const,
            value: listed.value.map((invitation) => ({
              email: invitation.email,
              userId: invitation.userId.value,
              subscriptionId: invitation.subscriptionId.value,
              invitedAt: invitation.invitedAt,
            })),
          }
        : listed,
    );
  });

  app.delete('/platform/invitations/:s', async (c) => {
    const request = c.get('access');
    if (useCases.free?.edition !== 'open') return respond(c, notOpen());
    const subscriptionId = SubscriptionId.fromClaim(c.req.param('s'));
    if (!subscriptionId.ok)
      return respond(c, { ok: false, error: DomainError.notFound('Not found') });
    return respond(
      c,
      await useCases.free
        .forgetInvitation()
        .execute({ actor: platformActor(request), subscriptionId: subscriptionId.value }),
      204,
    );
  });

  /** Every invitation a person made, and the daily number of e-mails (#741). */
  app.get('/platform/member-invitations', async (c) => {
    const request = c.get('access');
    if (!useCases.memberInvitations) return respond(c, notOpen());
    const listed = await useCases.memberInvitations
      .platform()
      .execute({ actor: platformActor(request) });
    if (!listed.ok) return respond(c, listed);
    const now = Instant.now();
    return c.json({
      dailyEmails: listed.value.dailyEmails,
      invitations: listed.value.invitations.map((invitation) => ({
        invitationId: invitation.invitationId,
        inviterUserId: invitation.inviterUserId,
        inviterEmail: invitation.inviterEmail,
        inviterSubscriptionId: invitation.inviterSubscriptionId,
        email: invitation.email,
        invitedAt: invitation.invitedAt.toISOString(),
        expiresAt: invitation.expiresAt.toISOString(),
        outcome: outcomeOf(invitation, now),
        joinedAt: invitation.joinedAt?.toISOString() ?? null,
        joinedUserId: invitation.joinedUserId,
      })),
    });
  });

  app.put('/platform/member-invitations', async (c) => {
    const request = c.get('access');
    if (!useCases.memberInvitations) return respond(c, notOpen());
    const body = (await c.req.json().catch(() => null)) as { dailyEmails?: unknown } | null;
    return respond(
      c,
      await useCases.memberInvitations
        .setDailyEmails()
        .execute({ actor: platformActor(request), dailyEmails: body?.dailyEmails }),
    );
  });

  // ---- The enterprise subscription, to the platform administrator (#707) ----

  app.get('/platform/enterprise', async (c) => {
    const request = c.get('access');
    if (!useCases.enterprise) return respond(c, notOpen());
    const view = await useCases.enterprise.describe().execute({ actor: platformActor(request) });
    if (!view.ok) return respond(c, view);
    return c.json(platformEnterpriseSchema.parse(view.value), 200);
  });

  /** Opens the enterprise subscription when there is none; opening it again changes nothing. */
  app.put('/platform/enterprise', async (c) => {
    const request = c.get('access');
    if (!useCases.enterprise) return respond(c, notOpen());
    const view = await useCases.enterprise.open().execute({
      actor: platformActor(request),
      by: Authorship.byHuman(request.profile.userId),
    });
    if (!view.ok) return respond(c, view);
    return c.json(platformEnterpriseSchema.parse(view.value), 200);
  });

  /** The members with their storages, those taken away included (RN-SUB-035). */
  app.get('/platform/enterprise/members', async (c) => {
    const request = c.get('access');
    if (!useCases.enterprise) return respond(c, notOpen());
    const listed = await useCases.enterprise
      .platformMembers()
      .execute({ actor: platformActor(request) });
    if (!listed.ok) return respond(c, listed);
    return c.json(platformEnterpriseMemberListSchema.parse({ members: listed.value }), 200);
  });

  /** Marks a member as taken away; their storage stays (RN-SUB-035, INV-11). */
  app.delete('/platform/enterprise/members/:user', async (c) => {
    const request = c.get('access');
    if (!useCases.enterprise) return respond(c, notOpen());
    const user = UserId.create(c.req.param('user'));
    if (!user.ok) return respond(c, user);
    return respond(
      c,
      await useCases.enterprise.remove().execute({
        actor: platformActor(request),
        user: user.value,
        by: Authorship.byHuman(request.profile.userId),
      }),
      204,
    );
  });

  /**
   * Links every individual subscription of the installation to the
   * enterprise subscription as its person's storage (RN-SUB-034); with
   * `apply: false`, says what it would do and writes nothing.
   */
  app.post('/platform/enterprise/migrate', async (c) => {
    const request = c.get('access');
    if (!useCases.enterprise) return respond(c, notOpen());
    const body = (await c.req.json().catch(() => ({}))) as { apply?: unknown };
    if (typeof body.apply !== 'boolean') {
      return respond(c, err(DomainError.validation('apply is true or false')));
    }
    const migrated = await useCases.enterprise.migrate().execute({
      actor: platformActor(request),
      apply: body.apply,
      by: Authorship.byHuman(request.profile.userId),
    });
    if (!migrated.ok) return respond(c, migrated);
    return c.json(enterpriseMigrationSchema.parse(migrated.value), 200);
  });

  return app;
}

/** What an installation with no free subscription answers to its routes, whoever asks. */
function notOpen(): { ok: false; error: DomainError } {
  return { ok: false, error: DomainError.forbidden('Not found') };
}

/**
 * The open edition takes the name and the picture from the provider alone
 * (RN-ACC-046, #705), and its accounts have no password of MemorySmith.
 */
function providerProfileOnly(): { ok: false; error: DomainError } {
  return {
    ok: false,
    error: DomainError.forbiddenVisible(
      'Your name and your picture come from the account you sign in with, Google or Microsoft, ' +
        'and MemorySmith keeps no password of yours: change them there.',
      { reason: 'edition' },
    ),
  };
}

/** What the route the connector proxy binds a token through needs. */
export interface ConnectorBindingDependencies {
  readonly verifier: TokenVerifier;
  /** The app client of the connector proxy: the only one whose tokens are bound. */
  readonly connectorClientId: string;
  /**
   * Whether the gateway authenticated this request with IAM.
   * The route is authorized by IAM before it reaches the function, and this is
   * the check that it was: without it, whoever holds a token of the proxy could
   * bind it to any connector they liked.
   */
  readonly signedWithIam: (c: Context) => boolean;
  readonly bindConnector: (context: SubscriptionContext) => BindConnector;
  readonly rebindConnector: (context: SubscriptionContext) => RebindConnector;
}

/**
 * `POST /access/connector-bindings`: the connector proxy records which connector
 * a token it has just handed out belongs to (ADR-009).
 *
 * It is mounted apart from every other route of Access, because no person calls
 * it: it carries no session, it is signed by the proxy, and the token it binds
 * travels in the body. The subscription and the identifier are read from that
 * token's own verified claims and never from the body, so a token can only be
 * bound under the subscription it names.
 */
export function createConnectorBindingRoutes(deps: ConnectorBindingDependencies): Hono {
  const app = new Hono();

  app.post('/', async (c) => {
    // To anyone but the proxy, this route does not exist.
    if (!deps.signedWithIam(c)) return respond(c, err(DomainError.forbidden('Not found')));

    const parsed = connectorBindingRequestSchema.safeParse(await c.req.json().catch(() => null));
    if (!parsed.success) {
      return respond(
        c,
        err(DomainError.validation('Not a connector binding', parsed.error.issues)),
      );
    }
    const binding = parsed.data;

    const token = await deps.verifier.verify(binding.accessToken);
    if (
      !token ||
      token.client_id !== deps.connectorClientId ||
      token.token_use !== 'access' ||
      !token.jti ||
      token.exp === undefined
    ) {
      return respond(
        c,
        err(
          DomainError.validation('The token to bind is not an access token of the connector proxy'),
        ),
      );
    }
    const context = SubscriptionContext.fromClaims(token);
    if (!context.ok) return respond(c, context);
    const expiresAt = Instant.fromEpochMillis(token.exp * 1000);
    if (!expiresAt.ok) return respond(c, expiresAt);

    if (binding.grant === 'authorization_code') {
      const agent = AgentIdentity.create(binding.connector.clientId, binding.connector.clientName);
      if (!agent.ok) return respond(c, agent);
      return respond(
        c,
        await deps.bindConnector(context.value).execute({
          user: context.value.userId,
          tokenId: token.jti,
          tokenExpiresAt: expiresAt.value,
          agent: agent.value,
          refreshTokenHash: binding.refreshTokenHash,
          unexpectedAddresses: binding.unexpectedAddresses ?? null,
        }),
        204,
      );
    }

    return respond(
      c,
      await deps.rebindConnector(context.value).execute({
        user: context.value.userId,
        tokenId: token.jti,
        tokenExpiresAt: expiresAt.value,
        refreshTokenHash: binding.refreshTokenHash,
        rotatedRefreshTokenHash: binding.rotatedRefreshTokenHash,
      }),
      204,
    );
  });

  return app;
}

async function platformAction(
  c: Context<{ Variables: Variables }>,
  useCases: AccessUseCases,
  action: 'approve' | 'reject' | 'suspend' | 'reactivate' | 'status' | 'plan',
): Promise<Response> {
  const request = c.get('access');
  const subscriptionId = SubscriptionId.fromClaim(c.req.param('s') ?? '');
  if (!subscriptionId.ok) return respond(c, subscriptionId);

  const actor = {
    userId: request.profile.userId,
    isPlatformAdmin: request.profile.isPlatformAdmin,
  };
  const by = Authorship.byHuman(request.profile.userId);
  const body = (await c.req.json().catch(() => ({}))) as {
    status?: string;
    reason?: string;
    type?: string;
    quota?: string;
  };

  switch (action) {
    case 'approve':
      return respond(
        c,
        await useCases.reviewSubscription(request).approve({
          actor,
          subscriptionId: subscriptionId.value,
          status: String(body.status ?? 'active'),
          by,
        }),
        204,
      );
    case 'reject':
      return respond(
        c,
        await useCases.reviewSubscription(request).reject({
          actor,
          subscriptionId: subscriptionId.value,
          reason: String(body.reason ?? ''),
          by,
        }),
        204,
      );
    case 'suspend':
      return respond(
        c,
        await useCases.reviewSubscription(request).suspend({
          actor,
          subscriptionId: subscriptionId.value,
          by,
        }),
        204,
      );
    case 'reactivate':
      return respond(
        c,
        await useCases.reviewSubscription(request).reactivate({
          actor,
          subscriptionId: subscriptionId.value,
          status: String(body.status ?? 'active'),
          by,
        }),
        204,
      );
    case 'status':
      return respond(
        c,
        await useCases.reviewSubscription(request).setStatus({
          actor,
          subscriptionId: subscriptionId.value,
          status: String(body.status ?? ''),
          by,
        }),
        204,
      );
    case 'plan':
      return respond(
        c,
        await useCases.reviewSubscription(request).changePlan({
          actor,
          subscriptionId: subscriptionId.value,
          ...(body.type ? { type: String(body.type) } : {}),
          ...(body.quota ? { quota: String(body.quota) } : {}),
          by,
        }),
        204,
      );
  }
}
