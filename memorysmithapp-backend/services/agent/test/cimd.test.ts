import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { Agent, fetch as undiciFetch } from 'undici';
import { describe, expect, it } from 'vitest';
import {
  type HostResolver,
  isAcceptableRedirectUri,
  isPrivateIp,
  parseClientIdUrl,
  pinnedLookup,
  redirectUriMatches,
  resolveClientMetadata,
} from '../src/cimd.js';

const CLIENT_ID = 'https://client.example.com/oauth/metadata.json';

const documentResponse = (body: unknown, init: ResponseInit = {}): Response =>
  new Response(typeof body === 'string' ? body : JSON.stringify(body), {
    status: 200,
    headers: { 'content-type': 'application/json' },
    ...init,
  });

const stubFetch =
  (response: Response): typeof fetch =>
  async () =>
    response;

describe('parseClientIdUrl', () => {
  it('accepts an absolute HTTPS URL', () => {
    expect(parseClientIdUrl(CLIENT_ID)).not.toBeNull();
  });

  it.each(['http://client.example.com/m.json', 'not-a-url', 'ftp://x.example/m', ''])(
    'rejects %s',
    (value) => {
      expect(parseClientIdUrl(value)).toBeNull();
    },
  );

  it('rejects URLs carrying credentials', () => {
    expect(parseClientIdUrl('https://user:pass@client.example.com/m.json')).toBeNull();
  });
});

describe('isPrivateIp', () => {
  it.each([
    '10.0.0.1',
    '127.0.0.1',
    '169.254.169.254',
    '172.16.0.1',
    '172.31.255.255',
    '192.168.1.1',
    '100.64.0.1',
    '0.0.0.0',
    '224.0.0.1',
    '::1',
    '::',
    'fe80::1',
    'fd00::1',
    '::ffff:10.0.0.1',
  ])('flags %s as non-public', (ip) => {
    expect(isPrivateIp(ip)).toBe(true);
  });

  it.each(['8.8.8.8', '52.94.236.248', '172.32.0.1', '2600:9000::1', '::ffff:8.8.8.8'])(
    'accepts public %s',
    (ip) => {
      expect(isPrivateIp(ip)).toBe(false);
    },
  );
});

describe('redirectUriMatches (RFC 8252)', () => {
  it('matches exact URIs', () => {
    expect(redirectUriMatches('https://app.example.com/cb', 'https://app.example.com/cb')).toBe(
      true,
    );
  });

  it('ignores the port on loopback hosts', () => {
    expect(redirectUriMatches('http://127.0.0.1:53171/cb', 'http://127.0.0.1/cb')).toBe(true);
    expect(redirectUriMatches('http://localhost:9999/cb', 'http://localhost:3000/cb')).toBe(true);
  });

  it('never ignores the port on non-loopback hosts', () => {
    expect(
      redirectUriMatches('https://app.example.com:8443/cb', 'https://app.example.com/cb'),
    ).toBe(false);
  });

  it('still requires path equality on loopback', () => {
    expect(redirectUriMatches('http://127.0.0.1:1234/other', 'http://127.0.0.1/cb')).toBe(false);
  });

  it('does not let a loopback request match a hosted registration', () => {
    expect(redirectUriMatches('http://127.0.0.1:1234/cb', 'https://app.example.com/cb')).toBe(
      false,
    );
  });
});

describe('isAcceptableRedirectUri (OAuth 2.1)', () => {
  it.each([
    'https://claude.ai/api/mcp/auth_callback',
    'http://localhost:8787/callback',
    'http://127.0.0.1:53171/cb',
    'http://[::1]:4000/cb',
    'cursor://anysphere.cursor-mcp/oauth',
    'com.example.app:/oauth2redirect',
  ])('accepts %s', (uri) => {
    expect(isAcceptableRedirectUri(uri)).toBe(true);
  });

  it.each([
    'http://app.example.com/cb',
    'http://10.0.0.5/cb',
    'http://localhost.example.com/cb',
    'http://127.0.0.1.example.com/cb',
    'not a uri',
    '',
  ])('refuses %s', (uri) => {
    expect(isAcceptableRedirectUri(uri)).toBe(false);
  });

  it('never matches a plain http URI outside loopback, even exactly', () => {
    expect(redirectUriMatches('http://app.example.com/cb', 'http://app.example.com/cb')).toBe(
      false,
    );
  });
});

describe('resolveClientMetadata', () => {
  const validDocument = {
    client_id: CLIENT_ID,
    client_name: 'Example Client',
    redirect_uris: ['https://app.example.com/cb', 'http://127.0.0.1/cb'],
  };

  it('accepts a valid document with a registered redirect_uri', async () => {
    const result = await resolveClientMetadata(CLIENT_ID, 'https://app.example.com/cb', {
      fetchImpl: stubFetch(documentResponse(validDocument)),
      skipDnsCheck: true,
    });
    expect(result.ok).toBe(true);
    if (result.ok) expect(result.document.client_name).toBe('Example Client');
  });

  it('accepts a loopback redirect_uri with any port', async () => {
    const result = await resolveClientMetadata(CLIENT_ID, 'http://127.0.0.1:61023/cb', {
      fetchImpl: stubFetch(documentResponse(validDocument)),
      skipDnsCheck: true,
    });
    expect(result.ok).toBe(true);
  });

  it('rejects a client_id that is not HTTPS', async () => {
    const result = await resolveClientMetadata('http://client.example.com/m.json', 'https://x/cb');
    expect(result).toMatchObject({ ok: false, error: { code: 'INVALID_CLIENT_ID_URL' } });
  });

  it('rejects a client_id resolving to a private address', async () => {
    const result = await resolveClientMetadata(
      'https://169.254.169.254/latest/meta',
      'https://x/cb',
    );
    expect(result).toMatchObject({ ok: false, error: { code: 'PRIVATE_ADDRESS' } });
  });

  it('rejects localhost client_id hosts', async () => {
    const result = await resolveClientMetadata('https://localhost/m.json', 'https://x/cb');
    expect(result).toMatchObject({ ok: false, error: { code: 'PRIVATE_ADDRESS' } });
  });

  it('rejects a document whose client_id differs from the URL', async () => {
    const result = await resolveClientMetadata(CLIENT_ID, 'https://app.example.com/cb', {
      fetchImpl: stubFetch(
        documentResponse({ ...validDocument, client_id: 'https://other.example.com/m.json' }),
      ),
      skipDnsCheck: true,
    });
    expect(result).toMatchObject({ ok: false, error: { code: 'CLIENT_ID_MISMATCH' } });
  });

  it('rejects an unregistered redirect_uri', async () => {
    const result = await resolveClientMetadata(CLIENT_ID, 'https://evil.example.com/cb', {
      fetchImpl: stubFetch(documentResponse(validDocument)),
      skipDnsCheck: true,
    });
    expect(result).toMatchObject({ ok: false, error: { code: 'REDIRECT_URI_NOT_REGISTERED' } });
  });

  it('refuses a plain http redirect_uri outside loopback, even when the document lists it', async () => {
    const fetched: typeof fetch = async () =>
      documentResponse({ ...validDocument, redirect_uris: ['http://app.example.com/cb'] });
    const result = await resolveClientMetadata(CLIENT_ID, 'http://app.example.com/cb', {
      fetchImpl: fetched,
      skipDnsCheck: true,
    });
    expect(result).toMatchObject({ ok: false, error: { code: 'REDIRECT_URI_NOT_REGISTERED' } });
  });

  it('keeps a loopback http redirect_uri and a private-use scheme the document lists', async () => {
    const document = {
      ...validDocument,
      redirect_uris: ['http://localhost:8787/callback', 'cursor://anysphere.cursor-mcp/oauth'],
    };
    for (const redirect of [
      'http://localhost:8787/callback',
      'http://localhost:51234/callback',
      'cursor://anysphere.cursor-mcp/oauth',
    ]) {
      const result = await resolveClientMetadata(CLIENT_ID, redirect, {
        fetchImpl: stubFetch(documentResponse(document)),
        skipDnsCheck: true,
      });
      expect(result.ok).toBe(true);
    }
  });

  it('rejects a document above the size cap', async () => {
    const huge = JSON.stringify({ ...validDocument, padding: 'x'.repeat(70 * 1024) });
    const result = await resolveClientMetadata(CLIENT_ID, 'https://app.example.com/cb', {
      fetchImpl: stubFetch(documentResponse(huge)),
      skipDnsCheck: true,
    });
    expect(result).toMatchObject({ ok: false, error: { code: 'DOCUMENT_TOO_LARGE' } });
  });

  it('stops reading a body with no Content-Length once it passes the cap', async () => {
    const chunk = new Uint8Array(16 * 1024).fill(0x20);
    let pulled = 0;
    let cancelled = false;
    // Far more than the cap, sent in chunks with no length declared.
    const body = new ReadableStream<Uint8Array>({
      pull(controller) {
        pulled += chunk.byteLength;
        if (pulled > 64 * 1024 * 1024) controller.close();
        else controller.enqueue(chunk);
      },
      cancel() {
        cancelled = true;
      },
    });
    const response = new Response(body, { status: 200 });
    expect(response.headers.get('content-length')).toBeNull();
    const result = await resolveClientMetadata(CLIENT_ID, 'https://app.example.com/cb', {
      fetchImpl: stubFetch(response),
      skipDnsCheck: true,
    });
    expect(result).toMatchObject({ ok: false, error: { code: 'DOCUMENT_TOO_LARGE' } });
    expect(cancelled).toBe(true);
    // The read stops within a few chunks of the 64 KB cap, never near the 64 MB sent.
    expect(pulled).toBeLessThan(64 * 1024 + 4 * chunk.byteLength);
  });

  it('rejects malformed JSON', async () => {
    const result = await resolveClientMetadata(CLIENT_ID, 'https://app.example.com/cb', {
      fetchImpl: stubFetch(documentResponse('not-json{')),
      skipDnsCheck: true,
    });
    expect(result).toMatchObject({ ok: false, error: { code: 'MALFORMED_DOCUMENT' } });
  });

  it('rejects a non-200 answer', async () => {
    const result = await resolveClientMetadata(CLIENT_ID, 'https://app.example.com/cb', {
      fetchImpl: stubFetch(new Response('gone', { status: 404 })),
      skipDnsCheck: true,
    });
    expect(result).toMatchObject({ ok: false, error: { code: 'FETCH_FAILED' } });
  });
});

describe('a document this host publishes itself (#665)', () => {
  const hosted = new Map([
    [
      CLIENT_ID,
      {
        client_id: CLIENT_ID,
        client_name: 'Hosted',
        redirect_uris: ['https://app.example.com/cb'],
      },
    ],
  ]);
  const unreachable: typeof fetch = async () => {
    throw new Error('a hosted document is not fetched');
  };

  it('is validated without fetching it back', async () => {
    const result = await resolveClientMetadata(CLIENT_ID, 'https://app.example.com/cb', {
      hosted,
      fetchImpl: unreachable,
    });
    expect(result).toEqual({ ok: true, document: hosted.get(CLIENT_ID) });
  });

  it('still refuses a redirect_uri it does not list', async () => {
    const result = await resolveClientMetadata(CLIENT_ID, 'https://evil.example.com/cb', {
      hosted,
      fetchImpl: unreachable,
    });
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error.code).toBe('REDIRECT_URI_NOT_REGISTERED');
  });
});

describe('the address checked is the address connected to', () => {
  const resolverOf = (address: string, family = 4) => {
    const calls: string[] = [];
    const resolve: HostResolver = async (hostname) => {
      calls.push(hostname);
      return [{ address, family }];
    };
    return { calls, resolve };
  };

  it('hands the socket exactly the addresses it resolved and checked', async () => {
    const { calls, resolve } = resolverOf('93.184.216.34');
    const lookup = pinnedLookup(resolve);
    const all = await new Promise<unknown>((done, fail) =>
      lookup('client.example.com', { all: true }, (error, address) =>
        error ? fail(error) : done(address),
      ),
    );
    expect(all).toEqual([{ address: '93.184.216.34', family: 4 }]);
    const one = await new Promise<unknown[]>((done, fail) =>
      lookup('client.example.com', {}, (error, address, family) =>
        error ? fail(error) : done([address, family]),
      ),
    );
    expect(one).toEqual(['93.184.216.34', 4]);
    expect(calls).toEqual(['client.example.com', 'client.example.com']);
  });

  it('refuses a name with any non-public address, handing over none', async () => {
    const resolve: HostResolver = async () => [
      { address: '93.184.216.34', family: 4 },
      { address: '169.254.169.254', family: 4 },
    ];
    const outcome = await new Promise<{ error: unknown; address: unknown }>((done) =>
      pinnedLookup(resolve)('client.example.com', { all: true }, (error, address) =>
        done({ error, address }),
      ),
    );
    expect(outcome.error).toMatchObject({ code: 'ERR_CIMD_PRIVATE_ADDRESS' });
    expect(outcome.address).toBe('');
  });

  it('connects to the address resolved once, keeping the name as the Host', async () => {
    const hosts: Array<string | undefined> = [];
    const server = createServer((request, response) => {
      hosts.push(request.headers.host);
      response.end('{}');
    });
    await new Promise<void>((ready) => server.listen(0, '127.0.0.1', ready));
    const { port } = server.address() as AddressInfo;
    // The name exists in no DNS: only the lookup's own address reaches the server.
    const { calls, resolve } = resolverOf('127.0.0.1');
    const dispatcher = new Agent({
      connect: { lookup: pinnedLookup(resolve, () => false) },
    });
    try {
      const response = await undiciFetch(`http://metadata.invalid:${port}/m.json`, {
        dispatcher,
      });
      expect(await response.text()).toBe('{}');
    } finally {
      await dispatcher.destroy();
      await new Promise((closed) => server.close(closed));
    }
    expect(calls).toEqual(['metadata.invalid']);
    expect(hosts).toEqual([`metadata.invalid:${port}`]);
  });

  it('refuses a document whose name resolves to a non-public address, resolving it once', async () => {
    const { calls, resolve } = resolverOf('10.0.0.5');
    const result = await resolveClientMetadata(
      'https://metadata.invalid/m.json',
      'https://app.example.com/cb',
      { resolve },
    );
    expect(result).toMatchObject({ ok: false, error: { code: 'PRIVATE_ADDRESS' } });
    expect(calls).toEqual(['metadata.invalid']);
  });
});
