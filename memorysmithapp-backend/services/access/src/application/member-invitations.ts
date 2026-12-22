/**
 * Inviting a person to MemorySmith by sharing a notebook with them (#741,
 * RN-SUB-037 to RN-SUB-041), in the open edition alone.
 *
 * The owner of a notebook who shares it with an e-mail that has no
 * subscription is told so and may invite it. The invitation is kept, with the
 * notebook and the profile offered, until the person signs in with that same
 * address: their subscription then starts, of the quota an invitation gives,
 * and every notebook offered becomes a pending share. Nothing is created
 * before that sign-in, and the message carries no secret: signing in with the
 * address invited is the whole of the proof.
 *
 * An address is always looked up by its digest, so a key never spells one.
 */

import { createHash, randomBytes } from 'node:crypto';
import {
  Authorship,
  DomainError,
  err,
  Instant,
  type NotebookId,
  ok,
  type Result,
  type SubscriptionContext,
  SubscriptionId,
  SubscriptionStatus,
  type UserId,
} from '@memorysmithapp/kernel';
import { Share, type ShareProfile } from '../domain/share/Share.js';
import { Subscription } from '../domain/subscription/Subscription.js';
import { AccountLocale, Email, StorageQuota } from '../domain/values.js';
import type {
  AccountLookup,
  InvitationOffer,
  MemberInvitation,
  MemberInvitationStore,
  PlatformNotices,
  PlatformSubscriptionAdmin,
  ShareRepository,
  SubscriptionOnboarding,
  UserLinkRepository,
} from '../domain/ports/index.js';
import { utcDay, type SignInLink } from './free.js';

/** How long an invitation holds, counted from its last message. */
export const INVITATION_DAYS = 7;
/** How long the address of an invitation nobody accepted is kept after it expires. */
export const INVITED_ADDRESS_DAYS = 30;
/** How long the link that refuses further invitations works. */
const REFUSAL_LINK_DAYS = 90;
/** How many different e-mails a person asks about in a day, unless the platform says otherwise. */
export const DEFAULT_DAILY_EMAILS = 100;
/** How many notebooks wait for one address at once. */
const MOST_OFFERS = 25;

const GRANTING = new Set(['trial', 'active']);

const digest = (text: string): string => createHash('sha256').update(text).digest('hex');

/** What an address is looked up by. */
export function inviteeKey(email: Email): string {
  return digest(email.value);
}

/**
 * Text a person wrote, as a message of the platform may carry it: on one
 * line, short, and never anything a mail client would turn into a link, which
 * would make the platform's own message a way to send one. Null leaves it out.
 */
export function quotable(text: string): string | null {
  const line = text.replace(/[\p{C}\s]+/gu, ' ').trim();
  if (line === '' || /:\/\/|www\.|@|[\p{L}\p{N}]\.\p{L}{2,}/iu.test(line)) return null;
  return line.length > 80 ? `${line.slice(0, 79)}…` : line;
}

/** Where an e-mail stands, to somebody sharing a notebook with it. */
export type EmailStanding =
  | { readonly kind: 'subscriber'; readonly userId: UserId }
  /** No account, the free subscription, or a request still waiting. */
  | { readonly kind: 'invitable'; readonly userId: UserId | null }
  /** Never invited, and the answer does not say why. */
  | { readonly kind: 'refused' };

export interface MemberInvitationDependencies {
  readonly store: MemberInvitationStore;
  readonly accounts: AccountLookup;
  readonly onboarding: SubscriptionOnboarding;
  readonly statusOf: (id: SubscriptionId) => Promise<string | null>;
  /** The addresses of the platform administrators, who hold no subscription (INV-12). */
  readonly administrators: () => Promise<readonly string[]>;
  readonly notices: PlatformNotices;
  readonly clock?: () => Instant;
}

export interface InvitationRequest {
  readonly context: SubscriptionContext;
  readonly owner: { readonly email: Email; readonly name: string };
  readonly notebook: { readonly id: NotebookId; readonly name: string };
  readonly email: Email;
  readonly profile: ShareProfile;
  readonly locale: string;
}

/** What sharing a notebook asks of the invitations. */
export class MemberInvitations {
  private readonly now: () => Instant;

  constructor(private readonly deps: MemberInvitationDependencies) {
    this.now = deps.clock ?? (() => Instant.now());
  }

  /**
   * Where the e-mail stands, asked at most for a number of different e-mails
   * a day (RN-SUB-040): the answer says who is a client, so nobody may ask it
   * of a list. Past the number nothing about the e-mail is read.
   */
  async standingOf(asking: UserId, email: Email): Promise<Result<EmailStanding, DomainError>> {
    const { store, accounts, onboarding } = this.deps;
    const key = inviteeKey(email);
    const limit = (await store.dailyEmails()) ?? DEFAULT_DAILY_EMAILS;
    if (!(await store.ask(asking, key, this.today(), limit))) {
      return err(
        DomainError.limitExceeded(
          `A person shares with at most ${String(limit)} different e-mails a day: try again tomorrow`,
          { reason: 'DAILY_EMAILS' },
        ),
      );
    }
    const userId = await accounts.userIdOf(email);
    const owned = userId ? await onboarding.ownedBy(userId) : null;
    const status = owned ? await this.deps.statusOf(owned) : null;
    if (userId && status && GRANTING.has(status)) return ok({ kind: 'subscriber', userId });
    if (status && status !== 'pending_approval') return ok({ kind: 'refused' });
    if ((await this.deps.administrators()).some((each) => each.toLowerCase() === email.value)) {
      return ok({ kind: 'refused' });
    }
    if (await store.refuses(key)) return ok({ kind: 'refused' });
    return ok({ kind: 'invitable', userId });
  }

  /** Records the invitation, or adds the notebook to the one open, and sends the message. */
  async invite(input: InvitationRequest): Promise<Result<void, DomainError>> {
    const at = this.now();
    const key = inviteeKey(input.email);
    const found = await this.deps.store.open(key);
    const open = found && found.expiresAt.isAfter(at) ? found : null;
    const again = open?.offers.some((offer) => offer.notebookId.equals(input.notebook.id));
    if (open && !again && open.offers.length >= MOST_OFFERS) {
      return err(
        DomainError.conflict('Too many notebooks already wait for this person', {
          reason: 'TOO_MANY_OFFERS',
        }),
      );
    }
    const offer: InvitationOffer = {
      key,
      email: input.email.value,
      notebookId: input.notebook.id,
      ownerSubscriptionId: input.context.subscriptionId,
      ownerUserId: input.context.userId,
      ownerEmail: input.owner.email.value,
      profile: input.profile,
      invitedAt: at,
      expiresAt: at.plusDays(INVITATION_DAYS),
    };
    const written = await this.deps.store.invite({
      offer,
      notebookName: input.notebook.name,
      joins: open?.invitationId ?? null,
      replaces: open ? null : (found?.invitationId ?? null),
      forgetAddressAt: offer.expiresAt.plusDays(INVITED_ADDRESS_DAYS),
    });
    if (!written.ok) return written;
    await this.send(input, at);
    return ok();
  }

  /** Whether the person already sent this address its message of the day. */
  async sentToday(asking: UserId, email: Email): Promise<boolean> {
    return this.deps.store.sentMessage(asking, inviteeKey(email), this.today());
  }

  /**
   * One message a day from one person to one address (RN-SUB-040), however
   * many notebooks they offer it. One that did not leave may be tried again.
   */
  private async send(input: InvitationRequest, at: Instant): Promise<void> {
    const { store, notices } = this.deps;
    const key = inviteeKey(input.email);
    const day = this.today();
    const sender = input.context.userId;
    if (!(await store.claimMessage(sender, key, day))) return;
    try {
      const token = randomBytes(32).toString('base64url');
      await store.keepRefusal(digest(token), key, at.plusDays(REFUSAL_LINK_DAYS));
      const locale = AccountLocale.create(input.locale);
      await notices.memberInvitation({
        email: input.email.value,
        locale: locale.ok ? locale.value : AccountLocale.DEFAULT,
        inviterEmail: input.owner.email.value,
        inviterName: quotable(input.owner.name),
        notebookName: quotable(input.notebook.name),
        refusalToken: token,
      });
    } catch (error) {
      await store.releaseMessage(sender, key, day);
      throw error;
    }
  }

  private today(): string {
    return utcDay(new Date(this.now().epochMillis));
  }
}

/** The people a notebook is offered to who did not come in yet, for its owner. */
export class ListNotebookInvitations {
  constructor(private readonly store: MemberInvitationStore) {}

  async execute(input: {
    context: SubscriptionContext;
    notebookId: NotebookId;
  }): Promise<Result<InvitationOffer[], DomainError>> {
    return ok(await this.store.offersOf(input.context, input.notebookId));
  }
}

/** Sends the message of an invitation again, which renews it. */
export class ResendInvitation {
  constructor(
    private readonly store: MemberInvitationStore,
    private readonly invitations: MemberInvitations,
    private readonly nameOf: (
      owner: SubscriptionContext,
      notebookId: NotebookId,
    ) => Promise<string | null>,
  ) {}

  async execute(input: {
    context: SubscriptionContext;
    owner: { readonly email: Email; readonly name: string };
    notebookId: NotebookId;
    key: string;
    locale: string;
  }): Promise<Result<void, DomainError>> {
    const offers = await this.store.offersOf(input.context, input.notebookId);
    const offer = offers.find((each) => each.key === input.key);
    const name = offer ? await this.nameOf(input.context, input.notebookId) : null;
    const email = Email.create(offer?.email ?? '');
    if (!offer || name === null || !email.ok) {
      return err(DomainError.notFound('Invitation not found'));
    }
    if (await this.invitations.sentToday(input.context.userId, email.value)) {
      return err(
        DomainError.conflict('This person was sent a message today: send it again tomorrow', {
          reason: 'SENT_TODAY',
        }),
      );
    }
    const standing = await this.invitations.standingOf(input.context.userId, email.value);
    if (!standing.ok) return standing;
    if (standing.value.kind !== 'invitable') return err(notInvitable());
    return this.invitations.invite({
      context: input.context,
      owner: input.owner,
      notebook: { id: input.notebookId, name },
      email: email.value,
      profile: offer.profile,
      locale: input.locale,
    });
  }
}

/** An e-mail that may not be invited, with no word of why (RN-SUB-037). */
export function notInvitable(): DomainError {
  return DomainError.conflict('This e-mail cannot be invited', { reason: 'NOT_INVITABLE' });
}

/** Takes a notebook back from an invitation, which is canceled with its last one. */
export class CancelInvitation {
  constructor(private readonly store: MemberInvitationStore) {}

  async execute(input: {
    context: SubscriptionContext;
    notebookId: NotebookId;
    key: string;
    by: Authorship;
  }): Promise<Result<void, DomainError>> {
    for (let attempt = 1; ; attempt++) {
      const withdrawn = await this.store.withdraw(
        input.context,
        input.notebookId,
        input.key,
        input.by,
      );
      if (!withdrawn.ok) {
        if (attempt < 3) continue;
        return withdrawn;
      }
      return withdrawn.value ? ok() : err(DomainError.notFound('Invitation not found'));
    }
  }
}

/** Who a person invited, and what became of each (RN-SUB-039). */
export class ListOwnInvitations {
  constructor(private readonly store: MemberInvitationStore) {}

  async execute(input: {
    context: SubscriptionContext;
  }): Promise<Result<MemberInvitation[], DomainError>> {
    return ok(await this.store.ofInviter(input.context));
  }
}

export type InvitationOutcome = 'waiting' | 'joined' | 'expired' | 'canceled';

export function outcomeOf(invitation: MemberInvitation, now: Instant): InvitationOutcome {
  if (invitation.joinedAt) return 'joined';
  if (invitation.canceledAt) return 'canceled';
  return invitation.expiresAt.isAfter(now) ? 'waiting' : 'expired';
}

interface PlatformActor {
  readonly userId: UserId;
  readonly isPlatformAdmin: boolean;
}

/** Every invitation of the installation and the daily number, to the platform administrator. */
export class ListPlatformMemberInvitations {
  constructor(private readonly store: MemberInvitationStore) {}

  async execute(input: {
    actor: PlatformActor;
  }): Promise<Result<{ dailyEmails: number; invitations: MemberInvitation[] }, DomainError>> {
    if (!input.actor.isPlatformAdmin) return err(DomainError.forbidden('Not found'));
    const [dailyEmails, invitations] = await Promise.all([
      this.store.dailyEmails(),
      this.store.all(),
    ]);
    return ok({ dailyEmails: dailyEmails ?? DEFAULT_DAILY_EMAILS, invitations });
  }
}

/** Sets how many different e-mails a person shares with in a day. */
export class SetDailyEmails {
  constructor(private readonly store: MemberInvitationStore) {}

  async execute(input: {
    actor: PlatformActor;
    dailyEmails: unknown;
  }): Promise<Result<void, DomainError>> {
    if (!input.actor.isPlatformAdmin) return err(DomainError.forbidden('Not found'));
    const value = input.dailyEmails;
    if (typeof value !== 'number' || !Number.isInteger(value) || value < 1 || value > 1000) {
      return err(
        DomainError.validation('The daily number of e-mails is a whole number, 1 to 1000'),
      );
    }
    await this.store.setDailyEmails(value);
    return ok();
  }
}

/**
 * An address that asks for no other invitation (RN-SUB-040), by the link of
 * its message. The answer is the same whatever the token is.
 */
export class RefuseInvitations {
  constructor(private readonly store: MemberInvitationStore) {}

  async execute(token: unknown): Promise<void> {
    if (typeof token !== 'string' || !/^[\w-]{43}$/.test(token)) return;
    await this.store.refuse(digest(token), Instant.now());
  }
}

/**
 * What the sign-in of an invited person does (RN-SUB-038), before the free
 * subscription is settled: their subscription starts with the quota of an
 * invitation, or the one they had asked for is approved with it, and every
 * notebook offered becomes a pending share of theirs. It answers their links
 * as they are after it.
 *
 * Running it twice gives nothing twice: the identifier of the subscription is
 * claimed on the invitation first, and a share already offered stands.
 */
export class AcceptMemberInvitation {
  constructor(
    private readonly deps: {
      readonly store: MemberInvitationStore;
      readonly onboarding: SubscriptionOnboarding;
      readonly platform: PlatformSubscriptionAdmin;
      readonly links: UserLinkRepository;
      readonly shares: ShareRepository;
      readonly clock?: () => Instant;
    },
  ) {}

  async execute(input: {
    user: UserId;
    email: Email;
    links: readonly SignInLink[];
  }): Promise<SignInLink[]> {
    const { store, links } = this.deps;
    const at = this.deps.clock?.() ?? Instant.now();
    const key = inviteeKey(input.email);
    const waiting = await store.open(key);
    if (!waiting || !waiting.expiresAt.isAfter(at)) return [...input.links];

    const own = input.links.find((link) => link.isOwner);
    // An invitation never undoes a decision of the platform administrator.
    if (own && !GRANTING.has(own.status) && own.status !== 'pending_approval') {
      return [...input.links];
    }
    const invitation = await store.claim(key, waiting.invitationId, SubscriptionId.generate());
    if (!invitation?.claim) return [...input.links];

    const by = Authorship.byHuman(input.user, at);
    const ownId = own ? SubscriptionId.fromClaim(own.subscriptionId) : ok(invitation.claim);
    if (!ownId.ok) return [...input.links];
    if (!own) await this.start(ownId.value, input, by);
    else if (own.status === 'pending_approval') await this.approve(ownId.value, input.user, by);
    if (input.links.length > 0) await links.setDefault(input.user, ownId.value);

    await Promise.all(
      invitation.offers
        .filter((offer) => offer.expiresAt.isAfter(at))
        .map((offer) => this.offer(offer, input.user, input.email)),
    );
    await store.complete(invitation, { user: input.user, email: input.email.value, at });

    return [
      ...input.links.filter((link) => link !== own).map((link) => ({ ...link, isDefault: false })),
      {
        subscriptionId: ownId.value.value,
        isOwner: true,
        isDefault: true,
        status: own && GRANTING.has(own.status) ? own.status : 'active',
      },
    ];
  }

  /** Asked and approved in one write, as a member's storage is: the platform's rule approves it. */
  private async start(
    id: SubscriptionId,
    input: { user: UserId; email: Email; links: readonly SignInLink[] },
    by: Authorship,
  ): Promise<void> {
    const requested = Subscription.request({
      id,
      ownerId: input.user,
      ownerEmail: input.email.value,
      quota: StorageQuota.INVITED,
      by,
    });
    if (!requested.ok) throw new Error(requested.error.message);
    const approved = requested.value.approve(SubscriptionStatus.ACTIVE, input.user, by);
    if (!approved.ok) throw new Error(approved.error.message);
    // Refused only when another sign-in of the same person wrote it first.
    await this.deps.onboarding.create({
      subscription: requested.value,
      link: {
        userId: input.user,
        subscriptionId: id,
        isOwner: true,
        isDefault: input.links.length === 0,
        joinedAt: by.at.toISOString(),
      },
    });
  }

  private async approve(id: SubscriptionId, user: UserId, by: Authorship): Promise<void> {
    const subscription = await this.deps.platform.findById(id);
    if (!subscription) throw new Error('The subscription asked for was not found');
    const planned = subscription.changePlan({ quota: StorageQuota.INVITED }, user, by);
    if (!planned.ok) throw new Error(planned.error.message);
    const approved = subscription.approve(SubscriptionStatus.ACTIVE, user, by);
    if (!approved.ok) throw new Error(approved.error.message);
    const saved = await this.deps.platform.save(subscription);
    if (!saved.ok) throw new Error(saved.error.message);
  }

  /** The share the owner asked for, offered by them now that somebody can answer it. */
  private async offer(offer: InvitationOffer, user: UserId, email: Email): Promise<void> {
    const ownerEmail = Email.create(offer.ownerEmail);
    if (!ownerEmail.ok) return;
    const share = Share.offer(
      {
        notebookId: offer.notebookId,
        ownerSubscriptionId: offer.ownerSubscriptionId,
        ownerUserId: offer.ownerUserId,
        ownerEmail: ownerEmail.value,
        granteeUserId: user,
        granteeEmail: email,
        profile: offer.profile,
      },
      Authorship.byHuman(offer.ownerUserId, this.deps.clock?.() ?? Instant.now()),
    );
    // A share of the notebook that already stands refuses this one, and stays.
    if (share.ok) await this.deps.shares.save(share.value);
  }
}
