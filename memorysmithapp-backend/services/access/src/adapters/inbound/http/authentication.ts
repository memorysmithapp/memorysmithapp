/**
 * Authentication middleware: where the token becomes a SubscriptionContext,
 * and the only place in the whole backend where that conversion happens
 * (INV-01, RN-SUB-002).
 *
 * Two shapes of session come out of here:
 *
 *  - a business session, with a subscription_id claim, which yields a context;
 *  - a PLATFORM session, which carries no such claim and therefore yields
 *    NULL. Under it, no subscription-scoped repository is constructible, so no
 *    workspace, notebook or note can be reached. The impossibility is the
 *    guarantee; a role check would not be (INV-12, RN-SUB-016).
 */

import { createRemoteJWKSet, jwtVerify, type JWTPayload } from 'jose';
import {
  DomainError,
  SubscriptionContext,
  UserId,
  type Result,
  type TokenClaims,
} from '@memorysmithapp/kernel';
import { Email } from '../../../domain/values.js';
import type { UserProfile } from '../../../domain/ports/index.js';
import type { TokenCredential } from '../../../application/connectors.js';

export interface VerifiedToken extends TokenClaims {
  readonly email?: string | undefined;
  readonly name?: string | undefined;
  readonly groups?: readonly string[] | undefined;
  /** The identifier of this very token, which a connector binding is keyed by. */
  readonly jti?: string | undefined;
  /** When the token expires, in epoch seconds. */
  readonly exp?: number | undefined;
  /** `access` or `id`: only an access token is ever bound to a connector. */
  readonly token_use?: string | undefined;
}

/** The port; the Cognito implementation lives below. */
export interface TokenVerifier {
  verify(token: string): Promise<VerifiedToken | null>;
}

export interface AuthenticatedSession {
  readonly profile: UserProfile;
  /** Null for a platform session, which carries no subscription (8.4). */
  readonly context: SubscriptionContext | null;
  /** The app client and the identifier of the token, which name its connector (13.3). */
  readonly credential: TokenCredential;
}

const PLATFORM_ADMIN_GROUP = 'platform-admin';

export async function authenticate(
  verifier: TokenVerifier,
  authorizationHeader: string | undefined,
): Promise<Result<AuthenticatedSession, DomainError>> {
  const token = authorizationHeader?.replace(/^Bearer\s+/i, '').trim();
  if (!token) {
    return { ok: false, error: DomainError.forbidden('Missing bearer token') };
  }
  const verified = await verifier.verify(token);
  if (!verified) {
    return { ok: false, error: DomainError.forbidden('Invalid bearer token') };
  }

  const userId = UserId.create(verified.sub);
  if (!userId.ok) return userId;
  const email = Email.create(verified.email ?? `${verified.sub}@users.memorysmith.app`);
  if (!email.ok) return email;

  const profile: UserProfile = {
    userId: userId.value,
    email: email.value,
    name: verified.name ?? email.value.value,
    isPlatformAdmin: (verified.groups ?? []).includes(PLATFORM_ADMIN_GROUP),
  };

  const credential: TokenCredential = {
    clientId: verified.client_id ?? null,
    tokenId: verified.jti ?? null,
  };

  if (!verified.subscription_id) {
    // Platform session, or a user who has not been approved yet.
    return { ok: true, value: { profile, context: null, credential } };
  }

  const context = SubscriptionContext.fromClaims(verified);
  if (!context.ok) return context;
  return { ok: true, value: { profile, context: context.value, credential } };
}

/**
 * Verifies a Cognito access token against the JWKS of the user pool. The
 * subscription_id and subscription_status claims are injected by the
 * pre-token-generation trigger (INV-02), so they arrive already signed.
 *
 * Only an access token of one of the pool's own app clients opens a session.
 * An ID token is signed by the same pool and carries the same subscription,
 * but names no app client, so it would act as the person in the interface
 * whoever holds it: the connector hands one to every assistant it connects.
 */
export class CognitoTokenVerifier implements TokenVerifier {
  private readonly jwks: ReturnType<typeof createRemoteJWKSet>;
  private readonly clients: ReadonlySet<string>;

  constructor(
    private readonly issuer: string,
    clients: readonly string[],
  ) {
    this.jwks = createRemoteJWKSet(new URL(`${issuer}/.well-known/jwks.json`));
    this.clients = new Set(clients);
  }

  async verify(token: string): Promise<VerifiedToken | null> {
    try {
      const { payload } = await jwtVerify(token, this.jwks, { issuer: this.issuer });
      if (typeof payload.sub !== 'string') return null;
      if (payload['token_use'] !== 'access') return null;
      const client = payload['client_id'];
      if (typeof client !== 'string' || !this.clients.has(client)) return null;
      return fromPayload(payload);
    } catch {
      return null;
    }
  }
}

function fromPayload(payload: JWTPayload): VerifiedToken {
  const groups = payload['cognito:groups'];
  return {
    sub: String(payload.sub),
    subscription_id:
      typeof payload['subscription_id'] === 'string' ? payload['subscription_id'] : undefined,
    subscription_status:
      typeof payload['subscription_status'] === 'string'
        ? payload['subscription_status']
        : undefined,
    client_id: typeof payload['client_id'] === 'string' ? payload['client_id'] : undefined,
    email: typeof payload['email'] === 'string' ? payload['email'] : undefined,
    name: typeof payload['name'] === 'string' ? payload['name'] : undefined,
    groups: Array.isArray(groups) ? groups.map(String) : undefined,
    jti: typeof payload.jti === 'string' ? payload.jti : undefined,
    exp: typeof payload.exp === 'number' ? payload.exp : undefined,
    token_use: typeof payload['token_use'] === 'string' ? payload['token_use'] : undefined,
  };
}
