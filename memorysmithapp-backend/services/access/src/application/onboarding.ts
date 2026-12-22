/**
 * Onboarding and the session.
 *
 * Signup creates only the user account. Asking for a subscription is a
 * separate, explicit act, and it grants no operational access until a platform
 * admin approves it (RN-SUB-006, RN-SUB-007).
 */

import {
  type Authorship,
  DomainError,
  err,
  ok,
  Role,
  SubscriptionId,
  type Result,
  type SubscriptionContext,
  type UserId,
} from '@memorysmithapp/kernel';
import { Subscription } from '../domain/subscription/Subscription.js';
import { StorageQuota, SubscriptionType } from '../domain/values.js';
import { isFreeSubscription } from './free.js';
import type { JoinEnterprise } from './enterprise.js';
import type {
  PlatformNotices,
  SubscriptionOnboarding,
  SubscriptionRepository,
  UserLinkRepository,
  UserProfile,
} from '../domain/ports/index.js';

export class RequestSubscription {
  constructor(
    private readonly onboarding: SubscriptionOnboarding,
    private readonly links: UserLinkRepository,
    /** Who is told of a request, on an installation that declares its administrator (#705). */
    private readonly notices: PlatformNotices | null = null,
    /**
     * On the enterprise edition, where nobody asks for a subscription (#707):
     * the account is given a storage of its own in the enterprise subscription
     * instead. It is how the platform's onboarding of an account lands it as a
     * member under `SIGN_IN=password`.
     */
    private readonly enterprise: JoinEnterprise | null = null,
  ) {}

  async execute(input: {
    profile: UserProfile;
    /** Omitted means the default plan, not an invalid one. */
    type?: string;
    quota?: string;
    by: Authorship;
  }): Promise<Result<{ subscriptionId: SubscriptionId }, DomainError>> {
    const existing = await this.onboarding.ownedBy(input.profile.userId);
    if (existing) {
      return err(
        DomainError.conflict('This user already holds a subscription', {
          subscriptionId: existing.value,
        }),
      );
    }

    const type = input.type ? SubscriptionType.create(input.type) : ok(SubscriptionType.DEFAULT);
    if (!type.ok) return type;
    // On the enterprise edition, whatever plan the request names, the account
    // gets a member's storage (#707): no other subscription is given there.
    if (!type.value.requestable && !(this.enterprise && type.value.name === 'enterprise')) {
      return err(DomainError.validation('Nobody asks for the free subscription (RN-SUB-027)'));
    }
    const quota = input.quota ? StorageQuota.create(input.quota) : ok(StorageQuota.DEFAULT);
    if (!quota.ok) return quota;
    if (quota.value.equals(StorageQuota.INVITED)) {
      return err(DomainError.validation('Only an invitation gives 50 MB (RN-SUB-038)'));
    }

    if (this.enterprise) {
      // The platform administrator is never a member (INV-12).
      if (input.profile.isPlatformAdmin) {
        return err(DomainError.forbidden('The platform administrator holds no storage'));
      }
      const joined = await this.enterprise.execute({
        owner: input.profile.userId,
        email: input.profile.email.value,
        quota: quota.value,
        at: input.by.at,
      });
      return joined.ok ? ok({ subscriptionId: joined.value.storageId }) : joined;
    }

    const subscription = Subscription.request({
      id: SubscriptionId.generate(),
      ownerId: input.profile.userId,
      ownerEmail: input.profile.email.value,
      type: type.value,
      quota: quota.value,
      by: input.by,
    });
    if (!subscription.ok) return subscription;

    // A person of the free subscription goes on reading it while the request
    // waits, and moves to their own once it starts (RN-SUB-030).
    const readingFree = (await this.links.linksOf(input.profile.userId)).some((link) =>
      isFreeSubscription(link.subscriptionId.value),
    );
    const written = await this.onboarding.create({
      subscription: subscription.value,
      link: {
        userId: input.profile.userId,
        subscriptionId: subscription.value.id,
        isOwner: true,
        isDefault: !readingFree,
        joinedAt: input.by.at.toISOString(),
      },
    });
    if (!written.ok) return err(written.error);

    if (this.notices) {
      try {
        await this.notices.subscriptionRequested({ email: input.profile.email.value });
      } catch {
        // The request is written; a message that did not leave never undoes it.
      }
    }
    return ok({ subscriptionId: subscription.value.id });
  }
}

/** What the SPA needs to render its shell, in one call. */
export interface SessionView {
  readonly user: UserProfile;
  readonly links: Array<{
    subscriptionId: string;
    status: string;
    type: string;
    quota: string;
    quotaBytes: number;
    isOwner: boolean;
    isDefault: boolean;
    joinedAt: string;
  }>;
  /** The role in the ACTIVE subscription; NONE when there is none. */
  readonly role: string;
  /**
   * Bytes of live content stored by the ACTIVE subscription (RN-SUB-021), or
   * null when the session carries none. It is here because the screen that
   * shows the quota is the screen that has to show what is left of it, and
   * because the same call already answers everything else the shell needs.
   */
  readonly usedBytes: number | null;
  /**
   * Whether this person has already been shown what the product is (#167).
   * False for somebody who never was, and the interface answers that by
   * opening the welcome surface once, on the sign-in that follows.
   */
  readonly welcomeSeen: boolean;
  /** Where the face beside this person comes from (RN-ACC-022). */
  readonly avatar: string;
  /** The uploaded picture as a data URL, or null when there is none. */
  readonly picture: string | null;
  /**
   * The name recorded on the account, which wins over the one in the token
   * (RN-ACC-021): a token minted before the last edit still carries what it
   * replaced, and a shell that shows it is a shell that refused the edit it
   * just accepted.
   */
  readonly name: string;
  /** The edition of the installation (#705): the interface offers what each allows. */
  readonly edition: 'open' | 'enterprise';
  /**
   * Whether the ceiling of the free subscription refused this person, who
   * holds no link at all (RN-SUB-029): they are told the free places are
   * taken, and may still ask for a subscription.
   */
  readonly freePlacesTaken: boolean;
  /** Whether the storage the session acts for belongs to the enterprise subscription (#707). */
  readonly inEnterprise: boolean;
}

/** What the session says of the edition and of the free subscription. */
export interface SessionEdition {
  readonly edition: 'open' | 'enterprise';
  /** The people the ceiling of the free subscription refused. */
  readonly waiting: () => Promise<readonly string[]>;
}

export class GetSession {
  constructor(
    private readonly links: UserLinkRepository,
    private readonly subscriptions: SubscriptionRepository | null,
    /** Reads the metadata of a link; the only cross-subscription read there is. */
    private readonly describeLink: (id: SubscriptionId) => Promise<{
      status: string;
      type: string;
      quota: string;
      /** Whether it is a member's storage of the enterprise subscription (#707). */
      inEnterprise?: boolean;
    } | null>,
    /**
     * How much the active subscription is storing. It is a function and not a
     * repository because the number lives in the Knowledge table, which Access
     * never reads: the composition root passes the reading in.
     */
    private readonly usedBytes: () => Promise<number> = async () => 0,
    /**
     * The face of this person inside the ACTIVE subscription, and the name
     * recorded on their account. Both are functions rather than repositories:
     * one is scoped to a subscription this use case may not have, and the
     * other lives in the identity provider, which this context reaches through
     * a port of its own. The root joins them.
     */
    private readonly avatarOf: () => Promise<{
      source: string;
      picture: string | null;
    } | null> = async () => null,
    private readonly nameOf: () => Promise<string | null> = async () => null,
    private readonly edition: SessionEdition = {
      edition: 'enterprise',
      waiting: async () => [],
    },
  ) {}

  async execute(input: {
    profile: UserProfile;
    context: SubscriptionContext | null;
  }): Promise<Result<SessionView, DomainError>> {
    const links = await this.links.linksOf(input.profile.userId);
    const described = [];
    let inEnterprise = false;
    for (const link of links) {
      const metadata = await this.describeLink(link.subscriptionId);
      if (!metadata) continue;
      if (input.context?.subscriptionId.equals(link.subscriptionId)) {
        inEnterprise = metadata.inEnterprise === true;
      }
      const quota = StorageQuota.create(metadata.quota);
      described.push({
        subscriptionId: link.subscriptionId.value,
        status: metadata.status,
        type: metadata.type,
        quota: metadata.quota,
        quotaBytes: (quota.ok ? quota.value : StorageQuota.DEFAULT).bytes,
        isOwner: link.isOwner,
        isDefault: link.isDefault,
        joinedAt: link.joinedAt,
      });
    }

    /**
     * The role only exists for the ACTIVE subscription: no session sees two
     * subscriptions at once (RN-SUB-003). Without a context there is no
     * subscription to have a role in, and NONE is the honest answer.
     */
    // Read once, before the answer is assembled: a session with no
    // subscription has no face to read, and gets the default.
    const face = input.context ? await this.avatarOf() : null;

    let role = Role.NONE;
    if (input.context && this.subscriptions) {
      const subscription = await this.subscriptions.find();
      if (subscription) role = subscription.roleOf(input.profile.userId);
    }

    return ok({
      user: input.profile,
      links: described,
      role: role.name,
      usedBytes: input.context ? await this.usedBytes() : null,
      // A person with no link at all has been welcomed by nobody, which is
      // the honest answer and also the one that welcomes them.
      welcomeSeen: links.some((link) => link.welcomedAt !== null),
      avatar: face?.source ?? 'gravatar',
      picture: face?.picture ?? null,
      name: (await this.nameOf()) ?? input.profile.name,
      edition: this.edition.edition,
      freePlacesTaken:
        this.edition.edition === 'open' &&
        links.length === 0 &&
        (await this.edition.waiting()).includes(input.profile.userId.value),
      inEnterprise,
    });
  }
}

/**
 * Switching the active subscription is an explicit user action and takes a
 * new token afterwards; no business operation ever receives the subscription
 * as an argument (RN-SUB-013).
 */
export class SwitchActiveSubscription {
  constructor(private readonly links: UserLinkRepository) {}

  async execute(input: {
    user: UserId;
    subscriptionId: SubscriptionId;
  }): Promise<Result<void, DomainError>> {
    const links = await this.links.linksOf(input.user);
    const target = links.find((link) => link.subscriptionId.equals(input.subscriptionId));
    if (!target) {
      // Not a link of this user: indistinguishable from a subscription that
      // does not exist (RN-SUB-004).
      return err(DomainError.notFound('Subscription not found'));
    }
    await this.links.setDefault(input.user, input.subscriptionId);
    return ok();
  }
}
