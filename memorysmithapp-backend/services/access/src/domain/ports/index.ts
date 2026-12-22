/**
 * Ports of the Access context.
 *
 * Two of them take a SubscriptionContext in their constructor, like every other
 * repository in the system. The other three are THE TWO NAMED EXCEPTIONS of
 * INV-01, plus onboarding, and they are declared apart precisely so they stay
 * countable:
 *
 *  - UserLinkRepository answers "which subscriptions do I take part in?" and
 *    nothing else. Identity is global; a subscription is a link (RN-SUB-011).
 *  - PlatformSubscriptionAdmin serves the platform queue, reading metadata
 *    only through GSI2. It never reaches a notebook or a note, and
 *    it could not: those keys start with a subscription it cannot build.
 *  - SubscriptionOnboarding writes the first items of a brand new
 *    subscription, at the one moment when no context exists yet.
 */

import type {
  AgentIdentity,
  Authorship,
  ConcurrencyError,
  DomainError,
  Instant,
  NotebookId,
  Result,
  SubscriptionContext,
  SubscriptionId,
  SubscriptionStatus,
  UserId,
} from '@memorysmithapp/kernel';
import type { Share, ShareProfile } from '../share/Share.js';
import type { Subscription } from '../subscription/Subscription.js';
import type { AccountLocale, AvatarSource, Email, PersonName } from '../values.js';

/** The subscription the session acts for; there is no findById by design. */
export interface SubscriptionRepository {
  find(): Promise<Subscription | null>;
  save(subscription: Subscription): Promise<Result<void, ConcurrencyError>>;
}

/** One link between a user and a subscription (exception 1). */
export interface SubscriptionLink {
  readonly userId: UserId;
  readonly subscriptionId: SubscriptionId;
  readonly isOwner: boolean;
  readonly isDefault: boolean;
  readonly joinedAt: string;
  /**
   * When this person was first shown what the product is (#167), or null while
   * they never were. It rides on the link because the link is the one item
   * this context already holds about a person, and it is an ATTRIBUTE of it:
   * exception 1 names a key shape, and this adds none.
   */
  readonly welcomedAt: string | null;
}

/**
 * What another context keeps about a member of the subscription, cleared when
 * they leave it: the ceilings Knowledge holds on them, notebook by notebook
 * (RN-ACC-014). The composition root is where the two contexts meet.
 */
export interface MemberCeilings {
  clearFor(user: UserId, by: Authorship): Promise<Result<void, DomainError>>;
}

export interface UserLinkRepository {
  linksOf(user: UserId): Promise<SubscriptionLink[]>;
  /**
   * Writes the link, and never the welcome: joining a subscription says
   * nothing about whether the person has already been welcomed, and an
   * ownership transfer rewrites both ends of a link.
   */
  link(link: Omit<SubscriptionLink, 'welcomedAt'>): Promise<void>;
  /** Records that this person has seen the welcome, on every link they hold. */
  markWelcomed(user: UserId, at: string): Promise<void>;
  unlink(user: UserId, subscriptionId: SubscriptionId): Promise<void>;
  /** Switching the active subscription is an explicit act (RN-SUB-013). */
  setDefault(user: UserId, subscriptionId: SubscriptionId): Promise<void>;
}

/** Exactly the fields the platform screen shows, and no others. */
export interface PlatformSubscriptionView {
  readonly subscriptionId: string;
  readonly ownerEmail: string;
  readonly status: string;
  readonly type: string;
  readonly quota: string;
  readonly requestedAt: string;
  readonly memberCount: number;
}

export interface PlatformSubscriptionAdmin {
  listByStatus(status: SubscriptionStatus): Promise<PlatformSubscriptionView[]>;
  findById(id: SubscriptionId): Promise<Subscription | null>;
  save(subscription: Subscription): Promise<Result<void, ConcurrencyError>>;
}

export interface SubscriptionOnboarding {
  /**
   * Subscription and link, written together; and, for a member's storage of
   * the enterprise subscription (#707), the member's item under it too.
   */
  create(input: {
    subscription: Subscription;
    link: Omit<SubscriptionLink, 'welcomedAt'>;
    member?: Omit<EnterpriseMember, 'removedAt'>;
  }): Promise<Result<void, ConcurrencyError>>;
  /** Whether this user already asked for a subscription of their own. */
  ownedBy(user: UserId): Promise<SubscriptionId | null>;
}

/**
 * Which connector each token of the connector proxy was issued to (ADR-009).
 *
 * Scoped by the subscription of the token itself, like every other repository:
 * a binding is found only under the subscription the token names, so no token
 * can borrow the connector of a session of another subscription (INV-01).
 */
export interface ConnectorBindingRepository {
  /**
   * Records the connector of an access token, once, with the connection it
   * belongs to. It answers false when the token already had one, and that one
   * stays: a token never changes connector.
   */
  bindAccessToken(
    tokenId: string,
    agent: AgentIdentity,
    expiresAt: Instant,
    connectionId: string | null,
  ): Promise<boolean>;
  /** Records, or replaces, the connector and connection a refresh token renews. */
  bindRefreshToken(
    tokenHash: string,
    agent: AgentIdentity,
    expiresAt: Instant,
    connectionId: string | null,
  ): Promise<void>;
  /** The connector of an access token, or null when it has none or it expired. */
  agentOfAccessToken(tokenId: string, now: Instant): Promise<AgentIdentity | null>;
  /** The connector and connection of an access token, or null when it has none or it expired. */
  bindingOfAccessToken(tokenId: string, now: Instant): Promise<ConnectorBinding | null>;
  /** The connector and connection a refresh token renews, or null when it has none or it expired. */
  bindingOfRefreshToken(tokenHash: string, now: Instant): Promise<ConnectorBinding | null>;

  // ---- The connections of a person (#695) ----------------------------------

  /** Records a connection, or records it again under the same identifier. */
  openConnection(connection: Connection): Promise<void>;
  /** One connection of the person, revoked or not, or null. */
  connection(userId: string, connectionId: string): Promise<Connection | null>;
  /** Every connection of the person still kept, revoked ones included. */
  connectionsOf(userId: string): Promise<Connection[]>;
  /** The connection renewed its access at this instant. */
  touchConnection(userId: string, connectionId: string, at: Instant): Promise<void>;
  /** Revokes a live connection of the person; false when there is none to revoke. */
  revokeConnection(userId: string, connectionId: string, at: Instant): Promise<boolean>;
  /** One more refused attempt of a revoked connection, counted in the hour it falls in. */
  recordRefusal(connection: Connection, at: Instant, path: string): Promise<void>;
  /** The hours in which the person's revoked connections were refused, over a period. */
  refusalsOf(
    userId: string,
    from: Instant | null,
    to: Instant | null,
  ): Promise<ConnectionRefusals[]>;
}

/** What a token of the connector proxy was bound to (ADR-009). */
export interface ConnectorBinding {
  readonly agent: AgentIdentity;
  /** The connection of the token; null for a token bound before connections existed. */
  readonly connectionId: string | null;
}

/**
 * One authorization of a connector by a person, from the sign-in that created
 * it until the person disconnects it (#695). Its tokens are renewed under it,
 * and a revoked connection renews none and reaches nothing.
 */
export interface Connection {
  readonly connectionId: string;
  readonly userId: string;
  readonly agent: AgentIdentity;
  readonly connectedAt: Instant;
  readonly lastUsedAt: Instant;
  readonly revokedAt: Instant | null;
  /**
   * The addresses the person allowed it at, when they matched no assistant
   * MemorySmith knows (#708, RN-AGT-090); null when they did, or when it
   * connected before the list existed.
   */
  readonly unexpectedAddresses: UnexpectedAddresses | null;
}

/** The host a client is published at and the one its access is sent to, as the consent page showed them. */
export interface UnexpectedAddresses {
  readonly publishedAt: string;
  readonly sentTo: string;
}

/** The attempts a revoked connection made in one hour, refused (#695). */
export interface ConnectionRefusals {
  readonly connectionId: string;
  readonly agent: AgentIdentity;
  /** The start of the hour. */
  readonly hour: Instant;
  readonly count: number;
  readonly lastAt: Instant;
  /** The last address it tried to reach. */
  readonly lastPath: string;
}

/** What a user is, for the session payload. Identity lives in Cognito. */
export interface UserProfile {
  readonly userId: UserId;
  readonly email: Email;
  readonly name: string;
  readonly isPlatformAdmin: boolean;
}

/**
 * The account itself, where the identity provider keeps it (RN-ACC-018). The
 * language and the name are attributes of the account, because identity is
 * global and belongs to no subscription; the PICTURE is not here, because the
 * product decided it is data of the person inside a subscription (RN-ACC-022).
 */
export interface AccountDirectory {
  /** Records the language every message to this account is written in. */
  setLocale(account: Email, locale: AccountLocale): Promise<void>;
  /** Records the name every screen shows for this person (RN-ACC-021). */
  setName(account: Email, name: PersonName): Promise<void>;
  /**
   * The name recorded on the account, or null when it carries none. It is
   * read where the token cannot answer: a token minted before the change
   * still carries the old name, and a screen that shows it is a screen that
   * refused the edit it just accepted.
   */
  nameOf(account: Email): Promise<string | null>;
  /**
   * Changes the password, proving the current one (RN-ACC-023). It answers a
   * validation failure when the current password is wrong or the new one does
   * not satisfy the policy of the pool, and NEVER says which.
   *
   * It ends the other sessions of the account, which is what a password change
   * means and what the screen says before it happens, and answers this one
   * signed in again, or null when that sign-in failed (RN-ACC-023, #331).
   */
  changePassword(
    account: Email,
    current: string,
    next: string,
  ): Promise<Result<RenewedSession | null, DomainError>>;
}

/** The tokens of a session signed in again, as the identity provider issued them. */
export interface RenewedSession {
  readonly accessToken: string;
  readonly idToken: string;
  readonly refreshToken: string;
  readonly expiresIn: number;
}

/**
 * The face beside a person, INSIDE one subscription (RN-ACC-022).
 *
 * Keyed under the subscription like everything else, which is what keeps
 * INV-01 whole and opens no third exception of it: a picture
 * is data of the membership, not of the global identity. Somebody who takes
 * part in two subscriptions has a picture in each, and that is not an
 * accident — the face your colleagues see and the face your other notebook
 * sees are not obliged to be the same one.
 */
export interface MemberAvatar {
  readonly source: AvatarSource;
  /** The bytes of an uploaded picture, or null for every other source. */
  readonly picture: Uint8Array | null;
  readonly mime: string | null;
}

export interface AvatarRepository {
  find(user: UserId): Promise<MemberAvatar | null>;
  save(user: UserId, avatar: MemberAvatar): Promise<void>;
}

/**
 * What an uploaded picture is allowed to be, injected by the composition root
 * (PE2). The catalogue of types and the reader that checks a declared type
 * against the bytes are published by the contracts package, which `domain/`
 * and `application/` do not import: the root passes the reading in, exactly as
 * it does for the types a notebook accepts.
 */
export interface PictureTypes {
  readonly accepted: readonly string[];
  /** Whether these bytes support the type they were declared under. */
  supports(mime: string, bytes: Uint8Array): boolean;
}

/**
 * Where a share of a notebook is kept (RN-ACC-024), and exception 1 widened
 * (INV-01).
 *
 * A share is written twice in ONE transaction: under the subscription that
 * owns the notebook, an ordinary key, and under the grantee, beside their links
 * to subscriptions. The second is how a grantee's session finds a notebook of
 * another subscription without that subscription coming from a request: the
 * key is taken from its own token. It answers "which notebooks were shared
 * with me?" and nothing else.
 *
 * The owner's side is reached only with the owner's own context, which is the
 * claim of the request that shares or revokes. The grantee's side holds the
 * subscription of the owner, read from the stored item and never from a
 * request.
 */
/**
 * Every save of a share is refused with a `ConcurrencyError`, writing nothing,
 * when the share changed since it was read (`Share.reading`): the item it was
 * read from no longer holds what it held, or the other one holds something
 * else. A share just offered is refused when a share of the same notebook with
 * the same person already waits for an answer or is accepted.
 */
export interface ShareRepository {
  /** Both items, written together with the events of the transition. */
  save(share: Share): Promise<Result<void, ConcurrencyError>>;
  /**
   * The owner revoked: their item goes, and the grantee's stays as the notice
   * of it until they dismiss it (RN-ACC-029).
   */
  saveRevoked(share: Share): Promise<Result<void, ConcurrencyError>>;
  /** The grantee answered no or left: their item goes, the owner's says so. */
  saveClosedByGrantee(share: Share): Promise<Result<void, ConcurrencyError>>;
  /** Only the owner's item, for what the grantee never sees: a notice dismissed. */
  saveOwnerSide(share: Share): Promise<Result<void, ConcurrencyError>>;
  /** A rejected or departed line taken off the owner's list; the grantee holds nothing. */
  removeOutgoing(share: Share): Promise<void>;
  /** The share of one notebook with one person, from the owner's side. */
  findOutgoing(
    owner: SubscriptionContext,
    notebookId: NotebookId,
    grantee: UserId,
  ): Promise<Share | null>;
  /** Every share of one notebook, or of every notebook, from the owner's side. */
  listOutgoing(owner: SubscriptionContext, notebookId: NotebookId | null): Promise<Share[]>;
  /** The share of one notebook with this person, from their own side. */
  findIncoming(grantee: UserId, notebookId: NotebookId): Promise<Share | null>;
  /** Every notebook shared with this person, from their own side. */
  listIncoming(grantee: UserId): Promise<Share[]>;
  /** The grantee dismissed the notice of a revocation: their item goes. */
  dismissIncoming(grantee: UserId, notebookId: NotebookId): Promise<void>;
  /** A notebook was deleted: both items of every share of it go (RN-ACC-028). */
  removeAllOf(owner: SubscriptionContext, notebookId: NotebookId): Promise<void>;
}

/**
 * Who an e-mail belongs to, where identity lives (RN-ACC-025). It answers null
 * for an e-mail with no account, and the use case that asks says nothing
 * different either way.
 */
export interface AccountLookup {
  userIdOf(email: Email): Promise<UserId | null>;
}

/** What a share shows of its notebook, read through the context that owns it. */
export interface SharedNotebookView {
  readonly name: string;
  readonly description: string;
  readonly noteCount: number;
  readonly updatedAt: string;
  /** Its own tags, which everybody who reaches it sees (#601). */
  readonly tags?: readonly string[];
  /**
   * Whether the notebook is declared as a model, and whether its owner already
   * accepted that a model is distributed under CC0 1.0 (#355, #357); null for a
   * notebook that is no model.
   */
  readonly model: { readonly licenceAccepted: boolean } | null;
}

/**
 * The notebooks Access shares and does not hold (RN-ACC-026). The composition
 * root answers it from Knowledge, which Access may not import: the owner's
 * notebooks under the owner's context, and a notebook shared with somebody
 * under the subscription the stored share names.
 */
export interface SharedNotebooks {
  /** A notebook of the session's own subscription, or null when it holds none such. */
  own(owner: SubscriptionContext, notebookId: NotebookId): Promise<SharedNotebookView | null>;
  /** A notebook of the subscription a share names, or null when it is gone. */
  through(share: Share): Promise<SharedNotebookView | null>;
  /** Whether the subscription a share names grants operational access (RN-SUB-007). */
  ownerGrantsAccess(share: Share): Promise<boolean>;
  /** Records the owner's acceptance of CC0 1.0 for the model of a notebook (#357). */
  acceptModelLicence(
    owner: SubscriptionContext,
    notebookId: NotebookId,
    by: Authorship,
  ): Promise<void>;
}

/**
 * The free subscription of the open edition (#705, RN-SUB-027 to RN-SUB-030):
 * its settings, its seats, the people who hold one and the requests each of
 * them makes in a day. Every key is under the free subscription (INV-01), but
 * the link of a person, which is exception 1.
 */
export interface FreeSettings {
  /** Requests a person of it may make in a day, or null for no limit. */
  readonly dailyLimit: number | null;
  /** How many people may hold a seat at once, or null for no ceiling. */
  readonly seatCeiling: number | null;
  readonly seatsTaken: number;
  /** The people the ceiling refused, who hold no link of any kind. */
  readonly waiting: readonly string[];
}

export interface FreePerson {
  readonly userId: UserId;
  readonly joinedAt: string;
  /** The last day the person made a request, or null when none was counted yet. */
  readonly lastActiveOn: string | null;
}

export interface FreeSubscriptionStore {
  /** The settings, or null when the installation has no free subscription. */
  settings(): Promise<FreeSettings | null>;
  /** Writes the free subscription and its settings, when it does not exist yet. */
  open(subscription: Subscription): Promise<void>;
  setLimits(limits: {
    readonly dailyLimit?: number | null;
    readonly seatCeiling?: number | null;
  }): Promise<void>;
  /**
   * Takes a seat for the person and links them, in one transaction under the
   * ceiling: 'full' leaves nothing written but the person among who waits.
   */
  claimSeat(user: UserId, at: string): Promise<'claimed' | 'full'>;
  /** Deletes the person's link and gives their seat back; false when they held none. */
  leave(user: UserId): Promise<boolean>;
  people(): Promise<FreePerson[]>;
  /**
   * Counts one request of the person on that day, refusing it past the limit:
   * the count it reached, or null when the limit was already reached.
   */
  countRequest(user: UserId, day: string, limit: number | null): Promise<number | null>;
  /** Records the day as the person's last activity. */
  touch(user: UserId, day: string): Promise<void>;
  /**
   * Claims the notice of the ceiling for the day: true for the one caller that
   * should send it, false when it was sent already today.
   */
  claimNotice(day: string): Promise<boolean>;
}

/**
 * An invitation of the platform administrator to a subscription of the open
 * edition (#705): kept beside the subscription it opens, so that the
 * maintenance job finds an invitation nobody accepted within its window.
 */
export interface Invitation {
  readonly email: string;
  readonly userId: UserId;
  readonly subscriptionId: SubscriptionId;
  readonly invitedAt: string;
}

export interface InvitationStore {
  record(invitation: Invitation): Promise<void>;
  list(): Promise<Invitation[]>;
  /** False when the subscription had no invitation. */
  forget(subscriptionId: SubscriptionId): Promise<boolean>;
}

/**
 * A notebook offered to an address that has no subscription yet (#741): what
 * becomes a pending share when the person signs in.
 */
export interface InvitationOffer {
  /** The digest its address is looked up by. */
  readonly key: string;
  readonly email: string;
  readonly notebookId: NotebookId;
  readonly ownerSubscriptionId: SubscriptionId;
  readonly ownerUserId: UserId;
  readonly ownerEmail: string;
  readonly profile: ShareProfile;
  readonly invitedAt: Instant;
  readonly expiresAt: Instant;
}

/** The one invitation an address has open, whoever offered it a notebook. */
export interface OpenInvitation {
  readonly key: string;
  readonly invitationId: string;
  /** The subscription of who invited first, under which the history is kept. */
  readonly inviterSubscriptionId: SubscriptionId;
  readonly expiresAt: Instant;
  /** The subscription its acceptance creates, once a sign-in began it. */
  readonly claim: SubscriptionId | null;
  readonly offers: readonly InvitationOffer[];
}

/** Who invited whom, and what became of it (RN-SUB-039); it outlives the notebook. */
export interface MemberInvitation {
  readonly invitationId: string;
  readonly inviterUserId: string;
  readonly inviterEmail: string;
  readonly inviterSubscriptionId: string;
  readonly notebookId: string;
  readonly notebookName: string;
  /** Null once erased: 30 days after an invitation nobody accepted expired. */
  readonly email: string | null;
  readonly invitedAt: Instant;
  readonly expiresAt: Instant;
  readonly joinedAt: Instant | null;
  readonly joinedUserId: string | null;
  readonly canceledAt: Instant | null;
}

/**
 * The invitations of the people of an open installation (#741). What belongs
 * to who invites is under their subscription; what is looked up by an address
 * or a person across them is the platform's, under the free subscription's
 * partition (INV-01), by digest and never by the address itself.
 */
export interface MemberInvitationStore {
  /** Different e-mails a person may ask about in a day, or null when never set. */
  dailyEmails(): Promise<number | null>;
  setDailyEmails(limit: number): Promise<void>;
  /** Counts an e-mail asked about, once a day each; false when it would pass the limit. */
  ask(user: UserId, key: string, day: string, limit: number): Promise<boolean>;
  sentMessage(user: UserId, key: string, day: string): Promise<boolean>;
  /** True for the one caller that sends the person's message of the day to the address. */
  claimMessage(user: UserId, key: string, day: string): Promise<boolean>;
  releaseMessage(user: UserId, key: string, day: string): Promise<void>;
  /** Whether the address asked for no invitation. */
  refuses(key: string): Promise<boolean>;
  keepRefusal(tokenDigest: string, key: string, until: Instant): Promise<void>;
  /** Records the refusal a token of a message stands for; an unknown one does nothing. */
  refuse(tokenDigest: string, at: Instant): Promise<void>;
  /** The invitation of the address, expired or not, or null. */
  open(key: string): Promise<OpenInvitation | null>;
  /**
   * Adds the offer to the invitation it `joins`, or opens another in the place
   * of the expired one it `replaces`; refused when either changed since read.
   */
  invite(input: {
    readonly offer: InvitationOffer;
    readonly notebookName: string;
    readonly joins: string | null;
    readonly replaces: string | null;
    readonly forgetAddressAt: Instant;
  }): Promise<Result<void, ConcurrencyError>>;
  offersOf(owner: SubscriptionContext, notebookId: NotebookId): Promise<InvitationOffer[]>;
  /** Takes the offer back; the invitation is canceled with its last one. False when there is none. */
  withdraw(
    owner: SubscriptionContext,
    notebookId: NotebookId,
    key: string,
    by: Authorship,
  ): Promise<Result<boolean, ConcurrencyError>>;
  /** A notebook was deleted: its offers go, and each invitation stays. */
  removeNotebook(owner: SubscriptionContext, notebookId: NotebookId): Promise<void>;
  /** Fixes the subscription the acceptance creates, the first one proposed winning. */
  claim(
    key: string,
    invitationId: string,
    proposed: SubscriptionId,
  ): Promise<OpenInvitation | null>;
  /** The person came in: the history says who and when, and the invitation closes. */
  complete(
    invitation: OpenInvitation,
    joined: { readonly user: UserId; readonly email: string; readonly at: Instant },
  ): Promise<void>;
  /** The newest first. */
  ofInviter(owner: SubscriptionContext): Promise<MemberInvitation[]>;
  all(): Promise<MemberInvitation[]>;
}

/** What the product tells the platform administrator, and an invited person, by e-mail (#705). */
export interface PlatformNotices {
  /** The person's own message: a subscription waits for them, in their language. */
  invitation(input: { readonly email: string; readonly locale: AccountLocale }): Promise<void>;
  /** Somebody shares a notebook with a person who has no subscription (#741). */
  memberInvitation(input: {
    readonly email: string;
    readonly locale: AccountLocale;
    readonly inviterEmail: string;
    /** Null when what the person wrote is not fit for a message of the platform. */
    readonly inviterName: string | null;
    readonly notebookName: string | null;
    readonly refusalToken: string;
  }): Promise<void>;
  /** Somebody asked for a subscription: approving it is a command of `tools`. */
  subscriptionRequested(input: { readonly email: string }): Promise<void>;
  /** The ceiling of the free subscription refused somebody, and how many wait. */
  freePlacesTaken(input: { readonly waiting: number }): Promise<void>;
  /** A message arrived at an address of the inbox (#731): its text, and what it carries. */
  mailReceived(input: ReceivedMailNotice): Promise<void>;
}

/** What the platform administrator is told of a message the inbox kept (#731). */
export interface ReceivedMailNotice {
  /** The address of the inbox it arrived at, e.g. support@memorysmith.app. */
  readonly address: string;
  /** Who sent it, as its From says it, e.g. `Ana <ana@example.com>`. */
  readonly from: string;
  readonly subject: string;
  /** Its body as text: its text part, or its HTML turned into text. */
  readonly text: string;
  /** Each attachment, named and measured; the notice never carries one. */
  readonly attachments: readonly { readonly name: string; readonly size: number }[];
  /** The identifier `tools inbox` reads and answers it by. */
  readonly id: string;
  /** Whether SES found it spam, or carrying a virus. */
  readonly suspicious: boolean;
}

/**
 * A member of the enterprise subscription (#707, ADR-039), kept under it: who
 * they are and which storage is theirs. The storage is a subscription of its
 * own, whose key space holds everything the member writes (INV-01).
 */
export interface EnterpriseMember {
  readonly userId: UserId;
  readonly email: string;
  readonly storageId: SubscriptionId;
  readonly joinedAt: string;
  /**
   * The name the account carries, written on each sign-in (#738), so a search
   * of the members reads no account of the pool; absent until the first one.
   */
  readonly name?: string | null;
  /** When the platform administrator took them away, or null; their storage stays (INV-11). */
  readonly removedAt: string | null;
}

/**
 * The enterprise subscription of an organization's installation (#707), at
 * its fixed identifier, and its members. Every key is under it (INV-01).
 */
export interface EnterpriseStore {
  /** The enterprise subscription, or null when the installation has not opened it. */
  find(): Promise<Subscription | null>;
  /** Writes it when it does not exist yet; an existing one is left as it is. */
  open(subscription: Subscription): Promise<void>;
  /** Every member ever recorded, those taken away included. */
  members(): Promise<EnterpriseMember[]>;
  member(user: UserId): Promise<EnterpriseMember | null>;
  /**
   * Writes the name a member's account carries, when it changed (#738); a
   * person who is no member is left as they are.
   */
  rename(user: UserId, name: string): Promise<void>;
  /** Records a member, once: a member already recorded keeps their item. */
  join(member: Omit<EnterpriseMember, 'removedAt'>): Promise<void>;
  /**
   * Marks a member as taken away, when and by whom the authorship says
   * (INV-07); false when there is no such member. Taken away once, they stay so.
   */
  remove(user: UserId, by: Authorship): Promise<boolean>;
}

/** The accounts of the platform administrators, by their e-mail (INV-12). */
export interface PlatformAdministrators {
  emails(): Promise<readonly string[]>;
}
