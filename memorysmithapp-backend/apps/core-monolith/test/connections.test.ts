/**
 * The assistants connected to a person's account, through the real app of
 * the core (#695): the person lists them and disconnects one, after which
 * every request of its tokens is answered 401, reads included, its renewal is
 * refused, and the Audit page shows the disconnection and the refused hour.
 */

import { beforeEach, describe, expect, it } from 'vitest';
import {
  CONNECTION_REVOKED,
  type ConnectionListDto,
  type TimelinePageDto,
} from '@memorysmithapp/contracts';
import { buildTestApp, CONNECTOR_CLIENT_ID, SIGNED_WITH_IAM } from './wiring.js';

type App = ReturnType<typeof buildTestApp>;
let harness: App;
let subscriptionId: string;

const OWNER = 'token-owner';
const MEMBERLESS = 'token-stranger';
const CLAUDE = {
  clientId: 'https://claude.ai/oauth/mcp-oauth-client-metadata',
  clientName: 'Claude',
};
const EXPIRES = Math.floor(Date.now() / 1000) + 3600;
const REFRESH = 'c'.repeat(64);

async function call(path: string, token: string, method = 'GET'): Promise<Response> {
  return await harness.app.request(path, {
    method,
    headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
  });
}

function issue(token: string): string {
  return harness.verifier.issue(token, {
    sub: 'user-owner',
    email: 'owner@example.com',
    subscription_id: subscriptionId,
    subscription_status: 'active',
    client_id: CONNECTOR_CLIENT_ID,
    token_use: 'access',
    jti: `jti-${token}`,
    exp: EXPIRES,
  });
}

async function bind(body: Record<string, unknown>): Promise<Response> {
  return await harness.app.request('/access/connector-bindings', {
    method: 'POST',
    headers: { 'content-type': 'application/json', [SIGNED_WITH_IAM]: 'true' },
    body: JSON.stringify(body),
  });
}

beforeEach(async () => {
  harness = buildTestApp();
  harness.verifier.issue(OWNER, { sub: 'user-owner', email: 'owner@example.com' });
  const created = await harness.app.request('/access/subscriptions', {
    method: 'POST',
    headers: { authorization: `Bearer ${OWNER}`, 'content-type': 'application/json' },
    body: '{}',
  });
  subscriptionId = ((await created.json()) as { subscriptionId: string }).subscriptionId;
  harness.verifier.issue('platform-token', {
    sub: 'platform-admin',
    email: 'admin@memorysmith.app',
    groups: ['platform-admin'],
  });
  await harness.app.request(`/access/platform/subscriptions/${subscriptionId}/approve`, {
    method: 'POST',
    headers: { authorization: 'Bearer platform-token', 'content-type': 'application/json' },
    body: JSON.stringify({ status: 'active' }),
  });
  harness.verifier.issue(OWNER, {
    sub: 'user-owner',
    email: 'owner@example.com',
    subscription_id: subscriptionId,
    subscription_status: 'active',
  });
  harness.verifier.issue(MEMBERLESS, { sub: 'user-stranger', email: 'stranger@example.com' });
});

describe('the assistants connected to an account', () => {
  it('are listed for the person, disconnected by them, and reach nothing after', async () => {
    const agent = issue('agent-1');
    expect(
      (
        await bind({
          grant: 'authorization_code',
          accessToken: agent,
          connector: CLAUDE,
          refreshTokenHash: REFRESH,
        })
      ).status,
    ).toBe(204);
    expect((await call('/knowledge/notebooks', agent)).status).toBe(200);

    const listed = (await (await call('/access/connections', OWNER)).json()) as ConnectionListDto;
    expect(listed.connections).toHaveLength(1);
    const [connection] = listed.connections;
    expect(connection).toMatchObject({ clientName: 'Claude', clientId: CLAUDE.clientId });
    const id = connection?.connectionId ?? '';

    // An assistant never disconnects anything: /access is the person's.
    expect((await call(`/access/connections/${id}`, agent, 'DELETE')).status).toBe(412);
    // Nobody else's connection is there to disconnect.
    expect((await call(`/access/connections/${id}`, MEMBERLESS, 'DELETE')).status).toBe(404);
    expect((await call(`/access/connections/${id}`, OWNER, 'DELETE')).status).toBe(204);

    const read = await call('/knowledge/notebooks', agent);
    expect(read.status).toBe(401);
    expect(read.headers.get('www-authenticate')).toContain('invalid_token');
    expect(((await read.json()) as { code: string }).code).toBe(CONNECTION_REVOKED);
    expect((await call('/access/me', agent)).status).toBe(401);

    // The renewal of its tokens is refused, so it cannot outlive the one it holds.
    const renewed = await bind({
      grant: 'refresh_token',
      accessToken: issue('agent-2'),
      refreshTokenHash: REFRESH,
      rotatedRefreshTokenHash: null,
    });
    expect(renewed.status).toBe(412);
    expect(((await renewed.json()) as { details?: { reason?: string } }).details?.reason).toBe(
      CONNECTION_REVOKED,
    );

    expect(
      ((await (await call('/access/connections', OWNER)).json()) as ConnectionListDto).connections,
    ).toEqual([]);

    const timeline = (await (
      await call(`/audit/timeline?from=${encodeURIComponent('2000-01-01T00:00:00.000Z')}`, OWNER)
    ).json()) as TimelinePageDto;
    const disconnected = timeline.lines.find((line) => line.kind === 'ConnectorDisconnected');
    expect(disconnected).toMatchObject({ agent: 'Claude', notebookId: '', you: true });
    const refused = timeline.lines.find((line) => line.kind === 'ConnectorRefused');
    expect(refused?.detail).toMatchObject({ count: 2 });
    expect(timeline.notebooks.every((notebook) => notebook.notebookId !== '')).toBe(true);
  });

  it('leave a person of the interface alone', async () => {
    expect((await call('/knowledge/notebooks', OWNER)).status).toBe(200);
    expect(
      ((await (await call('/access/connections', OWNER)).json()) as ConnectionListDto).connections,
    ).toEqual([]);
  });
});
