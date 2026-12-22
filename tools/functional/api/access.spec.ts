/**
 * Access: the session, subscriptions, members and the platform queue
 * (INV-01, INV-02, INV-11, INV-12).
 *
 * The accounts of the run never become members of each other's subscriptions:
 * a membership would break the isolation another case asserts. A case that
 * needs a member, or a subscription to approve, creates an account of its own.
 */

import { subscriptionUsageSchema } from '@memorysmithapp/contracts';
import { apiToken, localeOf } from '../support/accounts.js';
import { eventually } from '../support/eventually.js';
import type { Api } from '../support/api.js';
import { expect, test, unknownId } from './fixtures.js';

interface Session {
  user: { userId: string; email: string; name: string; isPlatformAdmin: boolean; avatar: string };
  activeSubscription: { subscriptionId: string; status: string; quota: string } | null;
  subscriptions: Array<{ subscriptionId: string; status: string; quota: string; isOwner: boolean }>;
  role: string;
  usedBytes: number;
  welcomeSeen: boolean;
}

test.describe('the session', () => {
  test('[route:GET /access/session] says who signed in, what they own and the role it gives them', async ({
    owner,
    state,
  }) => {
    const session = await owner.ok<Session>('GET', '/access/session');

    expect(session.user.email).toBe(state.accounts.owner.email);
    expect(session.user.isPlatformAdmin).toBe(false);
    expect(session.activeSubscription?.subscriptionId).toBe(state.accounts.owner.subscriptionId);
    expect(session.role).toBe('OWNER');
  });

  test('[route:GET /access/usage] says what fills the space, from the same total the session says', async ({
    owner,
  }) => {
    // One budget, joined in one place: the panel and the session never disagree.
    // Another case may write between the two reads, so the pair is read again
    // until it is read at one moment; it is never accepted apart.
    const { usage } = await eventually(
      'the usage and the session reading the same total',
      async () => ({
        usage: subscriptionUsageSchema.parse(await owner.ok('GET', '/access/usage')),
        session: await owner.ok<Session>('GET', '/access/session'),
      }),
      ({ usage: read, session }) => read.usedBytes === session.usedBytes,
    );

    expect(usage.quotaBytes).toBeGreaterThan(0);
    // Largest first, which is the order the screen draws them in.
    const bytes = usage.notebooks.map((line) => line.bytes);
    expect(bytes).toEqual([...bytes].sort((left, right) => right - left));
  });

  test('[route:POST /access/session/subscription] switches to a subscription the account holds, and to no other', async ({
    owner,
    state,
  }) => {
    const own = await owner.call('POST', '/access/session/subscription', {
      subscriptionId: state.accounts.owner.subscriptionId,
    });
    const foreign = await owner.call<{ code: string }>('POST', '/access/session/subscription', {
      subscriptionId: state.accounts.other.subscriptionId,
    });

    expect(own.status).toBe(204);
    expect(foreign.status).toBe(404);
  });

  test('[route:GET /access/connector] names no connector for a session of the interface', async ({
    owner,
  }) => {
    expect((await owner.call('GET', '/access/connector')).status).toBe(404);
  });

  test('[route:PUT /access/session/locale] records the language every message to the account is written in, and refuses one the product does not write in', async ({
    owner,
    state,
  }) => {
    const chosen = await owner.call('PUT', '/access/session/locale', { locale: 'en_US' });
    const unknown = await owner.call<{ code: string }>('PUT', '/access/session/locale', {
      locale: 'fr_FR',
    });

    expect(chosen.status).toBe(204);
    expect(unknown.status).toBe(400);
    expect(unknown.body.code).toBe('VALIDATION');
    expect(await localeOf(state, state.accounts.owner)).toBe('en_US');
  });

  test('[route:POST /access/session/welcomed] records the welcome once, and the session says so from then on', async ({
    owner,
  }) => {
    const recorded = await owner.call('POST', '/access/session/welcomed');
    const after = await owner.ok<Session>('GET', '/access/session');
    // Twice, because the second one is what the user menu does: it may not
    // move the date, and it may not fail either.
    const again = await owner.call('POST', '/access/session/welcomed');

    expect(recorded.status).toBe(204);
    expect(after.welcomeSeen).toBe(true);
    expect(again.status).toBe(204);
  });
});

test.describe('the person', () => {
  /**
   * Staging is of the open edition, as memorysmith.app is: a person's name and
   * face are the ones Google or Microsoft gives, and MemorySmith keeps no
   * password of theirs (RN-ACC-046, RN-ACC-048). The routes that changed them
   * answer that, with the reason the interface explains, and change nothing.
   */
  type Refusal = { code: string; details?: { reason?: string } };

  test('[route:GET /access/profile] [route:PUT /access/profile] [route:PUT /access/profile/picture] reads the name and the face of the account, and changes neither on the open edition (#705)', async ({
    owner,
    state,
  }) => {
    const before = await owner.ok<{ name: string; avatar: string; email: string }>(
      'GET',
      '/access/profile',
    );
    const named = await owner.call<Refusal>('PUT', '/access/profile', {
      name: `Owner ${Date.now()}`,
      avatar: 'initials',
    });
    // The smallest real PNG there is: refused for the edition, not the bytes.
    const pictured = await owner.call<Refusal>('PUT', '/access/profile/picture', {
      mime: 'image/png',
      bytes:
        'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
    });
    const after = await owner.ok<{ name: string; avatar: string; email: string }>(
      'GET',
      '/access/profile',
    );

    expect(before.email).toBe(state.accounts.owner.email);
    for (const refused of [named, pictured]) {
      expect(refused.status).toBe(403);
      expect(refused.body.code).toBe('FORBIDDEN');
      expect(refused.body.details?.reason).toBe('edition');
    }
    expect(after).toEqual(before);
  });

  test('[route:POST /access/password] keeps no password to change on the open edition (#705)', async ({
    owner,
  }) => {
    const changed = await owner.call<Refusal>('POST', '/access/password', {
      current: 'not-the-password-of-this-account',
      next: 'Another-Password-12345',
    });

    expect(changed.status).toBe(403);
    expect(changed.body.details?.reason).toBe('edition');
  });
});

test.describe('subscriptions', () => {
  test('[route:POST /access/subscriptions] asks for a subscription once, and names the one already owned', async ({
    owner,
    newcomer,
    state,
  }) => {
    const asked = await newcomer.api.call<{ subscriptionId: string }>(
      'POST',
      '/access/subscriptions',
      { type: 'individual', quota: '500MB' },
    );
    const again = await owner.call<{ code: string; details: { subscriptionId: string } }>(
      'POST',
      '/access/subscriptions',
      { type: 'individual', quota: '1GB' },
    );

    expect(asked.status).toBe(201);
    expect(again.status).toBe(409);
    expect(again.body.details.subscriptionId).toBe(state.accounts.owner.subscriptionId);

    // Nothing is written in a subscription nobody approved.
    const fresh = newcomer.api.as(await apiToken(state, newcomer.account, true));
    expect((await fresh.call('GET', '/knowledge/notebooks')).status).toBe(403);
  });
});

test.describe('members', () => {
  test('[route:GET /access/members] lists the members of the subscription, to its owner', async ({
    owner,
  }) => {
    const answer = await owner.call<unknown[]>('GET', '/access/members');

    expect(answer.status).toBe(200);
    expect(Array.isArray(answer.body)).toBe(true);
  });

  test('[route:PATCH /access/members/:user] [route:DELETE /access/members/:user] refuses to change or remove who is not a member, and never the owner', async ({
    owner,
  }) => {
    const session = await owner.ok<Session>('GET', '/access/session');
    const stranger = unknownId();

    expect(
      (await owner.call('PATCH', `/access/members/${stranger}`, { role: 'EDITOR' })).status,
    ).toBe(404);
    expect((await owner.call('DELETE', `/access/members/${stranger}`)).status).toBe(404);
    expect((await owner.call('DELETE', `/access/members/${session.user.userId}`)).status).toBe(409);
  });

  test('[route:POST /access/subscriptions/:s/ownership] hands the subscription only to one of its members', async ({
    owner,
    state,
  }) => {
    const answer = await owner.call<{ code: string }>(
      'POST',
      `/access/subscriptions/${state.accounts.owner.subscriptionId}/ownership`,
      { toUserId: unknownId() },
    );

    expect(answer.status).toBe(400);
    expect(answer.body.code).toBe('VALIDATION');
  });
});

test.describe('the platform', () => {
  const pending = async (newcomer: { api: Api }) =>
    (
      await newcomer.api.ok<{ subscriptionId: string }>('POST', '/access/subscriptions', {
        type: 'individual',
        quota: '500MB',
      })
    ).subscriptionId;

  test('[route:GET /access/platform/subscriptions] shows the queue to a platform administrator, and to nobody else', async ({
    admin,
    owner,
    newcomer,
  }) => {
    const subscriptionId = await pending(newcomer);

    const queue = await admin.ok<Array<{ subscriptionId: string; ownerEmail: string }>>(
      'GET',
      '/access/platform/subscriptions?status=pending_approval',
    );
    expect(queue.find((each) => each.subscriptionId === subscriptionId)?.ownerEmail).toBe(
      newcomer.account.email,
    );
    expect((await owner.call('GET', '/access/platform/subscriptions')).status).toBe(404);
  });

  test('[route:POST /access/platform/subscriptions/:s/approve] [route:POST /access/platform/subscriptions/:s/suspend] [route:POST /access/platform/subscriptions/:s/reactivate] takes a subscription through its life', async ({
    admin,
    newcomer,
    state,
  }) => {
    const subscriptionId = await pending(newcomer);
    const base = `/access/platform/subscriptions/${subscriptionId}`;
    const statusSeen = async () =>
      (
        await newcomer.api
          .as(await apiToken(state, newcomer.account, true))
          .ok<Session>('GET', '/access/session')
      ).subscriptions.find((each) => each.subscriptionId === subscriptionId)?.status;

    expect((await admin.call('POST', `${base}/approve`, { status: 'trial' })).status).toBe(204);
    expect(await statusSeen()).toBe('trial');
    expect((await admin.call('POST', `${base}/suspend`)).status).toBe(204);
    expect(await statusSeen()).toBe('suspended');
    expect((await admin.call('POST', `${base}/reactivate`, { status: 'active' })).status).toBe(204);
    expect(await statusSeen()).toBe('active');
  });

  test('[route:POST /access/platform/subscriptions/:s/reject] rejects a request with a reason, and never without one', async ({
    admin,
    newcomer,
  }) => {
    const subscriptionId = await pending(newcomer);
    const base = `/access/platform/subscriptions/${subscriptionId}`;

    expect((await admin.call('POST', `${base}/reject`, {})).status).toBe(400);
    expect(
      (await admin.call('POST', `${base}/reject`, { reason: 'A functional case asked for it.' }))
        .status,
    ).toBe(204);
  });

  test('[route:PUT /access/platform/subscriptions/:s/status] [route:PATCH /access/platform/subscriptions/:s/plan] sets a status outside the transitions, and changes the plan', async ({
    admin,
    newcomer,
    state,
  }) => {
    const subscriptionId = await pending(newcomer);
    const base = `/access/platform/subscriptions/${subscriptionId}`;

    expect((await admin.call('PUT', `${base}/status`, { status: 'canceled' })).status).toBe(204);
    expect((await admin.call('PATCH', `${base}/plan`, { quota: '2GB' })).status).toBe(204);

    const session = await newcomer.api
      .as(await apiToken(state, newcomer.account, true))
      .ok<Session>('GET', '/access/session');
    const link = session.subscriptions.find((each) => each.subscriptionId === subscriptionId);
    expect(link?.status).toBe('canceled');
    expect(link?.quota).toBe('2GB');
  });

  test('[route:GET /access/platform/free] [route:PUT /access/platform/free] [route:GET /access/platform/free/people] [route:DELETE /access/platform/free/people/:user] shows and configures the free subscription to the platform administrator, and to nobody else (#705)', async ({
    admin,
    owner,
  }) => {
    const free = await admin.ok<{ exists: boolean; seatsTaken: number; waiting: number }>(
      'GET',
      '/access/platform/free',
    );
    expect(typeof free.exists).toBe('boolean');
    expect(free.seatsTaken).toBeGreaterThanOrEqual(0);
    expect((await owner.call('GET', '/access/platform/free')).status).toBe(404);

    // A limit that is no whole number is refused before anything is written,
    // so the case opens nothing on the environment it runs in.
    expect((await admin.call('PUT', '/access/platform/free', { dailyLimit: 0 })).status).toBe(400);
    expect((await owner.call('PUT', '/access/platform/free', {})).status).toBe(404);

    const people = await admin.ok<unknown[]>('GET', '/access/platform/free/people');
    expect(Array.isArray(people)).toBe(true);
    expect((await owner.call('GET', '/access/platform/free/people')).status).toBe(404);

    // Nobody of the suite holds a seat: the suite signs in with a password.
    expect(
      (await admin.call('DELETE', '/access/platform/free/people/nobody-of-the-suite')).status,
    ).toBe(404);
    expect(
      (await owner.call('DELETE', '/access/platform/free/people/nobody-of-the-suite')).status,
    ).toBe(404);
  });

  test('[route:GET /access/platform/member-invitations] [route:PUT /access/platform/member-invitations] shows whom people invited to the platform administrator, and to nobody else (#741)', async ({
    admin,
    owner,
  }) => {
    const route = '/access/platform/member-invitations';
    const view = await admin.ok<{ dailyEmails: number; invitations: unknown[] }>('GET', route);
    expect(view.dailyEmails).toBeGreaterThan(0);
    expect(Array.isArray(view.invitations)).toBe(true);
    // The number it holds, written again: the environment stays as it was.
    expect((await admin.call('PUT', route, { dailyEmails: view.dailyEmails })).status).toBe(204);
    expect((await admin.call('PUT', route, { dailyEmails: 0 })).status).toBe(400);
    expect((await owner.call('GET', route)).status).toBe(404);
    expect((await owner.call('PUT', route, { dailyEmails: 5 })).status).toBe(404);
  });

  test('[route:POST /access/platform/invitations] [route:GET /access/platform/invitations] [route:DELETE /access/platform/invitations/:s] lets only the platform administrator invite, and says what it cannot (#705)', async ({
    admin,
    owner,
  }) => {
    const invited = await admin.call('POST', '/access/platform/invitations', {
      email: 'nobody-of-the-suite@example.com',
      locale: 'en_US',
    });
    // No such account, or an installation that sends no message: nothing was sent.
    expect([404, 412]).toContain(invited.status);
    expect(
      (await owner.call('POST', '/access/platform/invitations', { email: 'x@example.com' })).status,
    ).toBe(404);

    expect(Array.isArray(await admin.ok<unknown[]>('GET', '/access/platform/invitations'))).toBe(
      true,
    );
    expect((await owner.call('GET', '/access/platform/invitations')).status).toBe(404);
    expect((await admin.call('DELETE', `/access/platform/invitations/${unknownId()}`)).status).toBe(
      404,
    );
  });

  test('[route:GET /access/enterprise/members] [route:GET /access/enterprise/members/pictures] [route:GET /access/platform/enterprise] [route:PUT /access/platform/enterprise] [route:GET /access/platform/enterprise/members] [route:POST /access/platform/enterprise/migrate] [route:DELETE /access/platform/enterprise/members/:user] keeps no enterprise subscription on the open edition (#707)', async ({
    admin,
    owner,
  }) => {
    // Staging is of the open edition: nothing of the enterprise subscription
    // exists there, to the platform administrator or to anybody else.
    for (const caller of [admin, owner]) {
      expect((await caller.call('GET', '/access/enterprise/members')).status).toBe(404);
      expect(
        (await caller.call('GET', '/access/enterprise/members/pictures?ids=nobody')).status,
      ).toBe(404);
      expect((await caller.call('GET', '/access/platform/enterprise')).status).toBe(404);
      expect((await caller.call('PUT', '/access/platform/enterprise', {})).status).toBe(404);
      expect((await caller.call('GET', '/access/platform/enterprise/members')).status).toBe(404);
      expect(
        (await caller.call('POST', '/access/platform/enterprise/migrate', { apply: false })).status,
      ).toBe(404);
      expect(
        (await caller.call('DELETE', '/access/platform/enterprise/members/nobody-of-the-suite'))
          .status,
      ).toBe(404);
    }
  });

  test('knows a platform administrator, who operates the platform and owns nothing in it', async ({
    admin,
    state,
  }) => {
    const session = await admin.ok<Session>('GET', '/access/session');

    expect(session.user.email).toBe(state.accounts.admin.email);
    expect(session.user.isPlatformAdmin).toBe(true);
    expect(session.activeSubscription).toBeNull();
  });
});
