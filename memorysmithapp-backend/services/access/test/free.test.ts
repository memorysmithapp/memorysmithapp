import { beforeEach, describe, expect, it } from 'vitest';
import {
  Authorship,
  Role,
  SubscriptionContext,
  SubscriptionId,
  SubscriptionStatus,
  UserId,
  type Result,
} from '@memorysmithapp/kernel';
import {
  FREE_DAILY_LIMIT,
  FREE_SUBSCRIPTION_ID,
  PLATFORM_USER_ID,
} from '@memorysmithapp/contracts';
import {
  InMemoryAccessDatabase,
  InMemoryFreeSubscription,
  InMemoryInvitations,
  InMemoryOnboarding,
  InMemorySubscriptionRepository,
  InMemoryUserLinkRepository,
  RecordingPlatformNotices,
} from '../src/adapters/outbound/memory/InMemoryAccess.js';
import { RecordingEventPublisher } from './recording-publisher.js';
import {
  ConfigureFree,
  CountFreeRequest,
  DescribeFree,
  ReleaseFreeSeat,
  SettleFreeSeat,
  freeWriteRefusal,
  type SignInLink,
} from '../src/application/free.js';
import { InviteToSubscription, ListInvitations } from '../src/application/invitations.js';
import { GetSession, RequestSubscription } from '../src/application/onboarding.js';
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
const freeId = unwrap(SubscriptionId.fromClaim(FREE_SUBSCRIPTION_ID));

function profileOf(user: UserId, email: string) {
  return { userId: user, email: unwrap(Email.create(email)), name: 'x', isPlatformAdmin: false };
}

function contextOf(subscriptionId: SubscriptionId, user: UserId) {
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
let store: InMemoryFreeSubscription;
let links: InMemoryUserLinkRepository;
let notices: RecordingPlatformNotices;

async function openFree(limits: { dailyLimit?: number | null; seatCeiling?: number | null } = {}) {
  unwrap(
    await new ConfigureFree(store, true).execute({
      actor: asAdmin,
      ...limits,
      by: Authorship.byHuman(admin),
    }),
  );
}

async function linksOf(user: UserId): Promise<SignInLink[]> {
  return (await links.linksOf(user)).map((link) => ({
    subscriptionId: link.subscriptionId.value,
    isOwner: link.isOwner,
    isDefault: link.isDefault,
    status:
      db.subscriptions.get(`S#${link.subscriptionId.value}`)?.subscription.status.name ??
      'pending_approval',
  }));
}

function settle(_user: UserId, today = '2026-12-19') {
  const settling = new SettleFreeSeat(store, links, notices, () => today);
  return (input: { user: UserId; links: SignInLink[] }) => settling.execute(input);
}

beforeEach(() => {
  db = new InMemoryAccessDatabase();
  events = new RecordingEventPublisher();
  store = new InMemoryFreeSubscription(db, events);
  links = new InMemoryUserLinkRepository(db);
  notices = new RecordingPlatformNotices();
});

describe('the free subscription of the open edition (#705, RN-SUB-027)', () => {
  it('is one, held by the platform, of type free, and active from the start', async () => {
    await openFree();
    const free = db.subscriptions.get(`S#${FREE_SUBSCRIPTION_ID}`)?.subscription;
    expect(free?.type.name).toBe('free');
    expect(free?.ownerId.value).toBe(PLATFORM_USER_ID);
    expect(free?.status.name).toBe('active');
    // Opening it again changes nothing.
    await openFree({ dailyLimit: 1000 });
    expect(unwrap(await new DescribeFree(store).execute({ actor: asAdmin }))).toMatchObject({
      exists: true,
      dailyLimit: 1000,
      seatCeiling: null,
    });
  });

  it('is configured by the platform administrator alone, and only on the open edition', async () => {
    const stranger = await new ConfigureFree(store, true).execute({
      actor: { userId: ana, isPlatformAdmin: false },
      by: Authorship.byHuman(ana),
    });
    expect(expectErr(stranger).code).toBe('FORBIDDEN');
    const enterprise = await new ConfigureFree(store, false).execute({
      actor: asAdmin,
      by: Authorship.byHuman(admin),
    });
    expect(expectErr(enterprise).code).toBe('CONFLICT');
    const wrong = await new ConfigureFree(store, true).execute({
      actor: asAdmin,
      dailyLimit: 0,
      by: Authorship.byHuman(admin),
    });
    expect(expectErr(wrong).code).toBe('VALIDATION');
  });

  it('is never asked for, nor reached by a plan', async () => {
    const asked = await new RequestSubscription(new InMemoryOnboarding(db, events), links).execute({
      profile: profileOf(ana, 'ana@example.com'),
      type: 'free',
      by: Authorship.byHuman(ana),
    });
    expect(expectErr(asked).code).toBe('VALIDATION');

    const own = unwrap(
      Subscription.request({
        id: SubscriptionId.generate(),
        ownerId: ana,
        ownerEmail: 'ana@example.com',
        by: Authorship.byHuman(ana),
      }),
    );
    const moved = own.changePlan({ type: SubscriptionType.FREE }, admin, Authorship.byHuman(admin));
    expect(expectErr(moved).code).toBe('VALIDATION');
    expect(
      own.changePlan({ quota: StorageQuota.TWO_GIGABYTES }, admin, Authorship.byHuman(admin)).ok,
    ).toBe(true);
  });

  it('gives every person who reaches it the role of VIEWER, and the platform OWNER', async () => {
    await openFree();
    const asAna = contextOf(freeId, ana);
    const resolved = unwrap(
      await new ResolveRequestContext(
        new InMemorySubscriptionRepository(asAna, db, events),
      ).execute(asAna),
    );
    expect(resolved.role).toBe(Role.VIEWER);
    expect(resolved.isOwner).toBe(false);

    const platform = unwrap(UserId.create(PLATFORM_USER_ID));
    const asPlatform = contextOf(freeId, platform);
    const holder = unwrap(
      await new ResolveRequestContext(
        new InMemorySubscriptionRepository(asPlatform, db, events),
      ).execute(asPlatform),
    );
    expect(holder.role).toBe(Role.OWNER);
  });

  it('refuses a write in words that say how to ask for a subscription', () => {
    const refused = freeWriteRefusal();
    expect(refused.code).toBe('FORBIDDEN');
    expect(refused.revealsExistence).toBe(true);
    expect(refused.details).toEqual({ reason: 'free' });
  });
});

describe('the seats of the free subscription (RN-SUB-029)', () => {
  it('links a person with no subscription to it on their sign-in, as its default', async () => {
    await openFree();
    const after = await settle(ana)({ user: ana, links: [] });
    expect(after).toEqual([
      { subscriptionId: FREE_SUBSCRIPTION_ID, isOwner: false, isDefault: true, status: 'active' },
    ]);
    expect((await links.linksOf(ana)).map((link) => link.subscriptionId.value)).toEqual([
      FREE_SUBSCRIPTION_ID,
    ]);
    expect(unwrap(await new DescribeFree(store).execute({ actor: asAdmin })).seatsTaken).toBe(1);
  });

  it('links nobody on an installation with no free subscription', async () => {
    expect(await settle(ana)({ user: ana, links: [] })).toEqual([]);
  });

  it('refuses the person past the ceiling, and tells the administrator once a day', async () => {
    await openFree({ seatCeiling: 1 });
    await settle(ana)({ user: ana, links: [] });
    expect(await settle(bia)({ user: bia, links: [] })).toEqual([]);
    expect(await settle(bia)({ user: bia, links: [] })).toEqual([]);
    expect(notices.sent).toEqual([{ kind: 'full', detail: 1 }]);
    const view = unwrap(await new DescribeFree(store).execute({ actor: asAdmin }));
    expect(view).toMatchObject({ seatsTaken: 1, waiting: 1 });

    // The next day, one more notice at most.
    await new SettleFreeSeat(store, links, notices, () => '2026-12-20').execute({
      user: bia,
      links: [],
    });
    expect(notices.sent).toHaveLength(2);
  });

  it('keeps a person reading it while their request waits, and moves them to their own once it starts', async () => {
    await openFree();
    await settle(ana)({ user: ana, links: [] });
    const onboarding = new InMemoryOnboarding(db, events);
    const { subscriptionId } = unwrap(
      await new RequestSubscription(onboarding, links, notices).execute({
        profile: profileOf(ana, 'ana@example.com'),
        by: Authorship.byHuman(ana),
      }),
    );
    expect(notices.sent).toContainEqual({ kind: 'requested', detail: 'ana@example.com' });
    // Waiting: the free one stays the default.
    const waiting = await settle(ana)({ user: ana, links: await linksOf(ana) });
    expect(waiting.find((link) => link.isDefault)?.subscriptionId).toBe(FREE_SUBSCRIPTION_ID);

    // Approved: the next sign-in leaves the free one and gives the seat back.
    const own = db.subscriptions.get(`S#${subscriptionId.value}`)!.subscription;
    unwrap(own.setStatus(SubscriptionStatus.ACTIVE, admin, Authorship.byHuman(admin)));
    const started = await settle(ana)({ user: ana, links: await linksOf(ana) });
    expect(started).toEqual([
      { subscriptionId: subscriptionId.value, isOwner: true, isDefault: true, status: 'active' },
    ]);
    expect((await links.linksOf(ana)).map((link) => link.subscriptionId.value)).toEqual([
      subscriptionId.value,
    ]);
    expect(unwrap(await new DescribeFree(store).execute({ actor: asAdmin })).seatsTaken).toBe(0);
  });

  it('gives a seat back by the hand of the maintenance job, and says when there was none', async () => {
    await openFree();
    await settle(ana)({ user: ana, links: [] });
    unwrap(await new ReleaseFreeSeat(store).execute({ actor: asAdmin, user: ana }));
    expect(await links.linksOf(ana)).toEqual([]);
    const again = await new ReleaseFreeSeat(store).execute({ actor: asAdmin, user: ana });
    expect(expectErr(again).code).toBe('NOT_FOUND');
  });

  it('tells a person refused by the ceiling that the free places are taken', async () => {
    await openFree({ seatCeiling: 1 });
    await settle(ana)({ user: ana, links: [] });
    await settle(bia)({ user: bia, links: [] });
    const session = unwrap(
      await new GetSession(
        links,
        null,
        async () => null,
        async () => 0,
        async () => null,
        async () => null,
        { edition: 'open', waiting: async () => (await store.settings())?.waiting ?? [] },
      ).execute({ profile: profileOf(bia, 'bia@example.com'), context: null }),
    );
    expect(session.edition).toBe('open');
    expect(session.freePlacesTaken).toBe(true);
  });
});

describe('the daily limit of the free subscription (RN-SUB-028)', () => {
  it('refuses the request past the limit until the day turns, and counts no other subscription', async () => {
    await openFree({ dailyLimit: 2 });
    await settle(ana)({ user: ana, links: [] });
    let now = new Date('2026-12-19T10:00:00Z');
    const count = new CountFreeRequest(store, () => now);
    const ask = () => count.execute({ user: ana, subscriptionId: FREE_SUBSCRIPTION_ID });
    expect(await ask()).toBeNull();
    expect(await ask()).toBeNull();
    const refused = await ask();
    expect(refused?.code).toBe(FREE_DAILY_LIMIT);
    expect(refused?.retryAt).toBe('2026-12-20T00:00:00.000Z');
    expect((await store.people())[0]?.lastActiveOn).toBe('2026-12-19');

    now = new Date('2026-12-20T00:00:01Z');
    expect(await ask()).toBeNull();

    const own = SubscriptionId.generate().value;
    for (let i = 0; i < 5; i++) {
      expect(await count.execute({ user: ana, subscriptionId: own })).toBeNull();
    }
  });

  it('counts but never refuses when the limit is unset', async () => {
    await openFree();
    const count = new CountFreeRequest(store);
    for (let i = 0; i < 20; i++) {
      expect(await count.execute({ user: ana, subscriptionId: FREE_SUBSCRIPTION_ID })).toBeNull();
    }
  });
});

describe('invitations (RN-SUB-031)', () => {
  it('records the invitation and sends the message in the language asked, only on the open edition', async () => {
    const onboarding = new InMemoryOnboarding(db, events);
    const { subscriptionId } = unwrap(
      await new RequestSubscription(onboarding, links).execute({
        profile: profileOf(ana, 'ana@example.com'),
        by: Authorship.byHuman(ana),
      }),
    );
    const invitations = new InMemoryInvitations();
    const accounts = {
      userIdOf: async (email: Email) => (email.value === 'ana@example.com' ? ana : null),
    };
    const invite = (open: boolean, email = 'ana@example.com') =>
      new InviteToSubscription(accounts, onboarding, invitations, notices, open).execute({
        actor: asAdmin,
        email,
        locale: 'en_US',
        at: '2026-12-19T10:00:00.000Z',
      });

    expect(expectErr(await invite(false)).code).toBe('CONFLICT');
    expect(expectErr(await invite(true, 'nobody@example.com')).code).toBe('NOT_FOUND');
    expect(unwrap(await invite(true)).subscriptionId.value).toBe(subscriptionId.value);
    expect(notices.sent).toContainEqual({ kind: 'invitation', detail: 'ana@example.com en_US' });
    const listed = unwrap(await new ListInvitations(invitations).execute({ actor: asAdmin }));
    expect(listed.map((invitation) => invitation.subscriptionId.value)).toEqual([
      subscriptionId.value,
    ]);
  });
});

describe('the identifiers of the free subscription', () => {
  it('are the same in the kernel and in the contracts the clients read', async () => {
    const kernel = await import('@memorysmithapp/kernel');
    const contracts = await import('@memorysmithapp/contracts');
    expect(kernel.FREE_SUBSCRIPTION_ID).toBe(contracts.FREE_SUBSCRIPTION_ID);
    expect(kernel.PLATFORM_USER_ID).toBe(contracts.PLATFORM_USER_ID);
  });
});
