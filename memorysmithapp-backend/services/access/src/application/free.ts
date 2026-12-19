/**
 * The free subscription of the open edition (#705).
 *
 * One subscription common to every person who holds none of their own, at a
 * fixed identifier and held by the platform (RN-SUB-027). A person reaches it
 * through a link like any other, as a VIEWER, and it writes nothing of theirs.
 * Two settings bound what it costs, each of which may be left unset: how many
 * requests a person of it makes in a day (RN-SUB-028) and how many people hold
 * a seat at once (RN-SUB-029). A seat comes back when its person's own
 * subscription starts, or when the maintenance job finds them idle.
 *
 * The platform administrator configures it from `tools`, through the platform
 * routes; it never reads its content (INV-12).
 */

import {
  type Authorship,
  DomainError,
  err,
  FREE_SUBSCRIPTION_ID,
  ok,
  type Result,
  SubscriptionId,
  type UserId,
} from '@memorysmithapp/kernel';
import { Subscription } from '../domain/subscription/Subscription.js';
import type {
  FreePerson,
  FreeSubscriptionStore,
  PlatformNotices,
  UserLinkRepository,
} from '../domain/ports/index.js';

/** The code of a request refused by the daily limit, as `@memorysmithapp/contracts` names it. */
const FREE_DAILY_LIMIT = 'FREE_DAILY_LIMIT';

/** Whether a subscription is the free one, by its identifier alone. */
export function isFreeSubscription(subscriptionId: string): boolean {
  return subscriptionId === FREE_SUBSCRIPTION_ID;
}

/** The day a request is counted on, in UTC, the day the limit turns on. */
export function utcDay(at: Date = new Date()): string {
  return at.toISOString().slice(0, 10);
}

/**
 * What a write in the free subscription answers, in the interface and through
 * the connector alike (RN-SUB-027).
 */
export function freeWriteRefusal(): DomainError {
  return DomainError.forbiddenVisible(
    'The free subscription keeps nothing of yours: it is for reading what is in it. ' +
      'Ask for a subscription of your own in MemorySmith to write. Nothing was done.',
    { reason: 'free' },
  );
}

interface PlatformActor {
  readonly userId: UserId;
  readonly isPlatformAdmin: boolean;
}

/** Only the platform administrator configures the free subscription; anybody else is told nothing. */
function refuseOthers(actor: PlatformActor): DomainError | null {
  return actor.isPlatformAdmin ? null : DomainError.forbidden('Not found');
}

function limitOf(raw: unknown, label: string): Result<number | null | undefined, DomainError> {
  if (raw === undefined) return ok(undefined);
  if (raw === null) return ok(null);
  if (typeof raw !== 'number' || !Number.isInteger(raw) || raw < 1 || raw > 1_000_000) {
    return err(DomainError.validation(`${label} is a whole number from 1 to 1000000, or null`));
  }
  return ok(raw);
}

export interface FreeView {
  readonly exists: boolean;
  readonly dailyLimit: number | null;
  readonly seatCeiling: number | null;
  readonly seatsTaken: number;
  readonly waiting: number;
}

/** The settings and the seats of the free subscription, to the platform administrator. */
export class DescribeFree {
  constructor(private readonly store: FreeSubscriptionStore) {}

  async execute(input: { actor: PlatformActor }): Promise<Result<FreeView, DomainError>> {
    const refused = refuseOthers(input.actor);
    if (refused) return err(refused);
    const settings = await this.store.settings();
    return ok({
      exists: settings !== null,
      dailyLimit: settings?.dailyLimit ?? null,
      seatCeiling: settings?.seatCeiling ?? null,
      seatsTaken: settings?.seatsTaken ?? 0,
      waiting: settings?.waiting.length ?? 0,
    });
  }
}

/**
 * Sets the limits of the free subscription, opening it first when the
 * installation has none yet. Only an open installation has one (#705).
 */
export class ConfigureFree {
  constructor(
    private readonly store: FreeSubscriptionStore,
    /** Whether this installation is of the open edition. */
    private readonly openEdition: boolean,
  ) {}

  async execute(input: {
    actor: PlatformActor;
    dailyLimit?: unknown;
    seatCeiling?: unknown;
    by: Authorship;
  }): Promise<Result<void, DomainError>> {
    const refused = refuseOthers(input.actor);
    if (refused) return err(refused);
    if (!this.openEdition) {
      return err(
        DomainError.conflict(
          'Only an installation of the open edition has a free subscription: this one is enterprise',
        ),
      );
    }
    const dailyLimit = limitOf(input.dailyLimit, 'The daily limit');
    if (!dailyLimit.ok) return dailyLimit;
    const seatCeiling = limitOf(input.seatCeiling, 'The ceiling of seats');
    if (!seatCeiling.ok) return seatCeiling;

    if ((await this.store.settings()) === null) {
      await this.store.open(Subscription.openFree(input.by));
    }
    await this.store.setLimits({
      ...(dailyLimit.value !== undefined ? { dailyLimit: dailyLimit.value } : {}),
      ...(seatCeiling.value !== undefined ? { seatCeiling: seatCeiling.value } : {}),
    });
    return ok();
  }
}

/** The people holding a seat, for the maintenance job to find who is idle. */
export class ListFreePeople {
  constructor(private readonly store: FreeSubscriptionStore) {}

  async execute(input: { actor: PlatformActor }): Promise<Result<FreePerson[], DomainError>> {
    const refused = refuseOthers(input.actor);
    if (refused) return err(refused);
    return ok(await this.store.people());
  }
}

/** Gives a person's seat back, deleting their link: the maintenance job's release (RN-SUB-029). */
export class ReleaseFreeSeat {
  constructor(private readonly store: FreeSubscriptionStore) {}

  async execute(input: { actor: PlatformActor; user: UserId }): Promise<Result<void, DomainError>> {
    const refused = refuseOthers(input.actor);
    if (refused) return err(refused);
    if (!(await this.store.leave(input.user))) {
      return err(DomainError.notFound('That person holds no seat of the free subscription'));
    }
    return ok();
  }
}

/** A link of a person, as the sign-in sees it. */
export interface SignInLink {
  readonly subscriptionId: string;
  readonly isOwner: boolean;
  readonly isDefault: boolean;
  /** The status of the subscription it reaches. */
  readonly status: string;
}

const OPERATIONAL = new Set(['trial', 'active']);

/**
 * What a sign-in of the open edition settles before the token names a
 * subscription (RN-SUB-027, RN-SUB-029):
 *
 * - a person with no subscription that gives access (no link at all, or only
 *   a request still waiting, a rejected or a cancelled one) takes a seat of
 *   the free subscription, under its ceiling, and signs in to it; past the
 *   ceiling they stay as they are, and the platform administrator is told,
 *   once a day at most;
 * - a person whose own subscription has started leaves the free one, giving
 *   their seat back, and their own becomes the one they sign in to.
 *
 * It answers the links as they are after it. It runs inside the sign-in, and
 * whoever calls it keeps the links as they were when it throws.
 */
export class SettleFreeSeat {
  constructor(
    private readonly store: FreeSubscriptionStore,
    private readonly links: UserLinkRepository,
    private readonly notices: PlatformNotices | null,
    private readonly today: () => string = () => utcDay(),
  ) {}

  async execute(input: { user: UserId; links: readonly SignInLink[] }): Promise<SignInLink[]> {
    const links = [...input.links];
    const free = links.find((link) => isFreeSubscription(link.subscriptionId));
    const own = links.find((link) => link.isOwner && OPERATIONAL.has(link.status));

    if (free && own) {
      await this.store.leave(input.user);
      const ownId = SubscriptionId.fromClaim(own.subscriptionId);
      if (ownId.ok) await this.links.setDefault(input.user, ownId.value);
      return links
        .filter((link) => link !== free)
        .map((link) => ({ ...link, isDefault: link === own }));
    }
    if (free || links.some((link) => OPERATIONAL.has(link.status))) return links;
    return this.join(input.user, links);
  }

  private async join(user: UserId, links: SignInLink[]): Promise<SignInLink[]> {
    if ((await this.store.settings()) === null) return links;
    if ((await this.store.claimSeat(user, new Date().toISOString())) === 'full') {
      await this.tellTheCeiling();
      return links;
    }
    const freeId = SubscriptionId.fromClaim(FREE_SUBSCRIPTION_ID);
    if (links.length > 0 && freeId.ok) await this.links.setDefault(user, freeId.value);
    return [
      ...links.map((link) => ({ ...link, isDefault: false })),
      { subscriptionId: FREE_SUBSCRIPTION_ID, isOwner: false, isDefault: true, status: 'active' },
    ];
  }

  private async tellTheCeiling(): Promise<void> {
    if (!this.notices) return;
    try {
      if (!(await this.store.claimNotice(this.today()))) return;
      const settings = await this.store.settings();
      await this.notices.freePlacesTaken({ waiting: settings?.waiting.length ?? 1 });
    } catch {
      // A notice is never a reason to fail a sign-in.
    }
  }
}

/** Why a request of the free subscription may not run today, or null when it may. */
export interface DailyLimitRefusal {
  readonly code: typeof FREE_DAILY_LIMIT;
  readonly message: string;
  /** When the next day starts, in UTC, and the limit with it. */
  readonly retryAt: string;
}

/**
 * Counts a request of a person of the free subscription, refusing it past the
 * daily limit (RN-SUB-028). A request of any other subscription is never
 * counted, and a free subscription with no limit only records the activity.
 */
export class CountFreeRequest {
  constructor(
    private readonly store: FreeSubscriptionStore,
    private readonly clock: () => Date = () => new Date(),
  ) {}

  async execute(input: {
    user: UserId;
    subscriptionId: string;
  }): Promise<DailyLimitRefusal | null> {
    if (!isFreeSubscription(input.subscriptionId)) return null;
    const settings = await this.store.settings();
    if (!settings) return null;
    const now = this.clock();
    const day = utcDay(now);
    const count = await this.store.countRequest(input.user, day, settings.dailyLimit);
    if (count === null) {
      const next = new Date(`${day}T00:00:00.000Z`);
      next.setUTCDate(next.getUTCDate() + 1);
      return {
        code: FREE_DAILY_LIMIT,
        message:
          `The free subscription allows ${String(settings.dailyLimit)} requests a day, and today's ` +
          `are used: it opens again at ${next.toISOString()}. A subscription of your own has no such ` +
          'limit: ask for one in MemorySmith.',
        retryAt: next.toISOString(),
      };
    }
    if (count === 1) await this.store.touch(input.user, day);
    return null;
  }
}
