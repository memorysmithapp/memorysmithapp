/**
 * HTTP surface of svc-agent for the CIMD spike (ADR-009):
 *
 *   GET  /.well-known/oauth-protected-resource      item 1 (also with /mcp suffix)
 *   GET  /.well-known/oauth-authorization-server    items 2 and 5
 *   GET  /authorize                                 item 3 (CIMD validation + Cognito leg)
 *   GET  /callback                                  item 3 (Cognito returns, the person is asked)
 *   POST /callback                                  item 3 (the person's answer, client leg resumes)
 *   POST /token                                     item 4 (JWT unaltered, connector bound to it)
 *   POST /mcp                                       401 discovery + authenticated MCP round-trip
 *   GET  /clients/{name}.json                       a CIMD document hosted for a client (#665)
 */

import { randomBytes } from 'node:crypto';
import { Hono } from 'hono';
import { type AgentConfig } from './config.js';
import { resolveClientMetadata } from './cimd.js';
import {
  decodeState,
  encodeState,
  flowOf,
  openConsent,
  sealCode,
  sealConsent,
  unsealCode,
} from './state.js';
import {
  consentLocaleOf,
  consentPageHeaders,
  isAgreement,
  renderConsentPage,
  shownAddress,
} from './consent.js';
import { authorizationServerMetadata, protectedResourceMetadata } from './oauth.js';
import {
  HOSTED_CLIENTS_PATH,
  hostedClientDocument,
  hostedClientDocuments,
} from './hosted-clients.js';
import type { SecretResolver } from './secrets.js';
import { verifyAccessToken } from './auth.js';
import { handleMcpRequest } from './mcp.js';
import type { McpToolAdapter } from './mcp/tools.js';
import { ConnectionRevoked, type ConnectorBinder } from './connector-binding.js';
import { DEPLOYMENT_HEADERS, knownAssistantOf, type Deployment } from '@memorysmithapp/contracts';
import { PRODUCTION_DEFAULT } from './mcp/environment.js';
import { annotate, errorFieldsOf } from '@memorysmithapp/observability';
import { operationErrorHandler, operationLog } from '@memorysmithapp/observability/hono';

/** The longest connector name an authorship keeps. */
const CLIENT_NAME_LIMIT = 200;

interface IssuedTokens {
  readonly accessToken: string;
  readonly refreshToken: string | null;
}

/** The tokens of a successful Cognito answer, read and never rewritten. */
function issuedTokens(body: string): IssuedTokens | null {
  try {
    const parsed = JSON.parse(body) as Record<string, unknown>;
    if (typeof parsed['access_token'] !== 'string') return null;
    return {
      accessToken: parsed['access_token'],
      refreshToken: typeof parsed['refresh_token'] === 'string' ? parsed['refresh_token'] : null,
    };
  } catch {
    return null;
  }
}

/**
 * Builds the HTTP surface.
 *
 * The state HMAC key arrives as a resolver rather than a value: it is read from
 * Secrets Manager at request time, so it never sits in the function's
 * environment. Every parameter is required, and the Lambda entrypoint is the
 * only place that wires the real adapters.
 */
/**
 * Where the first leg sends the browser: the sign-in of the pool, under the
 * one client of the proxy, carrying the state that names the connector. On an
 * installation that signs in only through the organization's provider, it
 * goes straight there (#395).
 */
export function upstreamAuthorize(
  config: Pick<
    AgentConfig,
    'cognitoDomain' | 'proxyClientId' | 'publicOrigin' | 'identityProvider'
  >,
  state: string,
  codeChallenge: string,
): string {
  const upstream = new URL(`${config.cognitoDomain}/oauth2/authorize`);
  upstream.searchParams.set('response_type', 'code');
  upstream.searchParams.set('client_id', config.proxyClientId);
  upstream.searchParams.set('redirect_uri', `${config.publicOrigin}/callback`);
  upstream.searchParams.set('scope', 'openid email profile');
  upstream.searchParams.set('state', state);
  upstream.searchParams.set('code_challenge', codeChallenge);
  upstream.searchParams.set('code_challenge_method', 'S256');
  if (config.identityProvider) {
    upstream.searchParams.set('identity_provider', config.identityProvider);
  }
  return upstream.toString();
}

/**
 * Revokes refresh tokens at Cognito, through the public endpoint every app
 * client may call (#695). A failure leaves nothing open: Access refuses every
 * renewal of a disconnected connection anyway.
 */
async function revokeRefreshTokens(
  config: { readonly cognitoDomain: string; readonly proxyClientId: string },
  tokens: readonly string[],
): Promise<void> {
  await Promise.all(
    [...new Set(tokens)].map((token) =>
      fetch(`${config.cognitoDomain}/oauth2/revoke`, {
        method: 'POST',
        headers: { 'content-type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({ token, client_id: config.proxyClientId }).toString(),
      }).catch(() => undefined),
    ),
  );
}

export function createApp(
  config: AgentConfig,
  resolveStateSecret: SecretResolver,
  tools: McpToolAdapter,
  binder: ConnectorBinder,
  deployment: Deployment = PRODUCTION_DEFAULT,
): Hono {
  const app = new Hono();

  /**
   * One line per request, written when its answer is known. A
   * tool call is named by its tool, and its id is the one the gateway gave the
   * request, which the call to the core carries on.
   */
  app.use('*', operationLog({ channel: 'mcp' }));
  app.onError(operationErrorHandler);

  /**
   * Every response says what answered it, the OAuth challenge included: it is
   * the one answer of this host a smoke can read without signing in, and after
   * a deploy the version on the wire is the proof that the new artefact is the
   * one serving.
   */
  app.use('*', async (c, next) => {
    await next();
    c.res.headers.set(DEPLOYMENT_HEADERS.environment, deployment.environment);
    c.res.headers.set(DEPLOYMENT_HEADERS.version, deployment.version);
  });
  const challenge = `Bearer resource_metadata="${config.publicOrigin}/.well-known/oauth-protected-resource"`;

  // ---- Discovery (items 1 and 2) -------------------------------------------

  const prm = (c: { json: (o: Record<string, unknown>) => Response }) =>
    c.json(protectedResourceMetadata(config));
  app.get('/.well-known/oauth-protected-resource', (c) => prm(c));
  app.get('/.well-known/oauth-protected-resource/mcp', (c) => prm(c));
  app.get('/.well-known/oauth-authorization-server', (c) =>
    c.json(authorizationServerMetadata(config)),
  );

  // ---- Client documents this host publishes (#665) -------------------------

  /**
   * The Client ID of a client that publishes no document of its own is the URL
   * of the one served here, so every environment has its own.
   */
  app.get(`${HOSTED_CLIENTS_PATH}/:file`, (c) => {
    const file = c.req.param('file');
    const document = file.endsWith('.json')
      ? hostedClientDocument(config.publicOrigin, file.slice(0, -'.json'.length))
      : undefined;
    if (!document) return c.json({ error: 'not_found' }, 404);
    c.header('cache-control', 'public, max-age=3600');
    return c.json(document);
  });
  const hosted = hostedClientDocuments(config.publicOrigin);
  /** Where Muse's document is published, the one this host serves for it (#708). */
  const connectorHost = new URL(config.publicOrigin).host;

  // ---- Authorization endpoint (item 3) -------------------------------------

  app.get('/authorize', async (c) => {
    const q = c.req.query();
    const clientId = q['client_id'];
    const redirectUri = q['redirect_uri'];
    const codeChallenge = q['code_challenge'];

    if (q['response_type'] !== 'code') {
      return c.json({ error: 'unsupported_response_type' }, 400);
    }
    if (!clientId || !redirectUri) {
      return c.json(
        { error: 'invalid_request', error_description: 'client_id and redirect_uri are required' },
        400,
      );
    }
    if (!codeChallenge || (q['code_challenge_method'] ?? 'S256') !== 'S256') {
      return c.json(
        { error: 'invalid_request', error_description: 'PKCE with S256 is required' },
        400,
      );
    }

    const metadata = await resolveClientMetadata(clientId, redirectUri, { hosted });
    if (!metadata.ok) {
      return c.json(
        {
          error: 'invalid_client',
          error_description: `${metadata.error.code}: ${metadata.error.detail}`,
        },
        400,
      );
    }

    const clientName = metadata.document.client_name;
    const state = encodeState(
      {
        clientId,
        // Kept to the end of the flow, where it names the connector the token
        // is bound to. The document is not fetched again at /token.
        ...(clientName ? { clientName } : {}),
        redirectUri,
        clientState: q['state'],
        issuedAt: Date.now(),
      },
      await resolveStateSecret(),
    );

    return c.redirect(upstreamAuthorize(config, state, codeChallenge), 302);
  });

  // ---- Callback from Cognito (item 3, second leg) --------------------------

  /**
   * Cognito returns here, and the person is asked before anything travels on
   * (RN-AGT-088). The page names the client and, in prominence, the
   * hosts it is published at and its access is sent to. What the client gets
   * back waits in the signed consent the page posts here. A refusal of Cognito
   * goes back to the client as it came: it carries nothing to hand.
   */
  app.get('/callback', async (c) => {
    const q = c.req.query();
    const encoded = q['state'];
    if (!encoded)
      return c.json({ error: 'invalid_request', error_description: 'Missing state' }, 400);
    const secret = await resolveStateSecret();
    const state = decodeState(encoded, secret);
    if (!state)
      return c.json(
        { error: 'invalid_request', error_description: 'Invalid or expired state' },
        400,
      );

    if (q['error']) {
      const target = new URL(state.redirectUri);
      target.searchParams.set('error', q['error']);
      if (q['error_description'])
        target.searchParams.set('error_description', q['error_description']);
      target.searchParams.set('iss', config.publicOrigin);
      if (state.clientState !== undefined) target.searchParams.set('state', state.clientState);
      return c.redirect(target.toString(), 302);
    }
    if (!q['code']) {
      return c.json({ error: 'invalid_request', error_description: 'Missing code' }, 400);
    }

    const consent = sealConsent(
      {
        code: q['code'],
        clientId: state.clientId,
        ...(state.clientName ? { clientName: state.clientName } : {}),
        redirectUri: state.redirectUri,
        ...(state.clientState !== undefined ? { clientState: state.clientState } : {}),
        flow: flowOf(encoded),
        issuedAt: Date.now(),
      },
      secret,
    );
    const nonce = randomBytes(16).toString('base64');
    const page = renderConsentPage({
      locale: consentLocaleOf(c.req.header('accept-language')),
      clientId: state.clientId,
      clientName: state.clientName,
      redirectUri: state.redirectUri,
      known: knownAssistantOf(state.clientId, state.redirectUri, connectorHost),
      state: encoded,
      consent,
      nonce,
    });
    return c.newResponse(page, 200, consentPageHeaders(nonce));
  });

  /**
   * The person's answer. Allowed, the client receives what it always did: not
   * Cognito's code but a sealed one, holding it together with the connector
   * validated at /authorize, which is who /token binds the token to. Denied, it
   * receives `access_denied`. Either way through a 303, the answer to a POST.
   *
   * The answer carries the state of its flow and the consent the page was
   * served with, and the consent names that state: only the page that showed
   * this flow to this person holds both. A browser that names another origin
   * is refused anyway.
   */
  app.post('/callback', async (c) => {
    const origin = c.req.header('origin');
    if (origin !== undefined && origin !== config.publicOrigin) {
      return c.json(
        { error: 'invalid_request', error_description: 'The answer came from another origin' },
        403,
      );
    }
    const form = await c.req.parseBody();
    const decision = form['decision'];
    const encoded = form['state'];
    if (
      typeof encoded !== 'string' ||
      typeof form['consent'] !== 'string' ||
      (decision !== 'allow' && decision !== 'deny')
    ) {
      return c.json(
        { error: 'invalid_request', error_description: 'state, consent and decision are required' },
        400,
      );
    }
    const secret = await resolveStateSecret();
    const state = decodeState(encoded, secret);
    const consent = openConsent(form['consent'], secret);
    if (!state || !consent || consent.flow !== flowOf(encoded)) {
      return c.json(
        { error: 'invalid_request', error_description: 'Invalid or expired consent' },
        400,
      );
    }

    // A client MemorySmith does not know is allowed only with the word the
    // page asked for (RN-AGT-090): the page keeps Allow off without it, and
    // this holds whatever posted the answer.
    const known = knownAssistantOf(consent.clientId, consent.redirectUri, connectorHost);
    if (decision === 'allow' && !known && !isAgreement(form['agreement'])) {
      return c.json(
        {
          error: 'invalid_request',
          error_description:
            'Allowing a client MemorySmith does not know takes the word the page asks for',
        },
        400,
      );
    }

    const target = new URL(consent.redirectUri);
    if (decision === 'allow') {
      target.searchParams.set(
        'code',
        sealCode(
          {
            code: consent.code,
            clientId: consent.clientId,
            ...(consent.clientName ? { clientName: consent.clientName } : {}),
            // The connection says it was allowed at addresses no known
            // assistant has, and which (#708).
            ...(known
              ? {}
              : {
                  unexpectedAddresses: {
                    publishedAt: shownAddress(consent.clientId),
                    sentTo: shownAddress(consent.redirectUri),
                  },
                }),
            // Cognito's code was issued when the page was served, and the
            // sealed one lives no longer than it from then.
            issuedAt: consent.issuedAt,
          },
          secret,
        ),
      );
    } else {
      target.searchParams.set('error', 'access_denied');
      target.searchParams.set('error_description', 'The person denied access');
    }
    target.searchParams.set('iss', config.publicOrigin);
    if (consent.clientState !== undefined) target.searchParams.set('state', consent.clientState);
    c.header('cache-control', 'no-store');
    return c.redirect(target.toString(), 303);
  });

  // ---- Token endpoint (item 4): the JWT unaltered, the connector bound ------

  /**
   * The one place the connector and the token are ever seen together. Cognito
   * issues every token to the proxy's app client and lets nothing add the
   * connector to it, so the proxy records the pair through Access before the
   * client holds the token, and the core reads it on every write (RN-AGT-001).
   *
   * The Cognito response is returned byte for byte, whatever happens to the
   * binding. A token whose binding failed still reads; every write through it is
   * refused until the connector reconnects, which is the price of never
   * recording a write as the person's alone.
   */
  app.post('/token', async (c) => {
    const form = await c.req.parseBody();
    const grantType = form['grant_type'];
    const upstream = new URLSearchParams();
    let bindTo: (tokens: IssuedTokens) => Promise<void>;

    if (grantType === 'authorization_code') {
      if (typeof form['code'] !== 'string' || typeof form['code_verifier'] !== 'string') {
        return c.json(
          { error: 'invalid_request', error_description: 'code and code_verifier are required' },
          400,
        );
      }
      const sealed = unsealCode(form['code'], await resolveStateSecret());
      if (!sealed) {
        return c.json(
          { error: 'invalid_grant', error_description: 'Invalid or expired code' },
          400,
        );
      }
      // A client that validated one identity at /authorize cannot claim another here.
      if (form['client_id'] !== sealed.clientId) {
        return c.json(
          { error: 'invalid_grant', error_description: 'The code was issued to another client' },
          400,
        );
      }
      upstream.set('grant_type', 'authorization_code');
      upstream.set('client_id', config.proxyClientId);
      upstream.set('redirect_uri', `${config.publicOrigin}/callback`);
      upstream.set('code', sealed.code);
      upstream.set('code_verifier', form['code_verifier']);
      bindTo = (tokens) =>
        binder.bind({
          accessToken: tokens.accessToken,
          connector: {
            clientId: sealed.clientId,
            clientName: (sealed.clientName || sealed.clientId).slice(0, CLIENT_NAME_LIMIT),
          },
          refreshToken: tokens.refreshToken,
          ...(sealed.unexpectedAddresses
            ? { unexpectedAddresses: sealed.unexpectedAddresses }
            : {}),
        });
    } else if (grantType === 'refresh_token') {
      const presented = form['refresh_token'];
      if (typeof presented !== 'string') {
        return c.json(
          { error: 'invalid_request', error_description: 'refresh_token is required' },
          400,
        );
      }
      upstream.set('grant_type', 'refresh_token');
      upstream.set('client_id', config.proxyClientId);
      upstream.set('refresh_token', presented);
      bindTo = (tokens) =>
        binder.rebind({
          accessToken: tokens.accessToken,
          refreshToken: presented,
          rotatedRefreshToken:
            tokens.refreshToken && tokens.refreshToken !== presented ? tokens.refreshToken : null,
        });
    } else {
      return c.json({ error: 'unsupported_grant_type' }, 400);
    }

    const response = await fetch(`${config.cognitoDomain}/oauth2/token`, {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: upstream.toString(),
    });
    const body = await response.text();
    const tokens = response.ok ? issuedTokens(body) : null;
    if (tokens) {
      let revoked = false;
      await bindTo(tokens).catch((error: unknown) => {
        if (error instanceof ConnectionRevoked) {
          revoked = true;
          return;
        }
        // The token is answered anyway, and every write through it will be
        // refused until the connector reconnects: the line says the binding
        // failed, which is an error of ours and not of the client.
        annotate({ ...errorFieldsOf(error), outcome: 'error', errorCode: 'CONNECTOR_NOT_BOUND' });
      });
      if (revoked) {
        // The person disconnected this assistant (#695): nothing is handed
        // out, and the refresh tokens Cognito knows are revoked, so the
        // assistant has to be connected again by the person.
        await revokeRefreshTokens(
          config,
          [form['refresh_token'], tokens.refreshToken].filter(
            (token): token is string => typeof token === 'string',
          ),
        );
        annotate({ outcome: 'refused', errorCode: 'CONNECTION_REVOKED' });
        return c.json(
          {
            error: 'invalid_grant',
            error_description: 'The person disconnected this assistant from MemorySmith',
          },
          400,
        );
      }
    }
    return c.newResponse(body, response.status as 200, {
      'content-type': response.headers.get('content-type') ?? 'application/json',
      'cache-control': 'no-store',
    });
  });

  // ---- MCP endpoint (Streamable HTTP, stateless) ---------------------------

  const unauthorized = () =>
    new Response(JSON.stringify({ error: 'unauthorized' }), {
      status: 401,
      headers: { 'content-type': 'application/json', 'www-authenticate': challenge },
    });

  app.on(['GET', 'POST', 'DELETE'], '/mcp', async (c) => {
    const authorization = c.req.header('authorization');
    if (!authorization?.startsWith('Bearer ')) return unauthorized();
    const bearerToken = authorization.slice('Bearer '.length);
    const token = await verifyAccessToken(bearerToken, config);
    if (!token) return unauthorized();
    annotate({
      userId: token.sub,
      ...(token.subscriptionId ? { subscriptionId: token.subscriptionId } : {}),
    });

    if (c.req.method !== 'POST') {
      // Stateless transport: no server-initiated stream, no session to delete.
      return c.newResponse(null, 405, { allow: 'POST' });
    }
    let body: unknown;
    try {
      body = await c.req.json();
    } catch {
      return c.json(
        { jsonrpc: '2.0', id: null, error: { code: -32700, message: 'Parse error' } },
        400,
      );
    }
    const response = await handleMcpRequest(
      body,
      token,
      tools,
      bearerToken,
      deployment,
      config.siteOrigin,
      config.community ?? true,
    );
    if (response === null) return c.newResponse(null, 202);
    return c.json(response);
  });

  app.get('/healthz', (c) => c.json({ ok: true }));
  return app;
}
