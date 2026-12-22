import { afterEach, describe, expect, it, vi } from 'vitest';
import { createApp, upstreamAuthorize } from '../src/app.js';
import type { AgentConfig } from '../src/config.js';
import { ConnectionRevoked, type ConnectorBinder } from '../src/connector-binding.js';
import { McpToolAdapter } from '../src/mcp/tools.js';
import { encodeState } from '../src/state.js';

const config: AgentConfig = {
  publicOrigin: 'https://mcp.memorysmith.app',
  siteOrigin: 'https://memorysmith.app',
  cognitoIssuer: 'https://cognito-idp.us-east-1.amazonaws.com/us-east-1_TEST',
  cognitoDomain: 'https://memorysmith-auth.auth.us-east-1.amazoncognito.com',
  proxyClientId: 'proxy-client-id',
  stateSecretId: 'arn:aws:secretsmanager:us-east-1:000000000000:secret:test',
};

const SECRET = 'test-secret';
const resolveStateSecret = async (): Promise<string> => SECRET;

/** The gateways are never reached here: these cases stop at the OAuth edge. */
const tools = new McpToolAdapter({
  access: {} as never,
  knowledge: {} as never,
  discovery: {} as never,
  audit: {} as never,
  work: {} as never,
});

/** Records what the token endpoint asked Access to bind, and binds nothing. */
function recordingBinder() {
  const calls: Array<{ kind: 'bind' | 'rebind'; input: unknown }> = [];
  const binder: ConnectorBinder = {
    bind: async (input) => {
      calls.push({ kind: 'bind', input });
    },
    rebind: async (input) => {
      calls.push({ kind: 'rebind', input });
    },
  };
  return { calls, binder };
}

const app = createApp(config, resolveStateSecret, tools, recordingBinder().binder);

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('discovery (items 1 and 2 of 13.3)', () => {
  it('answers 401 with the resource_metadata challenge on an unauthenticated /mcp call', async () => {
    const response = await app.request('/mcp', { method: 'POST' });
    expect(response.status).toBe(401);
    expect(response.headers.get('www-authenticate')).toBe(
      'Bearer resource_metadata="https://mcp.memorysmith.app/.well-known/oauth-protected-resource"',
    );
  });

  it('serves Protected Resource Metadata pointing at the proxy as authorization server', async () => {
    const response = await app.request('/.well-known/oauth-protected-resource');
    expect(response.status).toBe(200);
    const body = (await response.json()) as Record<string, unknown>;
    expect(body['resource']).toBe('https://mcp.memorysmith.app/mcp');
    expect(body['authorization_servers']).toEqual(['https://mcp.memorysmith.app']);
  });

  it('serves the same PRM under the path-inserted well-known used by MCP clients', async () => {
    const response = await app.request('/.well-known/oauth-protected-resource/mcp');
    expect(response.status).toBe(200);
    const body = (await response.json()) as Record<string, unknown>;
    expect(body['resource']).toBe('https://mcp.memorysmith.app/mcp');
  });

  it('serves RFC 8414 metadata advertising CIMD, PKCE S256 and no registration endpoint', async () => {
    const response = await app.request('/.well-known/oauth-authorization-server');
    expect(response.status).toBe(200);
    const body = (await response.json()) as Record<string, unknown>;
    expect(body['issuer']).toBe('https://mcp.memorysmith.app');
    expect(body['client_id_metadata_document_supported']).toBe(true);
    expect(body['code_challenge_methods_supported']).toEqual(['S256']);
    expect(body['token_endpoint_auth_methods_supported']).toEqual(['none']);
    expect(body['authorization_endpoint']).toBe('https://mcp.memorysmith.app/authorize');
    expect(body['token_endpoint']).toBe('https://mcp.memorysmith.app/token');
    expect(body).not.toHaveProperty('registration_endpoint');
  });
});

describe('authorize (item 3 of 13.3)', () => {
  it('refuses a request without PKCE', async () => {
    const response = await app.request(
      '/authorize?response_type=code&client_id=https://c.example.com/m.json&redirect_uri=https://a.example.com/cb',
    );
    expect(response.status).toBe(400);
    const body = (await response.json()) as Record<string, unknown>;
    expect(body['error']).toBe('invalid_request');
  });

  it('refuses a non-code response_type', async () => {
    const response = await app.request('/authorize?response_type=token');
    expect(response.status).toBe(400);
  });

  it('refuses a plain http redirect_uri outside loopback without fetching or redirecting', async () => {
    const fetched = vi.fn();
    vi.stubGlobal('fetch', fetched);
    const query = new URLSearchParams({
      response_type: 'code',
      client_id: 'https://c.example.com/m.json',
      redirect_uri: 'http://a.example.com/cb',
      code_challenge: 'x',
      code_challenge_method: 'S256',
    });
    const response = await app.request(`/authorize?${query.toString()}`);
    expect(response.status).toBe(400);
    const body = (await response.json()) as Record<string, unknown>;
    expect(body['error']).toBe('invalid_client');
    expect(String(body['error_description'])).toContain('REDIRECT_URI_NOT_REGISTERED');
    expect(fetched).not.toHaveBeenCalled();
  });

  it('refuses a client_id that is not an HTTPS URL without redirecting', async () => {
    const response = await app.request(
      '/authorize?response_type=code&client_id=plain-id&redirect_uri=https://a.example.com/cb&code_challenge=x&code_challenge_method=S256',
    );
    expect(response.status).toBe(400);
    const body = (await response.json()) as Record<string, unknown>;
    expect(body['error']).toBe('invalid_client');
  });
});

describe('the Client ID a client that publishes no document pastes (#665)', () => {
  const museClientId = 'https://mcp.memorysmith.app/clients/muse-ai.json';
  const museCallback = 'https://agent.meta.ai/api/hatch/oauth/callback';

  it("serves Muse's document at its own URL, the URL being its client_id", async () => {
    const response = await app.request('/clients/muse-ai.json');
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({
      client_id: museClientId,
      client_name: 'Muse',
      redirect_uris: [museCallback],
    });
  });

  it('answers 404 for a client it publishes nothing for', async () => {
    expect((await app.request('/clients/unknown.json')).status).toBe(404);
    expect((await app.request('/clients/muse-ai')).status).toBe(404);
    expect((await app.request('/clients/toString.json')).status).toBe(404);
  });

  it('sends Muse to the sign-in without fetching its own document', async () => {
    const fetched = vi.fn();
    vi.stubGlobal('fetch', fetched);
    const query = new URLSearchParams({
      response_type: 'code',
      client_id: museClientId,
      redirect_uri: museCallback,
      code_challenge: 'E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM',
      code_challenge_method: 'S256',
      state: 'muse',
    });
    const response = await app.request(`/authorize?${query.toString()}`);
    expect(response.status).toBe(302);
    expect(response.headers.get('location')).toMatch(
      /^https:\/\/memorysmith-auth\.auth\.us-east-1\.amazoncognito\.com\/oauth2\/authorize\?/,
    );
    expect(fetched).not.toHaveBeenCalled();
  });

  it('refuses any other redirect_uri for that client_id', async () => {
    const query = new URLSearchParams({
      response_type: 'code',
      client_id: museClientId,
      redirect_uri: 'https://evil.example.com/cb',
      code_challenge: 'x',
      code_challenge_method: 'S256',
    });
    const response = await app.request(`/authorize?${query.toString()}`);
    expect(response.status).toBe(400);
    const body = (await response.json()) as Record<string, unknown>;
    expect(body['error']).toBe('invalid_client');
  });
});

describe('the sign-in the first leg sends the browser to (#395)', () => {
  it("opens the pool's own page, naming no provider, where none is declared", () => {
    const url = new URL(upstreamAuthorize(config, 'sealed', 'challenge'));
    expect(url.origin + url.pathname).toBe(`${config.cognitoDomain}/oauth2/authorize`);
    expect(url.searchParams.get('client_id')).toBe('proxy-client-id');
    expect(url.searchParams.get('state')).toBe('sealed');
    expect(url.searchParams.has('identity_provider')).toBe(false);
  });

  it("goes straight to the organization's provider when it is the only way in", () => {
    const url = new URL(
      upstreamAuthorize({ ...config, identityProvider: 'Acme' }, 'sealed', 'challenge'),
    );
    expect(url.searchParams.get('identity_provider')).toBe('Acme');
  });
});

describe('token (item 4 of 13.3)', () => {
  it('refuses unsupported grant types', async () => {
    const response = await app.request('/token', {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: 'grant_type=client_credentials',
    });
    expect(response.status).toBe(400);
    const body = (await response.json()) as Record<string, unknown>;
    expect(body['error']).toBe('unsupported_grant_type');
  });

  it('requires code and code_verifier for authorization_code', async () => {
    const response = await app.request('/token', {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: 'grant_type=authorization_code',
    });
    expect(response.status).toBe(400);
  });
});

describe('callback (item 3, second leg)', () => {
  it('refuses a callback with a forged state', async () => {
    const response = await app.request('/callback?code=abc&state=forged.state');
    expect(response.status).toBe(400);
  });
});

/** The value of a hidden field of the page asking for consent. */
function fieldOf(page: string, name: string): string {
  const match = new RegExp(`name="${name}" value="([^"]*)"`).exec(page);
  return (match?.[1] ?? '').replace(/&amp;/g, '&');
}

/**
 * The answer the page asking for consent posts, as a browser sends it. The
 * clients of these cases are none MemorySmith knows, so the person typed the
 * word unless a case says otherwise (RN-AGT-090).
 */
function answer(fields: Record<string, string>, origin = config.publicOrigin): RequestInit {
  return {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded', origin },
    body: new URLSearchParams({ agreement: 'AGREE', ...fields }).toString(),
  };
}

/**
 * The code Cognito issues never travels on until the person allows the client, on
 * a page of the connector's own host, every time (RN-AGT-088).
 */
describe('the person allows a connector before its code travels on (RN-AGT-088)', () => {
  const CLIENT = 'https://client.example/metadata.json';
  const REDIRECT = 'https://client.example/callback';

  function stateFor(fields: Partial<Parameters<typeof encodeState>[0]> = {}): string {
    return encodeState(
      {
        clientId: CLIENT,
        clientName: 'Claude',
        redirectUri: REDIRECT,
        clientState: 'xyz',
        issuedAt: Date.now(),
        ...fields,
      },
      SECRET,
    );
  }

  async function pageFor(state: string, language = 'en-US') {
    const response = await app.request(
      `/callback?code=cognito-code&state=${encodeURIComponent(state)}`,
      { headers: { 'accept-language': language } },
    );
    return { response, page: await response.text() };
  }

  it('answers the sign-in with a page, sending nothing to the client', async () => {
    const { response, page } = await pageFor(stateFor());
    expect(response.status).toBe(200);
    expect(response.headers.get('location')).toBeNull();
    expect(response.headers.get('content-type')).toContain('text/html');
    expect(page).toContain('method="post" action="/callback"');
    expect(page).toContain('value="allow"');
    expect(page).toContain('value="deny"');
  });

  it('puts the hosts first, and the name only as what the client claims', async () => {
    const { page } = await pageFor(stateFor());
    expect(page).toContain('<dd data-consent="client-host">client.example</dd>');
    expect(page).toContain('<dd data-consent="redirect-host">client.example</dd>');
    expect(page).toContain('chosen by the application itself');
  });

  it('confirms a known assistant by the name of the list, never by its own (#708)', async () => {
    const { page } = await pageFor(
      stateFor({
        clientId: 'https://claude.ai/oauth/mcp-oauth-client-metadata',
        clientName: 'Totally Claude',
        redirectUri: 'https://claude.ai/api/mcp/auth_callback',
      }),
    );
    expect(page).toContain('data-consent="known"');
    expect(page).not.toContain('data-consent="unexpected"');
    expect(page).toContain('<bdi class="name" data-consent="name">Claude</bdi>');
    expect(page).not.toContain('Totally Claude');
    expect(page).not.toContain('name="agreement"');
  });

  it('recognises Muse by the document this host publishes for it (#708)', async () => {
    const { page } = await pageFor(
      stateFor({
        clientId: `${config.publicOrigin}/clients/muse-ai.json`,
        clientName: 'Muse',
        redirectUri: 'https://agent.meta.ai/api/hatch/oauth/callback',
      }),
    );
    expect(page).toContain('data-consent="known"');
  });

  it('alerts on addresses no known assistant has, and asks for the word (RN-AGT-090)', async () => {
    const english = await pageFor(stateFor());
    expect(english.page).toContain('data-consent="unexpected"');
    expect(english.page).toContain('name="agreement"');
    expect(english.page).toContain('<strong class="word">AGREE</strong>');
    const portuguese = await pageFor(stateFor(), 'pt-BR');
    expect(portuguese.page).toContain('<strong class="word">CONCORDO</strong>');
    // A known assistant sending its access elsewhere is not a match.
    const elsewhere = await pageFor(
      stateFor({
        clientId: 'https://claude.ai/oauth/mcp-oauth-client-metadata',
        redirectUri: 'https://client.example/callback',
      }),
    );
    expect(elsewhere.page).toContain('data-consent="unexpected"');
  });

  it('refuses an allow without the word for a client it does not know, and takes it in either language, any case', async () => {
    const { page } = await pageFor(stateFor());
    const fields = { state: fieldOf(page, 'state'), consent: fieldOf(page, 'consent') };
    for (const agreement of ['', 'agreed', 'SIM']) {
      const refused = await app.request(
        '/callback',
        answer({ ...fields, decision: 'allow', agreement }),
      );
      expect(refused.status).toBe(400);
      expect(refused.headers.get('location')).toBeNull();
    }
    for (const agreement of ['agree', ' Concordo ', 'AGREE']) {
      const allowed = await app.request(
        '/callback',
        answer({ ...fields, decision: 'allow', agreement }),
      );
      expect(allowed.status).toBe(303);
    }
    // Denying never needs it.
    const denied = await app.request(
      '/callback',
      answer({ ...fields, decision: 'deny', agreement: '' }),
    );
    expect(denied.status).toBe(303);
  });

  it('allows a known assistant without the word', async () => {
    const state = stateFor({
      clientId: 'https://chatgpt.com/oauth/client.json',
      redirectUri: 'https://chatgpt.com/connector_platform_oauth_redirect',
    });
    const { page } = await pageFor(state);
    const response = await app.request(
      '/callback',
      answer({
        state: fieldOf(page, 'state'),
        consent: fieldOf(page, 'consent'),
        decision: 'allow',
        agreement: '',
      }),
    );
    expect(response.status).toBe(303);
    expect(new URL(response.headers.get('location') ?? '').searchParams.get('code')).toMatch(/\./);
  });

  it('shows the scheme of an address that is not https', async () => {
    const { page } = await pageFor(stateFor({ redirectUri: 'http://127.0.0.1:53682/callback' }));
    expect(page).toContain(
      '<dd data-consent="redirect-host">http://127.0.0.1:53682 (this computer)</dd>',
    );
    const custom = await pageFor(stateFor({ redirectUri: 'cursor://anysphere.cursor-mcp/oauth' }));
    expect(custom.page).toContain(
      '<dd data-consent="redirect-host">cursor://anysphere.cursor-mcp</dd>',
    );
  });

  it('enables Allow only once the page was acted on, through its one script', async () => {
    const { response, page } = await pageFor(stateFor());
    expect(page).toMatch(/<button[^>]*value="allow"[^>]*disabled/);
    expect(page).not.toMatch(/<button[^>]*value="deny"[^>]*disabled/);
    const nonce = /<script nonce="([^"]+)">/.exec(page)?.[1] ?? '';
    expect(nonce.length).toBeGreaterThan(10);
    const policy = response.headers.get('content-security-policy') ?? '';
    expect(policy).toContain(`script-src 'nonce-${nonce}'`);
    expect(page.match(/<script/g)).toHaveLength(1);
    const again = await pageFor(stateFor());
    expect(/<script nonce="([^"]+)">/.exec(again.page)?.[1]).not.toBe(nonce);
  });

  it('isolates the name the client gives itself from the text around it', async () => {
    const { page } = await pageFor(stateFor({ clientName: 'Cla\u202Eude\u200B\u2066x' }));
    expect(page).toContain('<bdi class="name" data-consent="name">Claudex</bdi>');
  });

  it('escapes the name the client gives itself', async () => {
    const { page } = await pageFor(stateFor({ clientName: '<img src=x onerror=alert(1)>' }));
    expect(page).not.toContain('<img');
    expect(page).toContain('&lt;img src=x onerror=alert(1)&gt;');
  });

  it('speaks the language the browser prefers', async () => {
    const { page } = await pageFor(stateFor(), 'pt-BR,pt;q=0.9');
    expect(page).toContain('<html lang="pt-BR">');
    expect(page).toContain('Permitir');
  });

  it('cannot be framed, loads nothing, is never cached and keeps its address to itself', async () => {
    const { response, page } = await pageFor(stateFor());
    const policy = response.headers.get('content-security-policy') ?? '';
    expect(policy).toContain("default-src 'none'");
    // Its face travels inside it, and nothing else may come from anywhere (#708).
    expect(policy).toContain('font-src data:;');
    expect(policy).not.toContain('img-src');
    expect(page).not.toMatch(/(src|href)="https?:/);
    expect(page).not.toMatch(/url\((?!data:|#)/);
    expect(policy).toContain("frame-ancestors 'none'");
    // No form-action: it would hold every redirect after the answer, and a
    // callback that goes on to another host would never be reached (#686).
    expect(policy).not.toContain('form-action');
    expect(response.headers.get('x-frame-options')).toBe('DENY');
    expect(response.headers.get('cache-control')).toBe('no-store');
    expect(response.headers.get('referrer-policy')).toBe('same-origin');
  });

  it('asks again on every sign-in, remembering no approval', async () => {
    const state = stateFor();
    const first = await pageFor(state);
    await app.request(
      '/callback',
      answer({ state, consent: fieldOf(first.page, 'consent'), decision: 'allow' }),
    );
    const second = await pageFor(stateFor());
    expect(second.response.status).toBe(200);
    expect(second.response.headers.get('location')).toBeNull();
  });

  it('sends the client a sealed code, its state and the issuer once the person allows', async () => {
    const { page } = await pageFor(stateFor());
    const response = await app.request(
      '/callback',
      answer({
        state: fieldOf(page, 'state'),
        consent: fieldOf(page, 'consent'),
        decision: 'allow',
      }),
    );
    expect(response.status).toBe(303);
    expect(response.headers.get('cache-control')).toBe('no-store');
    const target = new URL(response.headers.get('location') ?? '');
    expect(`${target.origin}${target.pathname}`).toBe(REDIRECT);
    expect(target.searchParams.get('code')).not.toBe('cognito-code');
    expect(target.searchParams.get('code')).toMatch(/\./);
    expect(target.searchParams.get('state')).toBe('xyz');
    expect(target.searchParams.get('iss')).toBe(config.publicOrigin);
  });

  it('sends access_denied and no code when the person denies', async () => {
    const { page } = await pageFor(stateFor());
    const response = await app.request(
      '/callback',
      answer({
        state: fieldOf(page, 'state'),
        consent: fieldOf(page, 'consent'),
        decision: 'deny',
      }),
    );
    expect(response.status).toBe(303);
    const target = new URL(response.headers.get('location') ?? '');
    expect(target.searchParams.get('error')).toBe('access_denied');
    expect(target.searchParams.get('code')).toBeNull();
    expect(target.searchParams.get('state')).toBe('xyz');
  });

  it('refuses a consent brought back with the state of another flow', async () => {
    const { page } = await pageFor(stateFor());
    const response = await app.request(
      '/callback',
      answer({
        state: stateFor({ clientState: 'another flow' }),
        consent: fieldOf(page, 'consent'),
        decision: 'allow',
      }),
    );
    expect(response.status).toBe(400);
    expect(response.headers.get('location')).toBeNull();
  });

  it('refuses an answer without its consent, or with one the proxy did not sign', async () => {
    const state = stateFor();
    const answers: Array<Record<string, string>> = [
      { state, decision: 'allow' },
      { state, consent: 'forged.consent', decision: 'allow' },
      { state, consent: state, decision: 'allow' },
      { state, consent: 'x', decision: 'maybe' },
    ];
    for (const fields of answers) {
      const response = await app.request('/callback', answer(fields));
      expect(response.status).toBe(400);
      expect(response.headers.get('location')).toBeNull();
    }
  });

  it('refuses an answer a page of another origin posted', async () => {
    const { page } = await pageFor(stateFor());
    const response = await app.request(
      '/callback',
      answer(
        { state: fieldOf(page, 'state'), consent: fieldOf(page, 'consent'), decision: 'allow' },
        'https://client.example',
      ),
    );
    expect(response.status).toBe(403);
    expect(response.headers.get('location')).toBeNull();
  });

  it("returns Cognito's refusal to the client as it came, with nothing to allow", async () => {
    const response = await app.request(
      `/callback?error=access_denied&error_description=no&state=${encodeURIComponent(stateFor())}`,
    );
    expect(response.status).toBe(302);
    const target = new URL(response.headers.get('location') ?? '');
    expect(target.searchParams.get('error')).toBe('access_denied');
    expect(target.searchParams.get('code')).toBeNull();
    expect(target.searchParams.get('iss')).toBe(config.publicOrigin);
  });
});

/**
 * The connector and the token are seen together in exactly one place, and this
 * is it (RN-AGT-001). Cognito issues every token to the proxy's app client, so a
 * token that reached the core without a binding would have been recorded as the
 * person's alone, which is what every write through the connector used to be.
 */
describe('the connector is bound to the token it was issued (item 4 of 13.3)', () => {
  const CLIENT = 'https://client.example.com/metadata.json';
  const REDIRECT = 'https://client.example.com/callback';
  /** What Cognito answers a code, exactly as the client has to receive it. */
  const ISSUED =
    '{"access_token":"access.jwt","id_token":"id.jwt","refresh_token":"refresh-1","expires_in":3600,"token_type":"Bearer"}';

  async function sealedCodeFor(target: ReturnType<typeof createApp>): Promise<string> {
    const state = encodeState(
      {
        clientId: CLIENT,
        clientName: 'Example Client',
        redirectUri: REDIRECT,
        clientState: 'xyz',
        issuedAt: Date.now(),
      },
      SECRET,
    );
    const shown = await target.request(
      `/callback?code=cognito-code&state=${encodeURIComponent(state)}`,
    );
    expect(shown.status).toBe(200);
    const page = await shown.text();
    const response = await target.request(
      '/callback',
      answer({
        state: fieldOf(page, 'state'),
        consent: fieldOf(page, 'consent'),
        decision: 'allow',
      }),
    );
    expect(response.status).toBe(303);
    return new URL(response.headers.get('location') ?? '').searchParams.get('code') ?? '';
  }

  function tokenRequest(fields: Record<string, string>): RequestInit {
    return {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams(fields).toString(),
    };
  }

  function cognitoAnswering(body: string, status = 200) {
    const fetchMock = vi.fn(
      async (_url: string | URL | Request, _init?: RequestInit) =>
        new Response(body, { status, headers: { 'content-type': 'application/json' } }),
    );
    vi.stubGlobal('fetch', fetchMock);
    return fetchMock;
  }

  it('hands the client a sealed code instead of the one Cognito issued', async () => {
    const code = await sealedCodeFor(app);
    expect(code).not.toBe('');
    expect(code).not.toBe('cognito-code');
  });

  it('refuses a token request whose client_id differs from the one validated at /authorize', async () => {
    const { calls, binder } = recordingBinder();
    const target = createApp(config, resolveStateSecret, tools, binder);
    const fetchMock = cognitoAnswering(ISSUED);
    const code = await sealedCodeFor(target);

    const response = await target.request(
      '/token',
      tokenRequest({
        grant_type: 'authorization_code',
        code,
        code_verifier: 'verifier',
        client_id: 'https://impostor.example.com/metadata.json',
      }),
    );

    expect(response.status).toBe(400);
    expect(((await response.json()) as Record<string, unknown>)['error']).toBe('invalid_grant');
    expect(fetchMock).not.toHaveBeenCalled();
    expect(calls).toEqual([]);
  });

  it('refuses a code the proxy did not seal, such as the one Cognito issued', async () => {
    const fetchMock = cognitoAnswering(ISSUED);
    const response = await app.request(
      '/token',
      tokenRequest({
        grant_type: 'authorization_code',
        code: 'cognito-code',
        code_verifier: 'verifier',
        client_id: CLIENT,
      }),
    );
    expect(response.status).toBe(400);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("exchanges the sealed code, binds the connector and answers Cognito's response byte for byte", async () => {
    const { calls, binder } = recordingBinder();
    const target = createApp(config, resolveStateSecret, tools, binder);
    const fetchMock = cognitoAnswering(ISSUED);
    const code = await sealedCodeFor(target);

    const response = await target.request(
      '/token',
      tokenRequest({
        grant_type: 'authorization_code',
        code,
        code_verifier: 'verifier',
        client_id: CLIENT,
      }),
    );

    expect(response.status).toBe(200);
    expect(await response.text()).toBe(ISSUED);
    const upstream = new URLSearchParams(String(fetchMock.mock.calls[0]?.[1]?.body ?? ''));
    expect(upstream.get('code')).toBe('cognito-code');
    expect(upstream.get('client_id')).toBe(config.proxyClientId);
    expect(calls).toEqual([
      {
        kind: 'bind',
        input: {
          accessToken: 'access.jwt',
          connector: { clientId: CLIENT, clientName: 'Example Client' },
          refreshToken: 'refresh-1',
          // The client is none MemorySmith knows, and the connection says so (#708).
          unexpectedAddresses: { publishedAt: 'client.example.com', sentTo: 'client.example.com' },
        },
      },
    ]);
  });

  it('binds a refreshed token through the refresh token that renewed it', async () => {
    const { calls, binder } = recordingBinder();
    const target = createApp(config, resolveStateSecret, tools, binder);
    const renewed = '{"access_token":"access-2.jwt","id_token":"id.jwt","expires_in":3600}';
    cognitoAnswering(renewed);

    const response = await target.request(
      '/token',
      tokenRequest({ grant_type: 'refresh_token', refresh_token: 'refresh-1', client_id: CLIENT }),
    );

    expect(await response.text()).toBe(renewed);
    expect(calls).toEqual([
      {
        kind: 'rebind',
        input: {
          accessToken: 'access-2.jwt',
          refreshToken: 'refresh-1',
          rotatedRefreshToken: null,
        },
      },
    ]);
  });

  it('hands out nothing for a connection the person disconnected, and revokes its refresh tokens (#695)', async () => {
    const binder: ConnectorBinder = {
      bind: async () => undefined,
      rebind: async () => {
        throw new ConnectionRevoked();
      },
    };
    const target = createApp(config, resolveStateSecret, tools, binder);
    const fetchMock = cognitoAnswering(
      '{"access_token":"access-2.jwt","refresh_token":"refresh-2"}',
    );

    const response = await target.request(
      '/token',
      tokenRequest({ grant_type: 'refresh_token', refresh_token: 'refresh-1', client_id: CLIENT }),
    );

    expect(response.status).toBe(400);
    const answer = (await response.json()) as { error: string };
    expect(answer.error).toBe('invalid_grant');
    expect(JSON.stringify(answer)).not.toContain('access-2.jwt');
    const revoked = fetchMock.mock.calls
      .filter(([url]) => String(url).endsWith('/oauth2/revoke'))
      .map(([, init]) => new URLSearchParams(String(init?.body ?? '')).get('token'))
      .sort();
    expect(revoked).toEqual(['refresh-1', 'refresh-2']);
  });

  it('carries the connector forward to a rotated refresh token', async () => {
    const { calls, binder } = recordingBinder();
    const target = createApp(config, resolveStateSecret, tools, binder);
    cognitoAnswering('{"access_token":"access-2.jwt","refresh_token":"refresh-2"}');

    await target.request(
      '/token',
      tokenRequest({ grant_type: 'refresh_token', refresh_token: 'refresh-1', client_id: CLIENT }),
    );

    expect(calls).toEqual([
      {
        kind: 'rebind',
        input: {
          accessToken: 'access-2.jwt',
          refreshToken: 'refresh-1',
          rotatedRefreshToken: 'refresh-2',
        },
      },
    ]);
  });

  it('still hands the token over when the binding fails, and the token then cannot write', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const failing: ConnectorBinder = {
      bind: async () => {
        throw new Error('Access is unreachable');
      },
      rebind: async () => undefined,
    };
    const target = createApp(config, resolveStateSecret, tools, failing);
    cognitoAnswering(ISSUED);
    const code = await sealedCodeFor(target);

    const response = await target.request(
      '/token',
      tokenRequest({
        grant_type: 'authorization_code',
        code,
        code_verifier: 'verifier',
        client_id: CLIENT,
      }),
    );

    expect(response.status).toBe(200);
    expect(await response.text()).toBe(ISSUED);
  });

  it('binds nothing when Cognito refuses the exchange', async () => {
    const { calls, binder } = recordingBinder();
    const target = createApp(config, resolveStateSecret, tools, binder);
    const refusal = '{"error":"invalid_grant"}';
    cognitoAnswering(refusal, 400);

    const response = await target.request(
      '/token',
      tokenRequest({ grant_type: 'refresh_token', refresh_token: 'refresh-1', client_id: CLIENT }),
    );

    expect(response.status).toBe(400);
    expect(await response.text()).toBe(refusal);
    expect(calls).toEqual([]);
  });
});

describe('what this host says about itself', () => {
  it('carries the environment and the version on every answer, the OAuth challenge included', async () => {
    const deployed = createApp(config, resolveStateSecret, tools, recordingBinder().binder, {
      environment: 'staging',
      version: '0.6.0-rc.12+a1b2c3d',
      commit: 'a1b2c3d',
    });

    const challenge = await deployed.request('/mcp', { method: 'POST' });

    expect(challenge.status).toBe(401);
    expect(challenge.headers.get('x-memorysmith-environment')).toBe('staging');
    expect(challenge.headers.get('x-memorysmith-version')).toBe('0.6.0-rc.12+a1b2c3d');
  });
});
