/**
 * A connector's token acts on no account (#646, RN-AGT-086): every write under
 * `/access` made with it is refused, whatever its Work session, and the routes
 * of the platform answer it as they answer anybody who is not their
 * administrator. Its reads stay open, and so does the binding of the proxy.
 *
 * The walk goes through every route `/access` mounts, so a write added there
 * is covered with no line of this test changed.
 */

import { beforeEach, describe, expect, it } from 'vitest';
import { WORK_SESSION_HEADER, type WorkSessionDto } from '@memorysmithapp/contracts';
import { buildTestApp, CONNECTOR_CLIENT_ID, SIGNED_WITH_IAM } from './wiring.js';

type App = ReturnType<typeof buildTestApp>;
let harness: App;
let subscriptionId: string;

const OWNER = 'token-owner';
const EXPIRES = Math.floor(Date.now() / 1000) + 3600;
let AGENT = '';

const READS = new Set(['GET', 'HEAD', 'OPTIONS']);
/** Answered before the session middleware of Access, signed by the proxy's role. */
const BINDING = '/access/connector-bindings';

async function call(
  path: string,
  init: { method?: string; body?: unknown; token?: string; session?: string } = {},
): Promise<Response> {
  return harness.app.request(path, {
    method: init.method ?? 'GET',
    headers: {
      authorization: `Bearer ${init.token ?? AGENT}`,
      'content-type': 'application/json',
      ...(init.session ? { [WORK_SESSION_HEADER]: init.session } : {}),
    },
    ...(init.body === undefined ? {} : { body: JSON.stringify(init.body) }),
  });
}

/** A token of the connector proxy, bound to Claude as the proxy binds one. */
async function connectorToken(token: string): Promise<Response> {
  harness.verifier.issue(token, {
    sub: 'user-owner',
    email: 'owner@example.com',
    subscription_id: subscriptionId,
    subscription_status: 'active',
    client_id: CONNECTOR_CLIENT_ID,
    token_use: 'access',
    jti: `jti-${token}`,
    exp: EXPIRES,
  });
  return harness.app.request(BINDING, {
    method: 'POST',
    headers: { 'content-type': 'application/json', [SIGNED_WITH_IAM]: 'true' },
    body: JSON.stringify({
      grant: 'authorization_code',
      accessToken: token,
      connector: {
        clientId: 'https://claude.ai/oauth/mcp-oauth-client-metadata',
        clientName: 'Claude',
      },
      refreshTokenHash: null,
    }),
  });
}

/** Every route the app mounts under `/access`, as `METHOD path`. */
function mountedAccessRoutes(): { method: string; path: string }[] {
  const seen = new Set<string>();
  return buildTestApp()
    .app.routes.filter((route) => route.method !== 'ALL')
    .filter((route) => route.path.startsWith('/access/'))
    .filter((route) => {
      const key = `${route.method} ${route.path}`;
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    })
    .map(({ method, path }) => ({ method, path }));
}

/** A path of the route with every parameter given a value. */
function concrete(path: string): string {
  return path.replace(/:[^/]+/g, '01JPARAM00000000000000000');
}

beforeEach(async () => {
  harness = buildTestApp();
  harness.verifier.issue(OWNER, { sub: 'user-owner', email: 'owner@example.com' });
  const created = await call('/access/subscriptions', { method: 'POST', body: {}, token: OWNER });
  subscriptionId = ((await created.json()) as { subscriptionId: string }).subscriptionId;
  harness.verifier.issue('platform-token', {
    sub: 'platform-admin',
    email: 'admin@memorysmith.app',
    groups: ['platform-admin'],
  });
  await call(`/access/platform/subscriptions/${subscriptionId}/approve`, {
    method: 'POST',
    body: { status: 'active' },
    token: 'platform-token',
  });
  harness.verifier.issue(OWNER, {
    sub: 'user-owner',
    email: 'owner@example.com',
    subscription_id: subscriptionId,
    subscription_status: 'active',
    client_id: 'memorysmith-web',
    token_use: 'access',
    jti: 'web-jti',
    exp: EXPIRES,
  });
  const bound = await connectorToken('proxy-owner');
  expect(bound.status).toBe(204);
  AGENT = 'proxy-owner';
});

describe('a connector token on the account (#646, RN-AGT-086)', () => {
  it('is refused every write /access mounts, and the platform whatever the method', async () => {
    const routes = mountedAccessRoutes();
    const writes = routes.filter(
      (route) => !READS.has(route.method) && !route.path.startsWith(BINDING),
    );
    // The walk has something to walk: the account's writes are there.
    expect(writes.map((route) => `${route.method} ${route.path}`)).toEqual(
      expect.arrayContaining([
        'POST /access/notebooks/:v/shares',
        'PUT /access/profile',
        'POST /access/subscriptions/:s/ownership',
        'DELETE /access/members/:user',
      ]),
    );
    for (const route of writes) {
      const answer = await call(concrete(route.path), { method: route.method, body: {} });
      const where = `${route.method} ${route.path}`;
      if (route.path.startsWith('/access/platform/')) {
        // As to anybody who is not its administrator: it is not there (INV-09).
        expect(answer.status, where).toBe(404);
        continue;
      }
      expect(answer.status, where).toBe(412);
      expect(await answer.json(), where).toMatchObject({
        code: 'PRECONDITION_FAILED',
        details: { reason: 'account' },
      });
    }
    const platformReads = routes.filter(
      (route) => READS.has(route.method) && route.path.startsWith('/access/platform/'),
    );
    expect(platformReads.length).toBeGreaterThan(0);
    for (const route of platformReads) {
      expect((await call(concrete(route.path))).status, route.path).toBe(404);
    }
  });

  it('reaches no route of the platform, even when its person administers it', async () => {
    harness.verifier.issue('proxy-admin', {
      sub: 'platform-admin',
      email: 'admin@memorysmith.app',
      groups: ['platform-admin'],
      client_id: CONNECTOR_CLIENT_ID,
      token_use: 'access',
      jti: 'jti-proxy-admin',
      exp: EXPIRES,
    });
    expect((await call('/access/platform/subscriptions', { token: 'platform-token' })).status).toBe(
      200,
    );
    expect((await call('/access/platform/subscriptions', { token: 'proxy-admin' })).status).toBe(
      404,
    );
    expect(
      (
        await call(`/access/platform/subscriptions/${subscriptionId}/suspend`, {
          method: 'POST',
          token: 'proxy-admin',
          body: {},
        })
      ).status,
    ).toBe(404);
  });

  it('is refused whatever its Work session', async () => {
    const notebook = (await (
      await call('/knowledge/notebooks', {
        method: 'POST',
        token: OWNER,
        body: { name: 'Achados', description: 'Achados de auditoria' },
      })
    ).json()) as { notebookId: string };
    const begun = await call('/knowledge/work-sessions', {
      method: 'POST',
      body: {
        kind: 'design-notebook',
        description: 'What the person asked',
        notebooks: [notebook.notebookId],
      },
    });
    expect(begun.status).toBe(201);
    const { sessionId } = (await begun.json()) as WorkSessionDto;

    const shared = await call(`/access/notebooks/${notebook.notebookId}/shares`, {
      method: 'POST',
      session: sessionId,
      body: { email: 'someone@example.com', access: 'read' },
    });
    expect(shared.status).toBe(412);
    const profile = await call('/access/profile', {
      method: 'PUT',
      session: sessionId,
      body: { name: 'Claude', avatar: 'initials' },
    });
    expect(profile.status).toBe(412);
    const body = (await profile.json()) as { message: string };
    expect(body.message).toContain('the person makes it in MemorySmith');

    // Nothing was written: the share is not there, nor the name.
    const shares = (await (
      await call(`/access/notebooks/${notebook.notebookId}/shares`, { token: OWNER })
    ).json()) as unknown[];
    expect(shares).toEqual([]);
    const read = (await (await call('/access/profile', { token: OWNER })).json()) as {
      name: string;
    };
    expect(read.name).not.toBe('Claude');
  });

  it('reads what the connector reads', async () => {
    const connector = await call('/access/connector');
    expect(connector.status).toBe(200);
    expect(await connector.json()).toMatchObject({ clientName: 'Claude' });
    expect((await call('/access/shared')).status).toBe(200);
    expect((await call('/access/session')).status).toBe(200);
  });

  it('leaves the interface its writes', async () => {
    expect(
      (
        await call('/access/profile', {
          method: 'PUT',
          token: OWNER,
          body: { name: 'Ana', avatar: 'initials' },
        })
      ).status,
    ).toBe(204);
    expect((await call('/access/session/welcomed', { method: 'POST', token: OWNER })).status).toBe(
      204,
    );
  });

  it('leaves the proxy its binding', async () => {
    // Every token the proxy hands out is bound here, signed by its own role.
    expect((await connectorToken('proxy-again')).status).toBe(204);
    expect((await call('/access/connector', { token: 'proxy-again' })).status).toBe(200);
  });
});
