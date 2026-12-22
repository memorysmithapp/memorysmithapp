/**
 * The enterprise subscription of an organization's installation (#707): one
 * subscription for the organization, each member writing in a storage of
 * their own, the platform administrator never one of them (INV-12).
 */

import { beforeEach, describe, expect, it } from 'vitest';
import {
  Authorship,
  ENTERPRISE_SUBSCRIPTION_ID,
  Instant,
  SubscriptionContext,
  SubscriptionId,
  SubscriptionStatus,
  UserId,
  type Result,
} from '@memorysmithapp/kernel';
import {
  InMemoryAccessDatabase,
  InMemoryEnterprise,
  InMemoryOnboarding,
  InMemoryPlatformAdmin,
  InMemorySubscriptionRepository,
  InMemoryUserLinkRepository,
} from '../src/adapters/outbound/memory/InMemoryAccess.js';
import { RecordingEventPublisher } from './recording-publisher.js';
import {
  DescribeEnterprise,
  JoinEnterprise,
  ListEnterpriseMemberFaces,
  ListEnterpriseMembers,
  ListPlatformEnterpriseMembers,
  MigrateToEnterprise,
  OpenEnterprise,
  RemoveEnterpriseMember,
} from '../src/application/enterprise.js';
import { GetSession, RequestSubscription } from '../src/application/onboarding.js';
import { ReviewSubscription } from '../src/application/platform.js';
import { ResolveRequestContext } from '../src/application/ResolveRequestContext.js';
import { Subscription } from '../src/domain/subscription/Subscription.js';
import { Email, StorageQuota, SubscriptionType } from '../src/domain/values.js';

function unwrap<T>(result: Result<T, { message: string }>): T {
  if (!result.ok) throw new Error(`Expected ok, got: ${result.error.message}`);
  return result.value;
}

function expectErr<T, E>(result: Result<T, E>): E {
  if (result.ok) throw new Error('Expected an error, got ok');
  return result.error;
}

const admin = unwrap(UserId.create('user-platform-admin'));
const ana = unwrap(UserId.create('user-ana'));
const bia = unwrap(UserId.create('user-bia'));
const asAdmin = { userId: admin, isPlatformAdmin: true };
const asAna = { userId: ana, isPlatformAdmin: false };
const enterpriseId = unwrap(SubscriptionId.fromClaim(ENTERPRISE_SUBSCRIPTION_ID));
const ADMIN_EMAIL = 'operator@example.com';

function contextOf(subscriptionId: SubscriptionId, user: UserId): SubscriptionContext {
  return unwrap(
    SubscriptionContext.fromClaims({
      sub: user.value,
      subscription_id: subscriptionId.value,
      subscription_status: 'active',
    }),
  );
}

let db: InMemoryAccessDatabase;
let events: RecordingEventPublisher;
let store: InMemoryEnterprise;
let onboarding: InMemoryOnboarding;
let platform: InMemoryPlatformAdmin;
const administrators = { emails: async () => [ADMIN_EMAIL] };

beforeEach(() => {
  db = new InMemoryAccessDatabase();
  events = new RecordingEventPublisher();
  store = new InMemoryEnterprise(db, events);
  onboarding = new InMemoryOnboarding(db, events);
  platform = new InMemoryPlatformAdmin(db, events);
});

async function join(user: UserId, email: string): Promise<SubscriptionId> {
  return unwrap(
    await new JoinEnterprise(store, onboarding).execute({
      owner: user,
      email,
      quota: StorageQuota.ONE_GIGABYTE,
      at: Authorship.byHuman(user).at,
    }),
  ).storageId;
}

/** An individual subscription of the open past, as v0.30 left them. */
async function individual(user: UserId, email: string, status = 'active'): Promise<Subscription> {
  const by = Authorship.byHuman(user);
  const subscription = unwrap(
    Subscription.request({
      id: SubscriptionId.generate(),
      ownerId: user,
      ownerEmail: email,
      quota: StorageQuota.TWO_GIGABYTES,
      by,
    }),
  );
  unwrap(subscription.setStatus(unwrap(SubscriptionStatus.create(status)), user, by));
  unwrap(
    await onboarding.create({
      subscription,
      link: {
        userId: user,
        subscriptionId: subscription.id,
        isOwner: true,
        isDefault: true,
        joinedAt: by.at.toISOString(),
        welcomedAt: null,
      },
    }),
  );
  return subscription;
}

function membersFor(
  storage: SubscriptionId | null,
  user: UserId,
  ask: { query?: string; cursor?: string; limit?: number } = {},
) {
  const context = storage ? contextOf(storage, user) : null;
  return new ListEnterpriseMembers(
    context ? new InMemorySubscriptionRepository(context, db, events) : null,
    store,
    administrators,
    async (member) => `Name of ${member.email}`,
  ).execute({ context, ...ask });
}

function facesFor(storage: SubscriptionId | null, user: UserId, userIds: string[]) {
  const context = storage ? contextOf(storage, user) : null;
  return new ListEnterpriseMemberFaces(
    context ? new InMemorySubscriptionRepository(context, db, events) : null,
    store,
    administrators,
    async (member) => ({
      avatarSource: 'upload',
      picture: `data:image/png;base64,${member.email}`,
    }),
  ).execute({ context, userIds });
}

describe('the identifier of the enterprise subscription', () => {
  it('is the same in the kernel and in the contracts the clients read', async () => {
    const contracts = await import('@memorysmithapp/contracts');
    expect(ENTERPRISE_SUBSCRIPTION_ID).toBe(contracts.ENTERPRISE_SUBSCRIPTION_ID);
    expect(enterpriseId.value).toHaveLength(26);
  });
});

describe('the type enterprise (RN-SUB-032)', () => {
  it('is asked by nobody, and no plan moves a subscription into or out of it', async () => {
    expect(SubscriptionType.ENTERPRISE.requestable).toBe(false);
    const storage = await platform.findById(await join(ana, 'ana@example.com'));
    if (!storage) throw new Error('The storage was not written');
    const by = Authorship.byHuman(admin);
    expect(
      expectErr(storage.changePlan({ type: SubscriptionType.INDIVIDUAL }, admin, by)).message,
    ).toContain('enterprise');
    const own = await individual(bia, 'bia@example.com');
    expect(expectErr(own.changePlan({ type: SubscriptionType.ENTERPRISE }, admin, by)).code).toBe(
      'VALIDATION',
    );
  });

  it("changes the quota of a member's storage, and nothing else, through the existing plan route", async () => {
    const storageId = await join(ana, 'ana@example.com');
    const review = new ReviewSubscription(platform);
    unwrap(
      await review.changePlan({
        actor: asAdmin,
        subscriptionId: storageId,
        quota: '2GB',
        by: Authorship.byHuman(admin),
      }),
    );
    const storage = await platform.findById(storageId);
    expect(storage?.quota.name).toBe('2GB');
    expect(storage?.type.name).toBe('enterprise');
    expect(storage?.enterpriseId?.value).toBe(ENTERPRISE_SUBSCRIPTION_ID);
  });

  it('suspends and reactivates the enterprise subscription through the existing routes', async () => {
    await join(ana, 'ana@example.com');
    const review = new ReviewSubscription(platform);
    const by = Authorship.byHuman(admin);
    unwrap(await review.suspend({ actor: asAdmin, subscriptionId: enterpriseId, by }));
    expect((await store.find())?.status.name).toBe('suspended');
    unwrap(
      await review.reactivate({
        actor: asAdmin,
        subscriptionId: enterpriseId,
        status: 'active',
        by,
      }),
    );
    expect((await store.find())?.status.name).toBe('active');
    expect(db.enterpriseMembers.size).toBe(1);
  });
});

describe("the status of the enterprise subscription governs every member's storage (RN-SUB-033)", () => {
  it('reaches nothing while the enterprise subscription is suspended, and everything once reactivated', async () => {
    const storageId = await join(ana, 'ana@example.com');
    const context = contextOf(storageId, ana);
    const resolve = () =>
      new ResolveRequestContext(
        new InMemorySubscriptionRepository(context, db, events),
        store,
      ).execute(context);

    expect(unwrap(await resolve()).isOwner).toBe(true);

    const by = Authorship.byHuman(admin);
    unwrap(
      await new ReviewSubscription(platform).suspend({
        actor: asAdmin,
        subscriptionId: enterpriseId,
        by,
      }),
    );
    const refused = expectErr(await resolve());
    expect(refused.code).toBe('FORBIDDEN');
    expect(refused.revealsExistence).toBe(true);
    expect(refused.message).toContain('enterprise subscription is suspended');

    unwrap(
      await new ReviewSubscription(platform).reactivate({
        actor: asAdmin,
        subscriptionId: enterpriseId,
        status: 'active',
        by,
      }),
    );
    expect((await resolve()).ok).toBe(true);
  });

  it("reaches nothing in one member's storage the platform suspended, and leaves the others", async () => {
    const anaStorage = await join(ana, 'ana@example.com');
    const biaStorage = await join(bia, 'bia@example.com');
    unwrap(
      await new ReviewSubscription(platform).suspend({
        actor: asAdmin,
        subscriptionId: anaStorage,
        by: Authorship.byHuman(admin),
      }),
    );
    const resolve = (storage: SubscriptionId, user: UserId) => {
      const context = contextOf(storage, user);
      return new ResolveRequestContext(
        new InMemorySubscriptionRepository(context, db, events),
        store,
      ).execute(context);
    };
    expect((await resolve(anaStorage, ana)).ok).toBe(false);
    expect((await resolve(biaStorage, bia)).ok).toBe(true);
  });
});

describe('the onboarding of an account, on the enterprise edition (#707)', () => {
  const profileOf = (user: UserId, email: string, isPlatformAdmin = false) => ({
    userId: user,
    email: unwrap(Email.create(email)),
    name: 'x',
    isPlatformAdmin,
  });
  const request = () =>
    new RequestSubscription(
      onboarding,
      new InMemoryUserLinkRepository(db),
      null,
      new JoinEnterprise(store, onboarding),
    );

  it("gives the account a member's storage, whatever plan the request names", async () => {
    const made = unwrap(
      await request().execute({
        profile: profileOf(ana, 'ana@example.com'),
        type: 'individual',
        quota: '500MB',
        by: Authorship.byHuman(ana),
      }),
    );
    const storage = await platform.findById(made.subscriptionId);
    expect(storage?.type.name).toBe('enterprise');
    expect(storage?.status.name).toBe('active');
    expect(storage?.quota.name).toBe('500MB');
    expect(db.enterpriseMembers.get(ana.value)?.storageId.value).toBe(made.subscriptionId.value);
  });

  it('gives the platform administrator nothing (INV-12)', async () => {
    const refused = expectErr(
      await request().execute({
        profile: profileOf(admin, ADMIN_EMAIL, true),
        by: Authorship.byHuman(admin),
      }),
    );
    expect(refused.code).toBe('FORBIDDEN');
    expect(db.subscriptions.size).toBe(0);
  });
});

describe('the session of a member (#707)', () => {
  it('says the storage belongs to the enterprise subscription, and its type is enterprise', async () => {
    const storageId = await join(ana, 'ana@example.com');
    const context = contextOf(storageId, ana);
    const session = unwrap(
      await new GetSession(
        new InMemoryUserLinkRepository(db),
        new InMemorySubscriptionRepository(context, db, events),
        async (id) => {
          const found = await platform.findById(id);
          return found
            ? {
                status: found.status.name,
                type: found.type.name,
                quota: found.quota.name,
                inEnterprise: found.inEnterprise,
              }
            : null;
        },
      ).execute({
        profile: {
          userId: ana,
          email: unwrap(Email.create('ana@example.com')),
          name: 'Ana',
          isPlatformAdmin: false,
        },
        context,
      }),
    );
    expect(session.inEnterprise).toBe(true);
    expect(session.role).toBe('OWNER');
    expect(session.links.map((link) => link.type)).toEqual(['enterprise']);
  });
});

describe('the members, to a member (RN-ACC-050)', () => {
  it('lists the members who were not taken away, never a platform administrator, with their faces', async () => {
    const anaStorage = await join(ana, 'ana@example.com');
    await join(bia, 'bia@example.com');
    const carla = unwrap(UserId.create('user-carla'));
    await join(carla, 'carla@example.com');
    // An account of the platform administrator that somehow holds an item.
    await store.join({
      userId: admin,
      email: ADMIN_EMAIL.toUpperCase(),
      storageId: SubscriptionId.generate(),
      joinedAt: new Date().toISOString(),
    });
    unwrap(
      await new RemoveEnterpriseMember(store, true).execute({
        actor: asAdmin,
        user: carla,
        by: Authorship.byHuman(admin),
      }),
    );

    const listed = unwrap(await membersFor(anaStorage, ana));

    expect(listed.members.map((member) => member.email).sort()).toEqual([
      'ana@example.com',
      'bia@example.com',
    ]);
    expect(listed.members[0]).toEqual({
      userId: expect.any(String),
      email: expect.any(String),
      name: expect.stringContaining('Name of'),
    });
    expect(listed.next).toBeNull();
    // The pictures come apart, and only of members others see.
    const faces = unwrap(
      await facesFor(anaStorage, ana, [bia.value, carla.value, admin.value, 'user-nobody']),
    );
    expect(faces).toEqual([
      {
        userId: bia.value,
        avatarSource: 'upload',
        picture: 'data:image/png;base64,bia@example.com',
      },
    ]);
  });

  it('reads a page at a time, in the order of the names, and searches every word on the server (#738)', async () => {
    const anaStorage = await join(ana, 'ana@example.com');
    await store.rename(ana, 'Ana Lima');
    const people = ['José Souza', 'Bruno Alves', 'Carla Dias', 'Joana Prado', 'Íris Souza'];
    for (const [at, name] of people.entries()) {
      const user = unwrap(UserId.create(`user-${at}`));
      await join(user, `p${at}@example.com`);
      await store.rename(user, name);
    }

    const first = unwrap(await membersFor(anaStorage, ana, { limit: 4 }));
    expect(first.members.map((member) => member.name)).toEqual([
      'Ana Lima',
      'Bruno Alves',
      'Carla Dias',
      'Íris Souza',
    ]);
    expect(first.next).not.toBeNull();
    const second = unwrap(await membersFor(anaStorage, ana, { limit: 4, cursor: first.next! }));
    expect(second.members.map((member) => member.name)).toEqual(['Joana Prado', 'José Souza']);
    expect(second.next).toBeNull();

    const found = unwrap(await membersFor(anaStorage, ana, { query: 'souza JOSE' }));
    expect(found.members.map((member) => member.name)).toEqual(['José Souza']);
    const byEmail = unwrap(await membersFor(anaStorage, ana, { query: 'p4@' }));
    expect(byEmail.members.map((member) => member.name)).toEqual(['Íris Souza']);
  });

  it('refuses a search of fewer than two letters, a page past 50 and a cursor it never gave (#738)', async () => {
    const anaStorage = await join(ana, 'ana@example.com');
    expect(expectErr(await membersFor(anaStorage, ana, { query: ' a ' })).code).toBe('VALIDATION');
    expect(expectErr(await membersFor(anaStorage, ana, { limit: 51 })).code).toBe('VALIDATION');
    expect(expectErr(await membersFor(anaStorage, ana, { cursor: 'nonsense' })).code).toBe(
      'VALIDATION',
    );
    const many = Array.from({ length: 21 }, (_, at) => `user-${at}`);
    expect(expectErr(await facesFor(anaStorage, ana, many)).code).toBe('VALIDATION');
  });

  it('answers 404 to a session that is not of a member storage (INV-09)', async () => {
    await join(ana, 'ana@example.com');
    const own = await individual(bia, 'bia@example.com');
    expect(expectErr(await membersFor(own.id, bia)).code).toBe('NOT_FOUND');
    expect(expectErr(await membersFor(null, admin)).code).toBe('NOT_FOUND');
    expect(expectErr(await facesFor(own.id, bia, ['user-ana'])).code).toBe('NOT_FOUND');
  });

  it('says the enterprise subscription grants nothing while it is suspended', async () => {
    const storage = await join(ana, 'ana@example.com');
    unwrap(
      await new ReviewSubscription(platform).suspend({
        actor: asAdmin,
        subscriptionId: enterpriseId,
        by: Authorship.byHuman(admin),
      }),
    );
    const refused = expectErr(await membersFor(storage, ana));
    expect(refused.code).toBe('FORBIDDEN');
    expect(refused.revealsExistence).toBe(true);
  });
});

describe('the platform administrator and the enterprise subscription (#707)', () => {
  it('opens it once, describes it, and lists its members with their storages', async () => {
    expect(
      expectErr(await new DescribeEnterprise(store, true).execute({ actor: asAdmin })).code,
    ).toBe('NOT_FOUND');
    const open = () =>
      new OpenEnterprise(store, true).execute({ actor: asAdmin, by: Authorship.byHuman(admin) });
    const opened = unwrap(await open());
    expect(opened).toEqual({
      subscriptionId: ENTERPRISE_SUBSCRIPTION_ID,
      status: 'active',
      members: 0,
    });
    unwrap(await open());
    expect(events.ofType('SubscriptionApproved')).toHaveLength(1);

    const storageId = await join(ana, 'ana@example.com');
    expect(
      unwrap(await new DescribeEnterprise(store, true).execute({ actor: asAdmin })).members,
    ).toBe(1);
    const listed = unwrap(
      await new ListPlatformEnterpriseMembers(store, platform, async () => 'Ana', true).execute({
        actor: asAdmin,
      }),
    );
    expect(listed).toEqual([
      {
        userId: ana.value,
        email: 'ana@example.com',
        name: 'Ana',
        storageId: storageId.value,
        status: 'active',
        quota: '1GB',
        joinedAt: expect.any(String),
        removedAt: null,
      },
    ]);
  });

  it('takes a member away and keeps their storage (INV-11)', async () => {
    const storageId = await join(ana, 'ana@example.com');
    const remove = (user: UserId) =>
      new RemoveEnterpriseMember(store, true).execute({
        actor: asAdmin,
        user,
        by: Authorship.byHuman(admin, unwrap(Instant.fromISO('2026-12-20T10:00:00.000Z'))),
      });
    unwrap(await remove(ana));
    expect(db.enterpriseMembers.get(ana.value)?.removedAt).toBe('2026-12-20T10:00:00.000Z');
    expect(await platform.findById(storageId)).not.toBeNull();
    expect(expectErr(await remove(bia)).code).toBe('NOT_FOUND');
  });

  it('answers nobody but the platform administrator, and nothing on the open edition', async () => {
    const by = Authorship.byHuman(ana);
    const cases: Array<Promise<Result<unknown, { code: string; revealsExistence: boolean }>>> = [
      new DescribeEnterprise(store, true).execute({ actor: asAna }),
      new OpenEnterprise(store, true).execute({ actor: asAna, by }),
      new ListPlatformEnterpriseMembers(store, platform, async () => null, true).execute({
        actor: asAna,
      }),
      new RemoveEnterpriseMember(store, true).execute({ actor: asAna, user: bia, by }),
      new MigrateToEnterprise(store, platform, administrators, true).execute({
        actor: asAna,
        apply: true,
        by,
      }),
      new OpenEnterprise(store, false).execute({ actor: asAdmin, by }),
      new MigrateToEnterprise(store, platform, administrators, false).execute({
        actor: asAdmin,
        apply: false,
        by,
      }),
    ];
    for (const result of await Promise.all(cases)) {
      // FORBIDDEN that reveals nothing is what the HTTP layer answers as 404 (INV-09).
      expect(expectErr(result).code).toBe('FORBIDDEN');
      expect(expectErr(result).revealsExistence).toBe(false);
    }
    expect(db.subscriptions.size).toBe(0);
  });
});

describe('the migration of the individual subscriptions (RN-SUB-034)', () => {
  const migrate = (apply: boolean) =>
    new MigrateToEnterprise(store, platform, administrators, true).execute({
      actor: asAdmin,
      apply,
      by: Authorship.byHuman(admin),
    });

  it('answers what it would do, and writes nothing, on a dry run', async () => {
    const own = await individual(ana, 'ana@example.com');
    const operators = await individual(admin, ADMIN_EMAIL);
    const before = events.published.length;

    const plan = unwrap(await migrate(false));

    expect(plan.linked).toEqual([{ storageId: own.id.value, ownerEmail: 'ana@example.com' }]);
    expect(plan.platformAdministrators).toEqual([
      { subscriptionId: operators.id.value, ownerEmail: ADMIN_EMAIL },
    ]);
    expect(await store.find()).toBeNull();
    expect(db.enterpriseMembers.size).toBe(0);
    expect((await platform.findById(own.id))?.type.name).toBe('individual');
    expect(events.published.length).toBe(before);
  });

  it('links every individual subscription as its person storage, moving nothing else, and lists the platform administrator', async () => {
    const own = await individual(ana, 'ana@example.com');
    const suspended = await individual(bia, 'bia@example.com', 'suspended');
    const operators = await individual(admin, ADMIN_EMAIL);

    const done = unwrap(await migrate(true));

    expect(done.linked.map((line) => line.storageId).sort()).toEqual(
      [own.id.value, suspended.id.value].sort(),
    );
    expect(done.platformAdministrators).toEqual([
      { subscriptionId: operators.id.value, ownerEmail: ADMIN_EMAIL },
    ]);
    expect((await store.find())?.status.name).toBe('active');
    const linked = await platform.findById(own.id);
    expect(linked?.type.name).toBe('enterprise');
    expect(linked?.enterpriseId?.value).toBe(ENTERPRISE_SUBSCRIPTION_ID);
    expect(linked?.quota.name).toBe('2GB');
    expect(linked?.ownerId.equals(ana)).toBe(true);
    expect((await platform.findById(suspended.id))?.status.name).toBe('suspended');
    expect((await platform.findById(operators.id))?.type.name).toBe('individual');
    expect(db.enterpriseMembers.get(ana.value)?.storageId.value).toBe(own.id.value);
    expect(db.enterpriseMembers.has(admin.value)).toBe(false);
    // Through the domain, with the platform administrator as the author (INV-07).
    const changed = events.ofType('SubscriptionPlanChanged');
    expect(changed).toHaveLength(2);
    expect(changed[0]?.authorship.user.equals(admin)).toBe(true);
    expect(changed[0]?.payload).toMatchObject({
      from: { type: 'individual' },
      to: { type: 'enterprise' },
      enterpriseId: ENTERPRISE_SUBSCRIPTION_ID,
    });
  });

  it('links nothing twice when it runs again', async () => {
    await individual(ana, 'ana@example.com');
    await individual(admin, ADMIN_EMAIL);
    unwrap(await migrate(true));
    const after = events.published.length;

    const again = unwrap(await migrate(true));

    expect(again.linked).toEqual([]);
    expect(again.platformAdministrators).toHaveLength(1);
    expect(events.published.length).toBe(after);
    expect(db.enterpriseMembers.size).toBe(1);
  });

  it('writes the member item an earlier run left out', async () => {
    const own = await individual(ana, 'ana@example.com');
    unwrap(await migrate(true));
    db.enterpriseMembers.clear();

    unwrap(await migrate(true));

    expect(db.enterpriseMembers.get(ana.value)?.storageId.value).toBe(own.id.value);
  });
});
