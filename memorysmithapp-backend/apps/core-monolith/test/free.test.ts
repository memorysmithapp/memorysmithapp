/**
 * The free subscription of the open edition through the API (#705): every
 * write a person of it would make is refused, whatever the route, the reads
 * and the reads carried in a POST go through, and every request of a day past
 * the limit answers 429 until the day turns. The platform administrator
 * configures it through the routes of the platform.
 */

import { beforeEach, describe, expect, it } from 'vitest';
import { FREE_DAILY_LIMIT, FREE_SUBSCRIPTION_ID } from '@memorysmithapp/contracts';
import { buildTestApp } from './wiring.js';

type App = ReturnType<typeof buildTestApp>;
let harness: App;

const ADMIN = 'token-platform';
const ANA = 'token-ana';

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

async function openFree(body: Record<string, unknown> = {}): Promise<void> {
  const answer = await call(ADMIN, '/access/platform/free', { method: 'PUT', body });
  expect(answer.status).toBe(204);
}

beforeEach(async () => {
  harness = buildTestApp(undefined, { edition: 'open' });
  harness.verifier.issue(ADMIN, {
    sub: 'platform-admin',
    email: 'admin@memorysmith.app',
    groups: ['platform-admin'],
  });
  harness.verifier.issue(ANA, {
    sub: 'user-ana',
    email: 'ana@example.com',
    subscription_id: FREE_SUBSCRIPTION_ID,
    subscription_status: 'active',
  });
});

describe('the free subscription through the API (#705)', () => {
  it('is opened and configured by the platform administrator, and by nobody else', async () => {
    expect((await call(ANA, '/access/platform/free', { method: 'PUT', body: {} })).status).toBe(
      404,
    );
    await openFree({ dailyLimit: 1000, seatCeiling: 100 });
    const view = (await (await call(ADMIN, '/access/platform/free')).json()) as Record<
      string,
      unknown
    >;
    expect(view).toEqual({
      exists: true,
      dailyLimit: 1000,
      seatCeiling: 100,
      seatsTaken: 0,
      waiting: 0,
    });
    await openFree({ dailyLimit: null });
    expect(
      ((await (await call(ADMIN, '/access/platform/free')).json()) as { dailyLimit: unknown })
        .dailyLimit,
    ).toBeNull();
  });

  it('answers nothing on an installation of the enterprise edition', async () => {
    harness = buildTestApp();
    harness.verifier.issue(ADMIN, {
      sub: 'platform-admin',
      email: 'admin@memorysmith.app',
      groups: ['platform-admin'],
    });
    // No free subscription, request or invitation exists there (#707): 404.
    const answer = await call(ADMIN, '/access/platform/free', { method: 'PUT', body: {} });
    expect(answer.status).toBe(404);
    expect((await call(ADMIN, '/access/platform/invitations')).status).toBe(404);
  });

  it('refuses every write of a person of it, saying why, and lets the reads through', async () => {
    await openFree();
    expect((await call(ANA, '/knowledge/notebooks')).status).toBe(200);

    for (const [method, path, body] of [
      ['POST', '/knowledge/notebooks', { name: 'Mine', description: '' }],
      ['POST', '/knowledge/work-sessions', { purpose: 'write' }],
      ['PUT', '/knowledge/personal-tags/01M3283D53SGAK8QT7W6J0PC6R', { tags: ['x'] }],
      ['POST', '/portability/exports', { notebookId: '01M3283D53SGAK8QT7W6J0PC6R' }],
    ] as const) {
      const answer = await call(ANA, path, { method, body });
      expect(answer.status, `${method} ${path}`).toBe(403);
      const refusal = (await answer.json()) as { details?: { reason?: string }; message: string };
      expect(refusal.details?.reason).toBe('free');
      expect(refusal.message).toContain('Ask for a subscription');
    }

    // A read carried in a POST is not a write.
    const search = await call(ANA, '/discovery/notebooks/01M3283D53SGAK8QT7W6J0PC6R/search', {
      method: 'POST',
      body: { query: 'x' },
    });
    const searched = (await search.json().catch(() => ({}))) as { details?: { reason?: string } };
    expect(searched.details?.reason).not.toBe('free');
  });

  it('answers 429 past the daily limit, on every route, until the day turns', async () => {
    await openFree({ dailyLimit: 2 });
    expect((await call(ANA, '/knowledge/notebooks')).status).toBe(200);
    expect((await call(ANA, '/access/session')).status).toBe(200);
    const refused = await call(ANA, '/knowledge/notebooks');
    expect(refused.status).toBe(429);
    expect(Number(refused.headers.get('retry-after'))).toBeGreaterThan(0);
    const body = (await refused.json()) as { code: string; details: { retryAt: string } };
    expect(body.code).toBe(FREE_DAILY_LIMIT);
    expect(body.details.retryAt).toMatch(/T00:00:00.000Z$/);
  });

  it('never counts a request of any other subscription', async () => {
    await openFree({ dailyLimit: 1 });
    harness.verifier.issue('token-owner', { sub: 'user-owner', email: 'owner@example.com' });
    const created = await call('token-owner', '/access/subscriptions', {
      method: 'POST',
      body: {},
    });
    const { subscriptionId } = (await created.json()) as { subscriptionId: string };
    await call(ADMIN, `/access/platform/subscriptions/${subscriptionId}/approve`, {
      method: 'POST',
      body: { status: 'active' },
    });
    harness.verifier.issue('token-owner', {
      sub: 'user-owner',
      email: 'owner@example.com',
      subscription_id: subscriptionId,
      subscription_status: 'active',
    });
    for (let i = 0; i < 4; i++) {
      expect((await call('token-owner', '/knowledge/notebooks')).status).toBe(200);
    }
  });
});
