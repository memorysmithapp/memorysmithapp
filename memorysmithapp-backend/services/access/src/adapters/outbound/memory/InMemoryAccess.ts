/**
 * In-memory adapters of the Access context. Every key is built the same way
 * the DynamoDB adapter builds it, so a test that passes here is testing the
 * same isolation the production adapter enforces.
 */

import {
  ConcurrencyError,
  err,
  DomainError,
  ok,
  type AgentIdentity,
  type Authorship,
  type Instant,
  type DomainEvent,
  type EventPublisher,
  type NotebookId,
  type Result,
  type SubscriptionContext,
  SubscriptionId,
  type SubscriptionStatus,
  type UserId,
  ENTERPRISE_SUBSCRIPTION_ID,
} from '@memorysmithapp/kernel';
import { FREE_SUBSCRIPTION_ID } from '@memorysmithapp/contracts';
import type { Subscription } from '../../../domain/subscription/Subscription.js';
import { Share, type ShareReading, type ShareSide } from '../../../domain/share/Share.js';
import { hourOf, type AccountLocale, type Email, type PersonName } from '../../../domain/values.js';
import type {
  EnterpriseMember,
  EnterpriseStore,
  Invitation,
  InvitationStore,
  FreePerson,
  FreeSettings,
  FreeSubscriptionStore,
  PlatformNotices,
  ReceivedMailNotice,
  AccountDirectory,
  AvatarRepository,
  MemberAvatar,
  ConnectorBinding,
  ConnectorBindingRepository,
  Connection,
  ConnectionRefusals,
  PlatformSubscriptionAdmin,
  PlatformSubscriptionView,
  AccountLookup,
  ShareRepository,
  SubscriptionLink,
  SubscriptionOnboarding,
  SubscriptionRepository,
  UserLinkRepository,
  RenewedSession,
} from '../../../domain/ports/index.js';

export class InMemoryAccessDatabase {
  readonly subscriptions = new Map<string, { subscription: Subscription; version: number }>();
  readonly links = new Map<string, SubscriptionLink>();
  readonly connectors = new Map<
    string,
    { agent: AgentIdentity; expiresAt: Instant; connectionId: string | null }
  >();
  readonly connections = new Map<string, Connection>();
  readonly refusals = new Map<string, ConnectionRefusals>();
  readonly avatars = new Map<string, MemberAvatar>();
  /** Both sides of every share, keyed as the table keys them (INV-01). */
  readonly shares = new Map<string, Share>();
  /** The members of the enterprise subscription, by person (#707). */
  readonly enterpriseMembers = new Map<string, EnterpriseMember>();

  clear(): void {
    this.shares.clear();
    this.enterpriseMembers.clear();
    this.subscriptions.clear();
    this.links.clear();
    this.connectors.clear();
    this.connections.clear();
    this.refusals.clear();
    this.avatars.clear();
  }
}

export class InMemorySubscriptionRepository implements SubscriptionRepository {
  constructor(
    private readonly sub: SubscriptionContext,
    private readonly db: InMemoryAccessDatabase,
    private readonly events: EventPublisher,
  ) {}

  async find(): Promise<Subscription | null> {
    return this.db.subscriptions.get(`S#${this.sub.subscriptionId.value}`)?.subscription ?? null;
  }

  async save(subscription: Subscription): Promise<Result<void, ConcurrencyError>> {
    const key = `S#${this.sub.subscriptionId.value}`;
    const stored = this.db.subscriptions.get(key);
    if (stored && stored.version !== subscription.version) {
      return { ok: false, error: new ConcurrencyError() };
    }
    const pending: DomainEvent[] = subscription.pullEvents();
    subscription.markPersisted();
    this.db.subscriptions.set(key, { subscription, version: subscription.version });
    await this.events.publish(pending);
    return ok();
  }
}

/** Exception 1: identity is global, so this one is not subscription-scoped. */
export class InMemoryUserLinkRepository implements UserLinkRepository {
  constructor(private readonly db: InMemoryAccessDatabase) {}

  private key(user: UserId, subscriptionId: SubscriptionId): string {
    return `USER#${user.value}#SUB#${subscriptionId.value}`;
  }

  async linksOf(user: UserId): Promise<SubscriptionLink[]> {
    const prefix = `USER#${user.value}#SUB#`;
    return [...this.db.links.entries()]
      .filter(([key]) => key.startsWith(prefix))
      .map(([, link]) => link);
  }

  async link(link: Omit<SubscriptionLink, 'welcomedAt'>): Promise<void> {
    const key = this.key(link.userId, link.subscriptionId);
    this.db.links.set(key, { ...link, welcomedAt: this.db.links.get(key)?.welcomedAt ?? null });
  }

  async markWelcomed(user: UserId, at: string): Promise<void> {
    for (const link of await this.linksOf(user)) {
      if (link.welcomedAt) continue;
      this.db.links.set(this.key(user, link.subscriptionId), { ...link, welcomedAt: at });
    }
  }

  async unlink(user: UserId, subscriptionId: SubscriptionId): Promise<void> {
    this.db.links.delete(this.key(user, subscriptionId));
  }

  async setDefault(user: UserId, subscriptionId: SubscriptionId): Promise<void> {
    for (const link of await this.linksOf(user)) {
      this.db.links.set(this.key(user, link.subscriptionId), {
        ...link,
        isDefault: link.subscriptionId.equals(subscriptionId),
      });
    }
  }
}

/** Exception 2: metadata only, which is all the platform screen shows. */
export class InMemoryPlatformAdmin implements PlatformSubscriptionAdmin {
  constructor(
    private readonly db: InMemoryAccessDatabase,
    private readonly events: EventPublisher,
  ) {}

  async listByStatus(status: SubscriptionStatus): Promise<PlatformSubscriptionView[]> {
    return [...this.db.subscriptions.values()]
      .filter((entry) => entry.subscription.status.equals(status))
      .map((entry) => ({
        subscriptionId: entry.subscription.id.value,
        ownerEmail: entry.subscription.ownerEmail,
        status: entry.subscription.status.name,
        type: entry.subscription.type.name,
        quota: entry.subscription.quota.name,
        requestedAt: entry.subscription.requestedAt.toISOString(),
        memberCount: entry.subscription.members.length,
      }));
  }

  async findById(id: SubscriptionId): Promise<Subscription | null> {
    return this.db.subscriptions.get(`S#${id.value}`)?.subscription ?? null;
  }

  async save(subscription: Subscription): Promise<Result<void, ConcurrencyError>> {
    const key = `S#${subscription.id.value}`;
    const stored = this.db.subscriptions.get(key);
    if (stored && stored.version !== subscription.version) {
      return { ok: false, error: new ConcurrencyError() };
    }
    const pending = subscription.pullEvents();
    subscription.markPersisted();
    this.db.subscriptions.set(key, { subscription, version: subscription.version });
    await this.events.publish(pending);
    return ok();
  }
}

export class InMemoryOnboarding implements SubscriptionOnboarding {
  constructor(
    private readonly db: InMemoryAccessDatabase,
    private readonly events: EventPublisher,
  ) {}

  async ownedBy(user: UserId): Promise<SubscriptionId | null> {
    const owned = [...this.db.subscriptions.values()].find((entry) =>
      entry.subscription.ownerId.equals(user),
    );
    return owned?.subscription.id ?? null;
  }

  async create(input: {
    subscription: Subscription;
    link: SubscriptionLink;
    member?: Omit<EnterpriseMember, 'removedAt'>;
  }): Promise<Result<void, ConcurrencyError>> {
    if (input.member && this.db.enterpriseMembers.has(input.member.userId.value)) {
      return { ok: false, error: new ConcurrencyError() };
    }
    if (input.member) {
      this.db.enterpriseMembers.set(input.member.userId.value, {
        ...input.member,
        removedAt: null,
      });
    }
    const pending = input.subscription.pullEvents();
    input.subscription.markPersisted();
    this.db.subscriptions.set(`S#${input.subscription.id.value}`, {
      subscription: input.subscription,
      version: input.subscription.version,
    });
    this.db.links.set(
      `USER#${input.link.userId.value}#SUB#${input.link.subscriptionId.value}`,
      input.link,
    );
    await this.events.publish(pending);
    return ok();
  }
}

export class InMemoryConnectorBindingRepository implements ConnectorBindingRepository {
  constructor(
    private readonly sub: SubscriptionContext,
    private readonly db: InMemoryAccessDatabase,
  ) {}

  private key(kind: 'TOKEN' | 'REFRESH', id: string): string {
    return `S#${this.sub.subscriptionId.value}#CONNECTOR#${kind}#${id}`;
  }

  private connectionKey(userId: string, connectionId: string): string {
    return `S#${this.sub.subscriptionId.value}#CONNECTION#${userId}#${connectionId}`;
  }

  async bindAccessToken(
    tokenId: string,
    agent: AgentIdentity,
    expiresAt: Instant,
    connectionId: string | null,
  ): Promise<boolean> {
    const key = this.key('TOKEN', tokenId);
    if (this.db.connectors.has(key)) return false;
    this.db.connectors.set(key, { agent, expiresAt, connectionId });
    return true;
  }

  async bindRefreshToken(
    tokenHash: string,
    agent: AgentIdentity,
    expiresAt: Instant,
    connectionId: string | null,
  ): Promise<void> {
    this.db.connectors.set(this.key('REFRESH', tokenHash), { agent, expiresAt, connectionId });
  }

  async agentOfAccessToken(tokenId: string, now: Instant): Promise<AgentIdentity | null> {
    return this.read(this.key('TOKEN', tokenId), now)?.agent ?? null;
  }

  async bindingOfAccessToken(tokenId: string, now: Instant): Promise<ConnectorBinding | null> {
    return this.read(this.key('TOKEN', tokenId), now);
  }

  async bindingOfRefreshToken(tokenHash: string, now: Instant): Promise<ConnectorBinding | null> {
    return this.read(this.key('REFRESH', tokenHash), now);
  }

  async openConnection(connection: Connection): Promise<void> {
    this.db.connections.set(
      this.connectionKey(connection.userId, connection.connectionId),
      connection,
    );
  }

  async connection(userId: string, connectionId: string): Promise<Connection | null> {
    return this.db.connections.get(this.connectionKey(userId, connectionId)) ?? null;
  }

  async connectionsOf(userId: string): Promise<Connection[]> {
    const prefix = this.connectionKey(userId, '');
    return [...this.db.connections.entries()]
      .filter(([key]) => key.startsWith(prefix))
      .map(([, connection]) => connection);
  }

  async touchConnection(userId: string, connectionId: string, at: Instant): Promise<void> {
    const key = this.connectionKey(userId, connectionId);
    const found = this.db.connections.get(key);
    if (found && !found.revokedAt) this.db.connections.set(key, { ...found, lastUsedAt: at });
  }

  async revokeConnection(userId: string, connectionId: string, at: Instant): Promise<boolean> {
    const key = this.connectionKey(userId, connectionId);
    const found = this.db.connections.get(key);
    if (!found || found.revokedAt) return false;
    this.db.connections.set(key, { ...found, revokedAt: at });
    return true;
  }

  async recordRefusal(connection: Connection, at: Instant, path: string): Promise<void> {
    const hour = hourOf(at);
    const key = `${this.connectionKey(connection.userId, connection.connectionId)}#REFUSED#${hour.toISOString()}`;
    const found = this.db.refusals.get(key);
    this.db.refusals.set(key, {
      connectionId: connection.connectionId,
      agent: connection.agent,
      hour,
      count: (found?.count ?? 0) + 1,
      lastAt: at,
      lastPath: path.slice(0, 200),
    });
  }

  async refusalsOf(
    userId: string,
    from: Instant | null,
    to: Instant | null,
  ): Promise<ConnectionRefusals[]> {
    const prefix = this.connectionKey(userId, '');
    return [...this.db.refusals.entries()]
      .filter(([key]) => key.startsWith(prefix))
      .map(([, refusals]) => refusals)
      .filter(
        (refusals) =>
          (!from || !refusals.lastAt.isBefore(from)) && (!to || refusals.lastAt.isAtOrBefore(to)),
      );
  }

  private read(key: string, now: Instant): ConnectorBinding | null {
    const found = this.db.connectors.get(key);
    if (!found || found.expiresAt.isAtOrBefore(now)) return null;
    return { agent: found.agent, connectionId: found.connectionId };
  }
}

/** The language of each account, kept by e-mail, as the identity provider keeps it. */
export class InMemoryAccountDirectory implements AccountDirectory {
  readonly locales = new Map<string, string>();
  readonly names = new Map<string, string>();
  readonly passwords = new Map<string, string>();

  async setLocale(account: Email, locale: AccountLocale): Promise<void> {
    this.locales.set(account.value, locale.name);
  }

  async setName(account: Email, name: PersonName): Promise<void> {
    this.names.set(account.value, name.value);
  }

  async nameOf(account: Email): Promise<string | null> {
    return this.names.get(account.value) ?? null;
  }

  /**
   * The same refusal for both halves, like the real one: which of the two
   * failed is exactly what an unauthenticated retry must not learn.
   */
  async changePassword(
    account: Email,
    current: string,
    next: string,
  ): Promise<Result<RenewedSession | null, DomainError>> {
    const held = this.passwords.get(account.value);
    if (held !== undefined && held !== current) {
      return { ok: false, error: DomainError.validation('The password could not be changed') };
    }
    this.passwords.set(account.value, next);
    return ok({
      accessToken: `access.${account.value}`,
      idToken: `id.${account.value}`,
      refreshToken: `refresh.${account.value}`,
      expiresIn: 3600,
    });
  }
}

/** The same, in memory: one picture per person per subscription. */
export class InMemoryAvatarRepository implements AvatarRepository {
  constructor(
    private readonly sub: SubscriptionContext,
    private readonly db: InMemoryAccessDatabase,
  ) {}

  private key(user: UserId): string {
    return `S#${this.sub.subscriptionId.value}#AVATAR#${user.value}`;
  }

  async find(user: UserId): Promise<MemberAvatar | null> {
    return this.db.avatars.get(this.key(user)) ?? null;
  }

  async save(user: UserId, avatar: MemberAvatar): Promise<void> {
    this.db.avatars.set(this.key(user), avatar);
  }
}

const ownerSide = (owner: string, notebookId: string, grantee: string): string =>
  `S#${owner}|SHARE#${notebookId}#USER#${grantee}`;
const granteeSide = (grantee: string, notebookId: string): string =>
  `USER#${grantee}|SHARED#${notebookId}`;

/** A copy, so what is kept never changes under a use case still holding it. */
function copyOf(share: Share, side: ShareSide): Share {
  return Share.rehydrate(
    {
      notebookId: share.notebookId,
      ownerSubscriptionId: share.ownerSubscriptionId,
      ownerUserId: share.ownerUserId,
      ownerEmail: share.ownerEmail,
      granteeUserId: share.granteeUserId,
      granteeEmail: share.granteeEmail,
      profile: share.profile,
      pendingProfile: share.pendingProfile,
      pendingSince: share.pendingSince,
      state: share.state,
      sharedAt: share.sharedAt,
      answeredAt: share.answeredAt,
      notifyOwner: share.notifyOwner,
      ownerSeenAt: share.ownerSeenAt,
    },
    side,
  );
}

/** Whether a stored item still holds what a share was read as. */
function holds(stored: Share, reading: ShareReading): boolean {
  return (
    stored.state === reading.state &&
    stored.sharedAt.toISOString() === reading.sharedAt.toISOString() &&
    stored.profile === reading.profile &&
    stored.pendingProfile === reading.pendingProfile
  );
}

/** Both items of a share, under the keys the table uses, and its events published. */
export class InMemoryShareRepository implements ShareRepository {
  constructor(
    private readonly db: InMemoryAccessDatabase,
    private readonly events: EventPublisher,
  ) {}

  private owner(share: Share): string {
    return ownerSide(
      share.ownerSubscriptionId.value,
      share.notebookId.value,
      share.granteeUserId.value,
    );
  }

  private grantee(share: Share): string {
    return granteeSide(share.granteeUserId.value, share.notebookId.value);
  }

  private async publish(share: Share): Promise<void> {
    await this.events.publish(share.pullEvents());
  }

  /**
   * The condition the table puts on every save of a share: the item it was
   * read from still holds what it was read as, and the other one is gone or
   * holds the same; a share just offered finds none waiting or accepted.
   */
  private unchanged(share: Share): boolean {
    const owner = this.db.shares.get(this.owner(share));
    const grantee = this.db.shares.get(this.grantee(share));
    const { reading } = share;
    if (!reading) return !owner?.standsInTheWay && !grantee?.standsInTheWay;
    const [read, other] = reading.side === 'owner' ? [owner, grantee] : [grantee, owner];
    return !!read && holds(read, reading) && (!other || holds(other, reading));
  }

  async save(share: Share): Promise<Result<void, ConcurrencyError>> {
    if (!this.unchanged(share)) return err(new ConcurrencyError());
    this.db.shares.set(this.owner(share), copyOf(share, 'owner'));
    this.db.shares.set(this.grantee(share), copyOf(share, 'grantee'));
    await this.publish(share);
    return ok();
  }

  async saveRevoked(share: Share): Promise<Result<void, ConcurrencyError>> {
    if (!this.unchanged(share)) return err(new ConcurrencyError());
    this.db.shares.delete(this.owner(share));
    this.db.shares.set(this.grantee(share), copyOf(share, 'grantee'));
    await this.publish(share);
    return ok();
  }

  async saveClosedByGrantee(share: Share): Promise<Result<void, ConcurrencyError>> {
    if (!this.unchanged(share)) return err(new ConcurrencyError());
    this.db.shares.set(this.owner(share), copyOf(share, 'owner'));
    this.db.shares.delete(this.grantee(share));
    await this.publish(share);
    return ok();
  }

  async saveOwnerSide(share: Share): Promise<Result<void, ConcurrencyError>> {
    if (!this.unchanged(share)) return err(new ConcurrencyError());
    this.db.shares.set(this.owner(share), copyOf(share, 'owner'));
    return ok();
  }

  async removeOutgoing(share: Share): Promise<void> {
    this.db.shares.delete(this.owner(share));
  }

  async findOutgoing(
    owner: SubscriptionContext,
    notebookId: NotebookId,
    grantee: UserId,
  ): Promise<Share | null> {
    const found = this.db.shares.get(
      ownerSide(owner.subscriptionId.value, notebookId.value, grantee.value),
    );
    return found ? copyOf(found, 'owner') : null;
  }

  async listOutgoing(owner: SubscriptionContext, notebookId: NotebookId | null): Promise<Share[]> {
    const prefix = `S#${owner.subscriptionId.value}|SHARE#${notebookId ? `${notebookId.value}#` : ''}`;
    return [...this.db.shares.entries()]
      .filter(([key]) => key.startsWith(prefix))
      .map(([, share]) => copyOf(share, 'owner'));
  }

  async findIncoming(grantee: UserId, notebookId: NotebookId): Promise<Share | null> {
    const found = this.db.shares.get(granteeSide(grantee.value, notebookId.value));
    return found ? copyOf(found, 'grantee') : null;
  }

  async listIncoming(grantee: UserId): Promise<Share[]> {
    const prefix = `USER#${grantee.value}|SHARED#`;
    return [...this.db.shares.entries()]
      .filter(([key]) => key.startsWith(prefix))
      .map(([, share]) => copyOf(share, 'grantee'));
  }

  async dismissIncoming(grantee: UserId, notebookId: NotebookId): Promise<void> {
    this.db.shares.delete(granteeSide(grantee.value, notebookId.value));
  }

  async removeAllOf(owner: SubscriptionContext, notebookId: NotebookId): Promise<void> {
    for (const share of await this.listOutgoing(owner, notebookId)) {
      this.db.shares.delete(this.owner(share));
      this.db.shares.delete(this.grantee(share));
    }
  }
}

/** Who an e-mail belongs to, as the identity provider would answer it. */
export class InMemoryAccountLookup implements AccountLookup {
  readonly accounts = new Map<string, UserId>();

  register(email: Email, user: UserId): void {
    this.accounts.set(email.value, user);
  }

  async userIdOf(email: Email): Promise<UserId | null> {
    return this.accounts.get(email.value) ?? null;
  }
}

function need<T>(result: Result<T, DomainError>): T {
  if (!result.ok) throw new Error(result.error.message);
  return result.value;
}

/** The free subscription of the open edition, in memory (#705). */
export class InMemoryFreeSubscription implements FreeSubscriptionStore {
  private state: {
    dailyLimit: number | null;
    seatCeiling: number | null;
    taken: number;
    waiting: Set<string>;
    noticeOn: string | null;
  } | null = null;
  readonly people_ = new Map<string, FreePerson>();
  readonly days = new Map<string, number>();

  constructor(
    private readonly db: InMemoryAccessDatabase,
    private readonly events: EventPublisher,
  ) {}

  async settings(): Promise<FreeSettings | null> {
    if (!this.state) return null;
    return {
      dailyLimit: this.state.dailyLimit,
      seatCeiling: this.state.seatCeiling,
      seatsTaken: this.state.taken,
      waiting: [...this.state.waiting],
    };
  }

  async open(subscription: Subscription): Promise<void> {
    if (this.state) return;
    const pending = subscription.pullEvents();
    subscription.markPersisted();
    this.db.subscriptions.set(`S#${subscription.id.value}`, {
      subscription,
      version: subscription.version,
    });
    this.state = {
      dailyLimit: null,
      seatCeiling: null,
      taken: 0,
      waiting: new Set(),
      noticeOn: null,
    };
    await this.events.publish(pending);
  }

  async setLimits(limits: {
    readonly dailyLimit?: number | null;
    readonly seatCeiling?: number | null;
  }): Promise<void> {
    if (!this.state) throw new Error('no free subscription');
    if (limits.dailyLimit !== undefined) this.state.dailyLimit = limits.dailyLimit;
    if (limits.seatCeiling !== undefined) this.state.seatCeiling = limits.seatCeiling;
  }

  async claimSeat(user: UserId, at: string): Promise<'claimed' | 'full'> {
    if (!this.state) throw new Error('no free subscription');
    const full = this.state.seatCeiling !== null && this.state.taken >= this.state.seatCeiling;
    if (full || this.people_.has(user.value)) {
      if (full) this.state.waiting.add(user.value);
      return full ? 'full' : 'claimed';
    }
    this.state.taken += 1;
    this.state.waiting.delete(user.value);
    this.people_.set(user.value, { userId: user, joinedAt: at, lastActiveOn: null });
    const id = need(SubscriptionId.fromClaim(FREE_SUBSCRIPTION_ID));
    this.db.links.set(`USER#${user.value}#SUB#${FREE_SUBSCRIPTION_ID}`, {
      userId: user,
      subscriptionId: id,
      isOwner: false,
      isDefault: true,
      joinedAt: at,
      welcomedAt: null,
    });
    return 'claimed';
  }

  async leave(user: UserId): Promise<boolean> {
    this.db.links.delete(`USER#${user.value}#SUB#${FREE_SUBSCRIPTION_ID}`);
    if (!this.state || !this.people_.delete(user.value)) return false;
    this.state.taken -= 1;
    return true;
  }

  async people(): Promise<FreePerson[]> {
    return [...this.people_.values()];
  }

  async countRequest(user: UserId, day: string, limit: number | null): Promise<number | null> {
    const key = `${day}#${user.value}`;
    const count = this.days.get(key) ?? 0;
    if (limit !== null && count >= limit) return null;
    this.days.set(key, count + 1);
    return count + 1;
  }

  async touch(user: UserId, day: string): Promise<void> {
    const person = this.people_.get(user.value);
    if (person) this.people_.set(user.value, { ...person, lastActiveOn: day });
  }

  async claimNotice(day: string): Promise<boolean> {
    if (!this.state || (this.state.noticeOn !== null && this.state.noticeOn >= day)) return false;
    this.state.noticeOn = day;
    return true;
  }
}

/** The notices the platform administrator would receive, kept for a test to read. */
export class RecordingPlatformNotices implements PlatformNotices {
  readonly sent: Array<{ kind: string; detail: string | number }> = [];

  async invitation(input: {
    readonly email: string;
    readonly locale: AccountLocale;
  }): Promise<void> {
    this.sent.push({ kind: 'invitation', detail: `${input.email} ${input.locale.name}` });
  }

  async subscriptionRequested(input: { readonly email: string }): Promise<void> {
    this.sent.push({ kind: 'requested', detail: input.email });
  }

  async freePlacesTaken(input: { readonly waiting: number }): Promise<void> {
    this.sent.push({ kind: 'full', detail: input.waiting });
  }

  /** The last invitation of each address, whole, for what a test follows from it (#741). */
  readonly memberInvitations = new Map<
    string,
    Parameters<PlatformNotices['memberInvitation']>[0]
  >();

  async memberInvitation(input: Parameters<PlatformNotices['memberInvitation']>[0]): Promise<void> {
    this.sent.push({ kind: 'memberInvitation', detail: input.email });
    this.memberInvitations.set(input.email, input);
  }

  async mailReceived(input: ReceivedMailNotice): Promise<void> {
    this.sent.push({ kind: 'mail', detail: `${input.address} ${input.id}` });
  }
}

/** The invitations of the open edition, in memory (#705). */
export class InMemoryInvitations implements InvitationStore {
  readonly invitations = new Map<string, Invitation>();

  async record(invitation: Invitation): Promise<void> {
    this.invitations.set(invitation.subscriptionId.value, invitation);
  }

  async list(): Promise<Invitation[]> {
    return [...this.invitations.values()];
  }

  async forget(subscriptionId: SubscriptionId): Promise<boolean> {
    return this.invitations.delete(subscriptionId.value);
  }
}

/** The enterprise subscription and its members, in memory (#707). */
export class InMemoryEnterprise implements EnterpriseStore {
  constructor(
    private readonly db: InMemoryAccessDatabase,
    private readonly events: EventPublisher,
  ) {}

  async find(): Promise<Subscription | null> {
    return this.db.subscriptions.get(`S#${ENTERPRISE_SUBSCRIPTION_ID}`)?.subscription ?? null;
  }

  async open(subscription: Subscription): Promise<void> {
    if (this.db.subscriptions.has(`S#${subscription.id.value}`)) return;
    const pending = subscription.pullEvents();
    subscription.markPersisted();
    this.db.subscriptions.set(`S#${subscription.id.value}`, {
      subscription,
      version: subscription.version,
    });
    await this.events.publish(pending);
  }

  async members(): Promise<EnterpriseMember[]> {
    return [...this.db.enterpriseMembers.values()];
  }

  async member(user: UserId): Promise<EnterpriseMember | null> {
    return this.db.enterpriseMembers.get(user.value) ?? null;
  }

  async rename(user: UserId, name: string): Promise<void> {
    const found = this.db.enterpriseMembers.get(user.value);
    if (found) this.db.enterpriseMembers.set(user.value, { ...found, name });
  }

  async join(member: Omit<EnterpriseMember, 'removedAt'>): Promise<void> {
    if (this.db.enterpriseMembers.has(member.userId.value)) return;
    this.db.enterpriseMembers.set(member.userId.value, { ...member, removedAt: null });
  }

  async remove(user: UserId, by: Authorship): Promise<boolean> {
    const found = this.db.enterpriseMembers.get(user.value);
    if (!found) return false;
    this.db.enterpriseMembers.set(user.value, {
      ...found,
      removedAt: found.removedAt ?? by.at.toISOString(),
    });
    return true;
  }
}
