/**
 * The assistants connected to a person's account (#695): a sign-in through a
 * connector opens a connection, its tokens are renewed under it, and the
 * person disconnects it. A disconnected connection renews nothing and reaches
 * nothing, and each hour of its refused attempts is counted once.
 */

import { describe, expect, it } from 'vitest';
import {
  AgentIdentity,
  Instant,
  SubscriptionContext,
  SubscriptionId,
  UserId,
  type Result,
} from '@memorysmithapp/kernel';
import { CONNECTION_REVOKED } from '@memorysmithapp/contracts';
import {
  InMemoryAccessDatabase,
  InMemoryConnectorBindingRepository,
} from '../src/adapters/outbound/memory/InMemoryAccess.js';
import {
  BindConnector,
  DisconnectConnection,
  ListConnections,
  RebindConnector,
  RefuseDisconnected,
} from '../src/application/connectors.js';

function unwrap<T>(result: Result<T, { message: string }>): T {
  if (!result.ok) throw new Error(result.error.message);
  return result.value;
}

const PROXY = 'proxy-client';
const NOW = unwrap(Instant.fromISO('2026-12-16T12:10:00.000Z'));
const LATER = unwrap(Instant.fromISO('2026-12-16T12:40:00.000Z'));
const NEXT_HOUR = unwrap(Instant.fromISO('2026-12-16T13:05:00.000Z'));
const EXPIRES = unwrap(Instant.fromISO('2026-12-16T14:00:00.000Z'));
const owner = unwrap(UserId.create('user-owner'));
const somebody = unwrap(UserId.create('user-other'));
const claude = unwrap(
  AgentIdentity.create('https://claude.ai/oauth/mcp-oauth-client-metadata', 'Claude'),
);
const REFRESH = 'a'.repeat(64);
const ROTATED = 'b'.repeat(64);

function repository(): InMemoryConnectorBindingRepository {
  const context = unwrap(
    SubscriptionContext.fromClaims({
      sub: owner.value,
      subscription_id: SubscriptionId.generate().value,
      subscription_status: 'active',
    }),
  );
  return new InMemoryConnectorBindingRepository(context, new InMemoryAccessDatabase());
}

async function connected(bindings: InMemoryConnectorBindingRepository): Promise<string> {
  unwrap(
    await new BindConnector(bindings).execute({
      user: owner,
      tokenId: 'jti-1',
      tokenExpiresAt: EXPIRES,
      agent: claude,
      refreshTokenHash: REFRESH,
      now: NOW,
    }),
  );
  const [connection] = await new ListConnections(bindings).execute(owner);
  return connection?.connectionId ?? '';
}

const refuse = (bindings: InMemoryConnectorBindingRepository, tokenId: string, now: Instant) =>
  new RefuseDisconnected(bindings, PROXY).execute({
    user: owner,
    credential: { clientId: PROXY, tokenId },
    path: '/knowledge/notebooks',
    now,
  });

describe('a connection', () => {
  it('is opened by a sign-in through a connector, and listed for the person alone', async () => {
    const bindings = repository();
    const id = await connected(bindings);
    const [connection] = await new ListConnections(bindings).execute(owner);
    expect(connection).toMatchObject({
      connectionId: id,
      revokedAt: null,
      unexpectedAddresses: null,
    });
    expect(connection?.agent.clientName).toBe('Claude');
    expect(await new ListConnections(bindings).execute(somebody)).toEqual([]);
  });

  it('keeps the addresses it was allowed at when no known assistant has them (RN-AGT-090)', async () => {
    const bindings = repository();
    const agent = unwrap(AgentIdentity.create('https://agent.example/client.json', 'Helper'));
    unwrap(
      await new BindConnector(bindings).execute({
        user: owner,
        tokenId: 'jti-1',
        tokenExpiresAt: EXPIRES,
        agent,
        refreshTokenHash: REFRESH,
        unexpectedAddresses: { publishedAt: 'agent.example', sentTo: 'http://127.0.0.1:8787' },
        now: NOW,
      }),
    );
    unwrap(
      await new RebindConnector(bindings).execute({
        user: owner,
        tokenId: 'jti-2',
        tokenExpiresAt: EXPIRES,
        refreshTokenHash: REFRESH,
        rotatedRefreshTokenHash: null,
        now: LATER,
      }),
    );
    const [connection] = await new ListConnections(bindings).execute(owner);
    expect(connection?.unexpectedAddresses).toEqual({
      publishedAt: 'agent.example',
      sentTo: 'http://127.0.0.1:8787',
    });
  });

  it('is renewed under the same identifier, and says when it was last used', async () => {
    const bindings = repository();
    const id = await connected(bindings);
    unwrap(
      await new RebindConnector(bindings).execute({
        user: owner,
        tokenId: 'jti-2',
        tokenExpiresAt: EXPIRES,
        refreshTokenHash: REFRESH,
        rotatedRefreshTokenHash: ROTATED,
        now: LATER,
      }),
    );
    expect((await bindings.bindingOfAccessToken('jti-2', LATER))?.connectionId).toBe(id);
    expect((await bindings.bindingOfRefreshToken(ROTATED, LATER))?.connectionId).toBe(id);
    const [connection] = await new ListConnections(bindings).execute(owner);
    expect(connection?.lastUsedAt.toISOString()).toBe(LATER.toISOString());
  });

  it('is opened on the first renewal of a token bound before connections existed', async () => {
    const bindings = repository();
    await bindings.bindRefreshToken(REFRESH, claude, EXPIRES, null);
    unwrap(
      await new RebindConnector(bindings).execute({
        user: owner,
        tokenId: 'jti-2',
        tokenExpiresAt: EXPIRES,
        refreshTokenHash: REFRESH,
        rotatedRefreshTokenHash: null,
        now: NOW,
      }),
    );
    const [connection] = await new ListConnections(bindings).execute(owner);
    expect(connection?.agent.clientName).toBe('Claude');
    expect((await bindings.bindingOfRefreshToken(REFRESH, NOW))?.connectionId).toBe(
      connection?.connectionId,
    );
  });
});

describe('a disconnected connection', () => {
  it('is disconnected by the person, and by nobody else', async () => {
    const bindings = repository();
    const id = await connected(bindings);
    const foreign = await new DisconnectConnection(bindings).execute({
      user: somebody,
      connectionId: id,
      now: LATER,
    });
    expect(foreign.ok).toBe(false);
    unwrap(
      await new DisconnectConnection(bindings).execute({
        user: owner,
        connectionId: id,
        now: LATER,
      }),
    );
    expect(await new ListConnections(bindings).execute(owner)).toEqual([]);
    const again = await new DisconnectConnection(bindings).execute({
      user: owner,
      connectionId: id,
      now: LATER,
    });
    expect(again.ok).toBe(false);
  });

  it('renews nothing', async () => {
    const bindings = repository();
    const id = await connected(bindings);
    unwrap(
      await new DisconnectConnection(bindings).execute({
        user: owner,
        connectionId: id,
        now: LATER,
      }),
    );
    const renewed = await new RebindConnector(bindings).execute({
      user: owner,
      tokenId: 'jti-2',
      tokenExpiresAt: EXPIRES,
      refreshTokenHash: REFRESH,
      rotatedRefreshTokenHash: null,
      now: LATER,
    });
    expect(renewed.ok).toBe(false);
    if (!renewed.ok) expect(renewed.error.details).toEqual({ reason: CONNECTION_REVOKED });
    expect(await bindings.bindingOfAccessToken('jti-2', LATER)).toBeNull();
  });

  it('reaches nothing, and each hour of its attempts is counted once', async () => {
    const bindings = repository();
    const id = await connected(bindings);
    expect(await refuse(bindings, 'jti-1', NOW)).toBeNull();
    unwrap(
      await new DisconnectConnection(bindings).execute({ user: owner, connectionId: id, now: NOW }),
    );
    expect((await refuse(bindings, 'jti-1', LATER))?.details).toEqual({
      reason: CONNECTION_REVOKED,
    });
    await refuse(bindings, 'jti-1', LATER);
    await refuse(bindings, 'jti-1', NEXT_HOUR);
    const hours = await bindings.refusalsOf(owner.value, null, null);
    expect(hours.map((each) => each.count).sort()).toEqual([1, 2]);
    expect(hours[0]?.lastPath).toBe('/knowledge/notebooks');
  });

  it('leaves the interface and a token bound before connections existed alone', async () => {
    const bindings = repository();
    await bindings.bindAccessToken('jti-old', claude, EXPIRES, null);
    expect(await refuse(bindings, 'jti-old', NOW)).toBeNull();
    expect(
      await new RefuseDisconnected(bindings, PROXY).execute({
        user: owner,
        credential: { clientId: 'web-client', tokenId: 'jti-web' },
        path: '/knowledge/notebooks',
        now: NOW,
      }),
    ).toBeNull();
  });
});
