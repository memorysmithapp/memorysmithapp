/**
 * The connector behind a token of the connector proxy (INV-07, ADR-009,
 * RN-AGT-001).
 *
 * Every token the proxy hands out is issued by Cognito to the proxy's own app
 * client, so nothing inside it says which connector asked for it, and Cognito
 * lets no trigger add that. The proxy is the one party that sees the connector
 * and the token together, at `/token`, and it records the pair through
 * BindConnector and RebindConnector. The core asks ResolveAuthorship on every
 * request that may write. The identity of the agent therefore comes from a
 * record the proxy wrote, and never from the shape of a string in the token.
 */

import {
  Authorship,
  DomainError,
  err,
  Instant,
  ok,
  type AgentIdentity,
  type Result,
  type UserId,
  ulid,
} from '@memorysmithapp/kernel';
import type {
  Connection,
  ConnectorBindingRepository,
  UnexpectedAddresses,
} from '../domain/ports/index.js';
import { ACCESS_LIMITS } from '../domain/values.js';

/** What a session presents: the app client of its token, and the token itself. */
export interface TokenCredential {
  /** The app client the token was issued to, or null when the token names none. */
  readonly clientId: string | null;
  /** The `jti` of the token, which a binding is keyed by. */
  readonly tokenId: string | null;
}

/**
 * Why a write through an unidentified connector is refused, in words the
 * connector can act on. Recording the write as the person's alone is the defect
 * this exists to end, and recording it as an unknown agent would leave an
 * incomplete record in a trail nothing can correct: a refused write costs one
 * reconnection.
 */
export const UNIDENTIFIED_CONNECTOR =
  'This connection does not record which connector it is, so a write through it could not ' +
  'say who wrote. Nothing was written. Disconnect the connector and connect it again; reading ' +
  'keeps working in the meantime.';

const ALREADY_BOUND = 'This token is already bound to a connector';

async function agentBehind(
  bindings: ConnectorBindingRepository | null,
  connectorClientId: string,
  credential: TokenCredential,
  now: Instant,
): Promise<AgentIdentity | null> {
  if (!bindings || credential.clientId !== connectorClientId || !credential.tokenId) return null;
  return bindings.agentOfAccessToken(credential.tokenId, now);
}

/**
 * The proxy records the connector a token was just issued to. A sign-in through
 * a connector opens a connection of the person (#695): its tokens are renewed
 * under it, and disconnecting it ends them all.
 */
export class BindConnector {
  constructor(
    private readonly bindings: ConnectorBindingRepository,
    /** The refresh token validity of the installation's app clients (`SESSION_DAYS`, #707). */
    private readonly refreshTokenDays: number = ACCESS_LIMITS.connectorRefreshTokenDays,
  ) {}

  async execute(input: {
    user: UserId;
    tokenId: string;
    tokenExpiresAt: Instant;
    agent: AgentIdentity;
    refreshTokenHash: string | null;
    /** Where the person allowed it, when no known assistant is there (RN-AGT-090). */
    unexpectedAddresses?: UnexpectedAddresses | null;
    now?: Instant;
  }): Promise<Result<void, DomainError>> {
    const now = input.now ?? Instant.now();
    const connectionId = ulid(now.toEpochSeconds() * 1000);
    const recorded = await this.bindings.bindAccessToken(
      input.tokenId,
      input.agent,
      input.tokenExpiresAt,
      connectionId,
    );
    if (!recorded) return err(DomainError.conflict(ALREADY_BOUND));

    await this.bindings.openConnection({
      connectionId,
      userId: input.user.value,
      agent: input.agent,
      connectedAt: now,
      lastUsedAt: now,
      revokedAt: null,
      unexpectedAddresses: input.unexpectedAddresses ?? null,
    });
    if (input.refreshTokenHash) {
      await this.bindings.bindRefreshToken(
        input.refreshTokenHash,
        input.agent,
        now.plusDays(this.refreshTokenDays),
        connectionId,
      );
    }
    return ok();
  }
}

/** Why a connection the person disconnected renews and reaches nothing (#695). */
/** The reason a refusal of a disconnected connection carries: `CONNECTION_REVOKED` of the contracts. */
const CONNECTION_REVOKED = 'CONNECTION_REVOKED';

export const DISCONNECTED =
  'The person disconnected this assistant from MemorySmith. Nothing was done. Ask them to ' +
  'connect it again if they want it back.';

/**
 * A refreshed token is bound to the connector of the refresh token that renewed
 * it. The connector is never taken from the request: presenting a refresh token
 * gets exactly the connector it was issued to, or none. A connection the person
 * disconnected renews nothing (#695), and a token bound before connections
 * existed gets one on its first renewal.
 */
export class RebindConnector {
  constructor(
    private readonly bindings: ConnectorBindingRepository,
    private readonly refreshTokenDays: number = ACCESS_LIMITS.connectorRefreshTokenDays,
  ) {}

  async execute(input: {
    user: UserId;
    tokenId: string;
    tokenExpiresAt: Instant;
    refreshTokenHash: string;
    rotatedRefreshTokenHash: string | null;
    now?: Instant;
  }): Promise<Result<void, DomainError>> {
    const now = input.now ?? Instant.now();
    const binding = await this.bindings.bindingOfRefreshToken(input.refreshTokenHash, now);
    if (!binding) return err(DomainError.notFound('No connector is bound to this refresh token'));
    const agent = binding.agent;

    const found = binding.connectionId
      ? await this.bindings.connection(input.user.value, binding.connectionId)
      : null;
    if (found?.revokedAt) {
      return err(DomainError.preconditionFailed(DISCONNECTED, { reason: CONNECTION_REVOKED }));
    }
    const connectionId = binding.connectionId ?? ulid(now.toEpochSeconds() * 1000);
    if (found) {
      await this.bindings.touchConnection(input.user.value, connectionId, now);
    } else {
      await this.bindings.openConnection({
        connectionId,
        userId: input.user.value,
        agent,
        connectedAt: now,
        lastUsedAt: now,
        revokedAt: null,
        // A token bound before connections existed was allowed before the
        // list of known assistants, so nothing is known of its addresses.
        unexpectedAddresses: null,
      });
    }

    const recorded = await this.bindings.bindAccessToken(
      input.tokenId,
      agent,
      input.tokenExpiresAt,
      connectionId,
    );
    if (!recorded) return err(DomainError.conflict(ALREADY_BOUND));

    // With rotation, the next refresh presents the new token, so the binding
    // follows it. Without rotation there is nothing to follow, but a binding
    // that had no connection learns the one it now has.
    const next =
      input.rotatedRefreshTokenHash ?? (binding.connectionId ? null : input.refreshTokenHash);
    if (next) {
      await this.bindings.bindRefreshToken(
        next,
        agent,
        now.plusDays(this.refreshTokenDays),
        connectionId,
      );
    }
    return ok();
  }
}

/**
 * The connector a session acts through. A session that is not a connector's,
 * or whose connector was never recorded, answers NOT_FOUND, so `whoami` says the
 * connector is unidentified instead of naming it by something else the token
 * carries.
 */
export class ConnectorOfSession {
  constructor(
    private readonly bindings: ConnectorBindingRepository | null,
    private readonly connectorClientId: string,
  ) {}

  async execute(
    credential: TokenCredential,
    now: Instant = Instant.now(),
  ): Promise<Result<AgentIdentity, DomainError>> {
    const agent = await agentBehind(this.bindings, this.connectorClientId, credential, now);
    return agent
      ? ok(agent)
      : err(DomainError.notFound('This session is not bound to a connector'));
  }
}

/**
 * Who a write of this session is by. A token of any other app client is a person
 * writing through the interface, and its authorship carries no agent. A token of
 * the connector proxy carries the connector it was bound to, and without a
 * binding the write is refused rather than recorded incomplete.
 */
export class ResolveAuthorship {
  constructor(
    private readonly bindings: ConnectorBindingRepository,
    private readonly connectorClientId: string,
  ) {}

  async execute(input: {
    user: UserId;
    credential: TokenCredential;
    now?: Instant;
  }): Promise<Result<Authorship, DomainError>> {
    const now = input.now ?? Instant.now();
    if (input.credential.clientId !== this.connectorClientId) {
      return ok(Authorship.byHuman(input.user, now));
    }
    const agent = await agentBehind(this.bindings, this.connectorClientId, input.credential, now);
    return agent
      ? ok(Authorship.byAgent(input.user, agent, now))
      : err(DomainError.preconditionFailed(UNIDENTIFIED_CONNECTOR));
  }
}

/** The assistants connected to the person's account, newest first (#695). */
export class ListConnections {
  /** Null for a session with no subscription, which has no connection. */
  constructor(private readonly bindings: ConnectorBindingRepository | null) {}

  async execute(user: UserId): Promise<Connection[]> {
    if (!this.bindings) return [];
    return (await this.bindings.connectionsOf(user.value))
      .filter((connection) => !connection.revokedAt)
      .sort((left, right) => (left.connectedAt.isBefore(right.connectedAt) ? 1 : -1));
  }
}

/**
 * The person disconnects one of their assistants (#695): from then on the
 * proxy renews none of its tokens and the core answers none of its requests.
 * Only the person disconnects their own; any other connection is not found.
 */
export class DisconnectConnection {
  constructor(private readonly bindings: ConnectorBindingRepository | null) {}

  async execute(input: {
    user: UserId;
    connectionId: string;
    now?: Instant;
  }): Promise<Result<void, DomainError>> {
    if (!this.bindings) return err(DomainError.notFound('Connection not found'));
    const revoked = await this.bindings.revokeConnection(
      input.user.value,
      input.connectionId,
      input.now ?? Instant.now(),
    );
    return revoked ? ok() : err(DomainError.notFound('Connection not found'));
  }
}

/**
 * Whether a request of a connector's token comes through a connection the
 * person disconnected, recording the attempt when it does (#695). A token of
 * any other client, and one bound before connections existed, passes.
 */
export class RefuseDisconnected {
  constructor(
    private readonly bindings: ConnectorBindingRepository,
    private readonly connectorClientId: string,
  ) {}

  async execute(input: {
    user: UserId;
    credential: TokenCredential;
    path: string;
    now?: Instant;
  }): Promise<DomainError | null> {
    const now = input.now ?? Instant.now();
    if (input.credential.clientId !== this.connectorClientId || !input.credential.tokenId) {
      return null;
    }
    const binding = await this.bindings.bindingOfAccessToken(input.credential.tokenId, now);
    if (!binding?.connectionId) return null;
    const connection = await this.bindings.connection(input.user.value, binding.connectionId);
    if (!connection?.revokedAt) return null;
    await this.bindings.recordRefusal(connection, now, input.path);
    return DomainError.preconditionFailed(DISCONNECTED, { reason: CONNECTION_REVOKED });
  }
}
