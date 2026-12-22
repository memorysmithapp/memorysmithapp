/**
 * The enterprise subscription through the API (#707): an account the platform
 * onboards lands as a member, in a storage of its own; every member sees the
 * others and reaches none of their notebooks; the platform administrator, and
 * nobody else, opens it, lists its members, takes one away and migrates the
 * individual subscriptions; on the open edition none of it exists.
 */

import { beforeEach, describe, expect, it } from 'vitest';
import {
  ENTERPRISE_SUBSCRIPTION_ID,
  enterpriseMemberFaceListSchema,
  enterpriseMemberListSchema,
  platformEnterpriseMemberListSchema,
  sessionSchema,
} from '@memorysmithapp/contracts';
import { sessionDaysOf } from '../src/composition-root.js';
import { buildTestApp } from './wiring.js';

type App = ReturnType<typeof buildTestApp>;
let harness: App;

const ADMIN = 'token-platform';

async function call(
  token: string,
  path: string,
  init: { method?: string; body?: unknown } = {},
): Promise<Response> {
  return harness.app.request(path, {
    method: init.method ?? 'GET',
    headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
    ...(init.body === undefined ? {} : { body: JSON.stringify(init.body) }),
  });
}

/**
 * An account onboarded by the platform, as `tools` does under `SIGN_IN=password`:
 * it asks as itself, and its next token names the storage it was given.
 */
async function member(name: string): Promise<{ token: string; storageId: string }> {
  const bare = `token-${name}-bare`;
  harness.verifier.issue(bare, { sub: `user-${name}`, email: `${name}@example.com` });
  const answer = await call(bare, '/access/subscriptions', {
    method: 'POST',
    body: { type: 'individual', quota: '1GB' },
  });
  expect(answer.status).toBe(201);
  const { subscriptionId } = (await answer.json()) as { subscriptionId: string };
  const token = `token-${name}`;
  harness.verifier.issue(token, {
    sub: `user-${name}`,
    email: `${name}@example.com`,
    subscription_id: subscriptionId,
    subscription_status: 'active',
  });
  return { token, storageId: subscriptionId };
}

beforeEach(() => {
  harness = buildTestApp(undefined, { edition: 'enterprise' });
  harness.verifier.issue(ADMIN, {
    sub: 'platform-admin',
    email: 'operator@example.com',
    groups: ['platform-admin'],
  });
});

describe('a member and their storage (#707)', () => {
  it('lands as a member, in a storage of their own the session names as enterprise', async () => {
    const ana = await member('ana');

    const session = sessionSchema.parse(await (await call(ana.token, '/access/session')).json());

    expect(session.inEnterprise).toBe(true);
    expect(session.activeSubscription?.subscriptionId).toBe(ana.storageId);
    expect(session.activeSubscription?.type).toBe('enterprise');
    expect(session.role).toBe('OWNER');
    const enterprise = harness.accessDb.subscriptions.get(`S#${ENTERPRISE_SUBSCRIPTION_ID}`);
    expect(enterprise?.subscription.status.name).toBe('active');
  });

  it("reaches no notebook of another member's storage (INV-09)", async () => {
    const ana = await member('ana');
    const bia = await member('bia');
    const made = await call(ana.token, '/knowledge/notebooks', {
      method: 'POST',
      body: { name: 'Ana only', description: '' },
    });
    expect(made.status).toBe(201);
    const { notebookId } = (await made.json()) as { notebookId: string };

    expect((await call(bia.token, `/knowledge/notebooks/${notebookId}`)).status).toBe(404);
    const listed = (await (await call(bia.token, '/knowledge/notebooks')).json()) as unknown[];
    expect(listed).toEqual([]);
  });

  it('sees the other members, and never the platform administrator', async () => {
    const ana = await member('ana');
    await member('bia');

    const answer = await call(ana.token, '/access/enterprise/members');

    expect(answer.status).toBe(200);
    const { members } = enterpriseMemberListSchema.parse(await answer.json());
    expect(members.map((each) => each.email).sort()).toEqual([
      'ana@example.com',
      'bia@example.com',
    ]);
  });

  it('searches the members and reads their pictures apart (#738)', async () => {
    const ana = await member('ana');
    await member('bia');

    const found = enterpriseMemberListSchema.parse(
      await (await call(ana.token, '/access/enterprise/members?q=bia&limit=10')).json(),
    );
    expect(found.members.map((each) => each.email)).toEqual(['bia@example.com']);
    expect(found.next).toBeNull();
    expect((await call(ana.token, '/access/enterprise/members?q=b')).status).toBe(400);

    const faces = enterpriseMemberFaceListSchema.parse(
      await (
        await call(ana.token, '/access/enterprise/members/pictures?ids=user-bia,user-nobody')
      ).json(),
    );
    expect(faces.faces).toEqual([{ userId: 'user-bia', avatarSource: 'initials', picture: null }]);
  });

  it('answers 404 to the list of members outside a member storage', async () => {
    await member('ana');
    expect((await call(ADMIN, '/access/enterprise/members')).status).toBe(404);
    expect((await call(ADMIN, '/access/enterprise/members/pictures?ids=user-ana')).status).toBe(
      404,
    );
  });

  it('reaches nothing while the enterprise subscription is suspended, and everything once reactivated', async () => {
    const ana = await member('ana');
    const base = `/access/platform/subscriptions/${ENTERPRISE_SUBSCRIPTION_ID}`;
    expect((await call(ADMIN, `${base}/suspend`, { method: 'POST' })).status).toBe(204);
    expect((await call(ana.token, '/knowledge/notebooks')).status).toBe(403);
    expect(
      (await call(ADMIN, `${base}/reactivate`, { method: 'POST', body: { status: 'active' } }))
        .status,
    ).toBe(204);
    expect((await call(ana.token, '/knowledge/notebooks')).status).toBe(200);
  });
});

describe('the platform routes of the enterprise subscription (#707)', () => {
  it('open it once and describe it, to the platform administrator alone', async () => {
    expect((await call(ADMIN, '/access/platform/enterprise')).status).toBe(404);
    const opened = await call(ADMIN, '/access/platform/enterprise', { method: 'PUT' });
    expect(opened.status).toBe(200);
    expect(await opened.json()).toEqual({
      subscriptionId: ENTERPRISE_SUBSCRIPTION_ID,
      status: 'active',
      members: 0,
    });
    expect((await call(ADMIN, '/access/platform/enterprise', { method: 'PUT' })).status).toBe(200);

    const ana = await member('ana');
    for (const [method, path, body] of [
      ['GET', '/access/platform/enterprise', undefined],
      ['PUT', '/access/platform/enterprise', undefined],
      ['GET', '/access/platform/enterprise/members', undefined],
      ['POST', '/access/platform/enterprise/migrate', { apply: false }],
      ['DELETE', '/access/platform/enterprise/members/user-ana', undefined],
    ] as const) {
      expect((await call(ana.token, path, { method, body })).status, `${method} ${path}`).toBe(404);
    }
  });

  it('list the members with their storages, take one away, and keep the storage', async () => {
    const ana = await member('ana');

    const listed = platformEnterpriseMemberListSchema.parse(
      await (await call(ADMIN, '/access/platform/enterprise/members')).json(),
    );
    expect(listed.members).toEqual([
      expect.objectContaining({
        userId: 'user-ana',
        storageId: ana.storageId,
        status: 'active',
        quota: '1GB',
        removedAt: null,
      }),
    ]);

    const removed = await call(ADMIN, '/access/platform/enterprise/members/user-ana', {
      method: 'DELETE',
    });
    expect(removed.status).toBe(204);
    const after = platformEnterpriseMemberListSchema.parse(
      await (await call(ADMIN, '/access/platform/enterprise/members')).json(),
    );
    expect(after.members[0]?.removedAt).not.toBeNull();
    expect(harness.accessDb.subscriptions.has(`S#${ana.storageId}`)).toBe(true);
    expect(
      (await call(ADMIN, '/access/platform/enterprise/members/user-nobody', { method: 'DELETE' }))
        .status,
    ).toBe(404);
  });

  it('change the quota of a member storage, and refuse to move it out of enterprise', async () => {
    const ana = await member('ana');
    const plan = `/access/platform/subscriptions/${ana.storageId}/plan`;
    expect((await call(ADMIN, plan, { method: 'PATCH', body: { quota: '2GB' } })).status).toBe(204);
    expect(
      (await call(ADMIN, plan, { method: 'PATCH', body: { type: 'individual' } })).status,
    ).toBe(400);
  });

  it('migrate: refuse a body without apply, and answer what it would do', async () => {
    expect(
      (await call(ADMIN, '/access/platform/enterprise/migrate', { method: 'POST', body: {} }))
        .status,
    ).toBe(400);
    const dry = await call(ADMIN, '/access/platform/enterprise/migrate', {
      method: 'POST',
      body: { apply: false },
    });
    expect(dry.status).toBe(200);
    expect(await dry.json()).toEqual({ linked: [], platformAdministrators: [] });
  });
});

describe('the open edition (#705, #707)', () => {
  it('has no enterprise subscription: every route of it answers 404', async () => {
    harness = buildTestApp(undefined, { edition: 'open' });
    harness.verifier.issue(ADMIN, {
      sub: 'platform-admin',
      email: 'operator@example.com',
      groups: ['platform-admin'],
    });
    for (const [method, path] of [
      ['GET', '/access/enterprise/members'],
      ['GET', '/access/platform/enterprise'],
      ['PUT', '/access/platform/enterprise'],
      ['GET', '/access/platform/enterprise/members'],
      ['POST', '/access/platform/enterprise/migrate'],
      ['DELETE', '/access/platform/enterprise/members/user-ana'],
    ] as const) {
      const body = method === 'GET' ? undefined : { apply: false };
      expect((await call(ADMIN, path, { method, body })).status).toBe(404);
    }
  });
});

describe('the length of a session (#707)', () => {
  it('binds a connector as long as the app clients keep a refresh token, 30 days unless declared', () => {
    expect(sessionDaysOf('90')).toBe(90);
    expect(sessionDaysOf('1')).toBe(1);
    expect(sessionDaysOf('365')).toBe(365);
    for (const given of [undefined, '', '0', '366', '7.5', 'thirty']) {
      expect(sessionDaysOf(given), String(given)).toBe(30);
    }
  });
});
