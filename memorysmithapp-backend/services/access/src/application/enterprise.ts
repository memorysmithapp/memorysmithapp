/**
 * The enterprise subscription of an organization's installation (#707,
 * ADR-039).
 *
 * One subscription for the organization, at a fixed identifier and held by
 * the platform, and every person who signs in is a member of it, writing in a
 * storage of their own: a subscription linked to it, whose identifier is the
 * one the member's token carries and leads every key of what they write
 * (INV-01, INV-02). Nothing of one member's storage is reached by another
 * member but through a share.
 *
 * The status of the enterprise subscription governs every member's storage
 * (RN-SUB-033). The platform administrator opens it, suspends and reactivates
 * it, changes the quota of a member's storage, takes a member away, and
 * migrates the individual subscriptions an installation already holds, all
 * from `tools`; it never reads a storage's content (INV-12).
 */

import {
  Authorship,
  DomainError,
  ENTERPRISE_SUBSCRIPTION_ID,
  err,
  type Instant,
  ok,
  PLATFORM_USER_ID,
  type Result,
  SUBSCRIPTION_STATUSES,
  type SubscriptionContext,
  SubscriptionId,
  SubscriptionStatus,
  UserId,
} from '@memorysmithapp/kernel';
import { Subscription } from '../domain/subscription/Subscription.js';
import { type StorageQuota, SubscriptionType } from '../domain/values.js';
import type {
  EnterpriseMember,
  EnterpriseStore,
  PlatformAdministrators,
  PlatformSubscriptionAdmin,
  SubscriptionOnboarding,
  SubscriptionRepository,
} from '../domain/ports/index.js';

/** Whether a subscription is the enterprise one, by its identifier alone. */
export function isEnterpriseSubscription(subscriptionId: string): boolean {
  return subscriptionId === ENTERPRISE_SUBSCRIPTION_ID;
}

function need<T>(result: Result<T, DomainError>): T {
  if (!result.ok) throw new Error(result.error.message);
  return result.value;
}

const ENTERPRISE_ID = need(SubscriptionId.fromClaim(ENTERPRISE_SUBSCRIPTION_ID));

/** The platform, which opens the enterprise subscription when nobody else did (INV-07). */
function byThePlatform(at: Instant): Authorship {
  return Authorship.byHuman(need(UserId.create(PLATFORM_USER_ID)), at);
}

interface PlatformActor {
  readonly userId: UserId;
  readonly isPlatformAdmin: boolean;
}

/**
 * What the platform routes of the enterprise subscription answer to anybody
 * but the platform administrator, and on an installation of the open edition,
 * which has none: nothing exists (INV-09).
 */
function refused(actor: PlatformActor, enterpriseEdition: boolean): DomainError | null {
  return actor.isPlatformAdmin && enterpriseEdition ? null : DomainError.forbidden('Not found');
}

/**
 * A storage of a member, made and linked in one write with the member's item
 * under the enterprise subscription, which is opened first when the
 * installation has none yet. It is what a first sign-in through the
 * organization's provider gives (RN-SUB-026), and what the platform's
 * onboarding of an account gives under `SIGN_IN=password`.
 */
export class JoinEnterprise {
  constructor(
    private readonly store: EnterpriseStore,
    private readonly onboarding: SubscriptionOnboarding,
  ) {}

  async execute(input: {
    owner: UserId;
    email: string;
    quota: StorageQuota;
    at: Instant;
  }): Promise<Result<{ storageId: SubscriptionId; created: boolean }, DomainError>> {
    const owned = await this.onboarding.ownedBy(input.owner);
    if (owned) return ok({ storageId: owned, created: false });

    if ((await this.store.find()) === null) {
      await this.store.open(Subscription.openEnterprise(byThePlatform(input.at)));
    }

    // Requested and approved in one write, the person recorded as who asked
    // and who approved: the approval is the installation's declaration.
    const by = Authorship.byHuman(input.owner, input.at);
    const requested = Subscription.request({
      id: SubscriptionId.generate(),
      ownerId: input.owner,
      ownerEmail: input.email,
      quota: input.quota,
      enterpriseId: ENTERPRISE_ID,
      by,
    });
    if (!requested.ok) return requested;
    const approved = requested.value.approve(SubscriptionStatus.ACTIVE, input.owner, by);
    if (!approved.ok) return approved;
    const written = await this.onboarding.create({
      subscription: requested.value,
      link: {
        userId: input.owner,
        subscriptionId: requested.value.id,
        isOwner: true,
        isDefault: true,
        joinedAt: input.at.toISOString(),
      },
      member: {
        userId: input.owner,
        email: input.email,
        storageId: requested.value.id,
        joinedAt: input.at.toISOString(),
      },
    });
    if (!written.ok) {
      return err(DomainError.conflict('The storage of this account was being written already'));
    }
    return ok({ storageId: requested.value.id, created: true });
  }
}

export interface EnterpriseView {
  readonly subscriptionId: string;
  readonly status: string;
  /** The members who were not taken away. */
  readonly members: number;
}

async function viewOf(store: EnterpriseStore): Promise<EnterpriseView | null> {
  const enterprise = await store.find();
  if (!enterprise) return null;
  const members = await store.members();
  return {
    subscriptionId: enterprise.id.value,
    status: enterprise.status.name,
    members: members.filter((member) => member.removedAt === null).length,
  };
}

/** The enterprise subscription, to the platform administrator; not found until opened. */
export class DescribeEnterprise {
  constructor(
    private readonly store: EnterpriseStore,
    private readonly enterpriseEdition: boolean,
  ) {}

  async execute(input: { actor: PlatformActor }): Promise<Result<EnterpriseView, DomainError>> {
    const refusal = refused(input.actor, this.enterpriseEdition);
    if (refusal) return err(refusal);
    const view = await viewOf(this.store);
    return view ? ok(view) : err(DomainError.notFound('The enterprise subscription is not open'));
  }
}

/** Opens the enterprise subscription when the installation has none; opening it again changes nothing. */
export class OpenEnterprise {
  constructor(
    private readonly store: EnterpriseStore,
    private readonly enterpriseEdition: boolean,
  ) {}

  async execute(input: {
    actor: PlatformActor;
    by: Authorship;
  }): Promise<Result<EnterpriseView, DomainError>> {
    const refusal = refused(input.actor, this.enterpriseEdition);
    if (refusal) return err(refusal);
    if ((await this.store.find()) === null) {
      await this.store.open(Subscription.openEnterprise(input.by));
    }
    const view = await viewOf(this.store);
    return view ? ok(view) : err(DomainError.conflict('The enterprise subscription did not open'));
  }
}

/** A member and their storage, to the platform administrator. */
export interface PlatformEnterpriseMember {
  readonly userId: string;
  readonly email: string;
  readonly name: string | null;
  readonly storageId: string;
  readonly status: string;
  readonly quota: string;
  readonly joinedAt: string;
  readonly removedAt: string | null;
}

/** Every member ever recorded, with the status and quota of their storage. */
export class ListPlatformEnterpriseMembers {
  constructor(
    private readonly store: EnterpriseStore,
    private readonly platform: PlatformSubscriptionAdmin,
    private readonly nameOf: (email: string) => Promise<string | null>,
    private readonly enterpriseEdition: boolean,
  ) {}

  async execute(input: {
    actor: PlatformActor;
  }): Promise<Result<PlatformEnterpriseMember[], DomainError>> {
    const refusal = refused(input.actor, this.enterpriseEdition);
    if (refusal) return err(refusal);
    const listed: PlatformEnterpriseMember[] = [];
    for (const member of await this.store.members()) {
      const storage = await this.platform.findById(member.storageId);
      if (!storage) continue;
      listed.push({
        userId: member.userId.value,
        email: member.email,
        name: await this.nameOf(member.email).catch(() => null),
        storageId: member.storageId.value,
        status: storage.status.name,
        quota: storage.quota.name,
        joinedAt: member.joinedAt,
        removedAt: member.removedAt,
      });
    }
    return ok(listed);
  }
}

/**
 * Takes a member away (#707): their item says so, they leave the list every
 * member sees, and their storage stays, deleted by nobody (INV-11). On an
 * installation of passwords, `tools` deletes the account itself, which is
 * what ends the access; with the provider, leaving is the provider's act.
 */
export class RemoveEnterpriseMember {
  constructor(
    private readonly store: EnterpriseStore,
    private readonly enterpriseEdition: boolean,
  ) {}

  async execute(input: {
    actor: PlatformActor;
    user: UserId;
    by: Authorship;
  }): Promise<Result<void, DomainError>> {
    const refusal = refused(input.actor, this.enterpriseEdition);
    if (refusal) return err(refusal);
    if (!(await this.store.remove(input.user, input.by))) {
      return err(DomainError.notFound('That person is no member of the enterprise subscription'));
    }
    return ok();
  }
}

/** A member as every other member sees them (RN-ACC-046, RN-ACC-050). */
export interface EnterpriseMemberView {
  readonly userId: string;
  readonly email: string;
  readonly name: string | null;
  readonly picture: string | null;
  readonly avatarSource: string;
}

/** The face of a member, as the session of that member shows it. */
export interface MemberFace {
  readonly name: string | null;
  readonly avatarSource: string;
  readonly picture: string | null;
}

/**
 * The members of the enterprise subscription, to a member (#707, RN-ACC-050):
 * the people who were not taken away, never a platform administrator, each
 * with name, e-mail and picture, and nothing of their notebooks, activity or
 * usage. A session that is not of a member's storage is told nothing exists
 * (INV-09).
 */
export class ListEnterpriseMembers {
  constructor(
    private readonly subscriptions: SubscriptionRepository | null,
    private readonly store: EnterpriseStore,
    private readonly administrators: PlatformAdministrators,
    private readonly faceOf: (member: EnterpriseMember) => Promise<MemberFace>,
  ) {}

  async execute(input: {
    context: SubscriptionContext | null;
  }): Promise<Result<EnterpriseMemberView[], DomainError>> {
    if (!input.context || !this.subscriptions) return err(DomainError.notFound('Not found'));
    const storage = await this.subscriptions.find();
    if (!storage?.enterpriseId?.equals(ENTERPRISE_ID)) {
      return err(DomainError.notFound('Not found'));
    }
    const enterprise = await this.store.find();
    const granting = enterprise ? enterprise.grantsOperationalAccess : true;
    if (!storage.grantsOperationalAccess || !granting) {
      const status = granting ? storage.status.name : (enterprise?.status.name ?? '');
      return err(
        DomainError.forbiddenVisible(
          `This subscription is ${status} and grants no operational access`,
          { status },
        ),
      );
    }
    const administrators = new Set(
      (await this.administrators.emails()).map((email) => email.toLowerCase()),
    );
    const members = (await this.store.members()).filter(
      (member) => member.removedAt === null && !administrators.has(member.email.toLowerCase()),
    );
    const listed: EnterpriseMemberView[] = [];
    for (const member of members) {
      const face = await this.faceOf(member).catch(() => null);
      listed.push({
        userId: member.userId.value,
        email: member.email,
        name: face?.name ?? null,
        picture: face?.picture ?? null,
        avatarSource: face?.avatarSource ?? 'gravatar',
      });
    }
    return ok(listed);
  }
}

export interface EnterpriseMigration {
  readonly linked: Array<{ storageId: string; ownerEmail: string }>;
  readonly platformAdministrators: Array<{ subscriptionId: string; ownerEmail: string }>;
}

/**
 * Brings an installation's individual subscriptions into the enterprise
 * subscription (#707, RN-SUB-034): each becomes its person's storage, its
 * type `enterprise` and its link recorded, with nothing copied, moved or
 * rekeyed, so notebooks, quota, connected assistants and shares stay as they
 * were. A subscription a platform administrator owns is never linked (INV-12),
 * and is listed for the administrator to cancel (INV-11). `apply: false`
 * answers what it would do and writes nothing; running it again links nothing
 * twice.
 */
export class MigrateToEnterprise {
  constructor(
    private readonly store: EnterpriseStore,
    private readonly platform: PlatformSubscriptionAdmin,
    private readonly administrators: PlatformAdministrators,
    private readonly enterpriseEdition: boolean,
  ) {}

  async execute(input: {
    actor: PlatformActor;
    apply: boolean;
    by: Authorship;
  }): Promise<Result<EnterpriseMigration, DomainError>> {
    const refusal = refused(input.actor, this.enterpriseEdition);
    if (refusal) return err(refusal);

    const administrators = new Set(
      (await this.administrators.emails()).map((email) => email.toLowerCase()),
    );
    const candidates: Subscription[] = [];
    for (const name of SUBSCRIPTION_STATUSES) {
      const status = need(SubscriptionStatus.create(name));
      for (const view of await this.platform.listByStatus(status)) {
        if (view.type !== 'individual' && view.type !== SubscriptionType.ENTERPRISE.name) continue;
        if (isEnterpriseSubscription(view.subscriptionId)) continue;
        const id = SubscriptionId.fromClaim(view.subscriptionId);
        if (!id.ok) continue;
        const subscription = await this.platform.findById(id.value);
        if (subscription) candidates.push(subscription);
      }
    }

    const linked: EnterpriseMigration['linked'] = [];
    const platformAdministrators: EnterpriseMigration['platformAdministrators'] = [];
    if (input.apply && (await this.store.find()) === null) {
      await this.store.open(Subscription.openEnterprise(input.by));
    }

    for (const subscription of candidates) {
      const ownerEmail = subscription.ownerEmail;
      if (administrators.has(ownerEmail.toLowerCase())) {
        if (!subscription.inEnterprise) {
          platformAdministrators.push({ subscriptionId: subscription.id.value, ownerEmail });
        }
        continue;
      }
      const member = {
        userId: subscription.ownerId,
        email: ownerEmail,
        storageId: subscription.id,
        joinedAt: subscription.requestedAt.toISOString(),
      };
      if (subscription.inEnterprise) {
        // Linked by an earlier run, which may have stopped before the member's
        // item: it is written now, and the storage is not listed again.
        if (input.apply && subscription.enterpriseId?.equals(ENTERPRISE_ID)) {
          await this.store.join(member);
        }
        continue;
      }
      linked.push({ storageId: subscription.id.value, ownerEmail });
      if (!input.apply) continue;
      const joined = subscription.joinEnterprise(ENTERPRISE_ID, input.actor.userId, input.by);
      if (!joined.ok) return joined;
      const saved = await this.platform.save(subscription);
      if (!saved.ok) return err(saved.error);
      await this.store.join(member);
    }
    return ok({ linked, platformAdministrators });
  }
}
