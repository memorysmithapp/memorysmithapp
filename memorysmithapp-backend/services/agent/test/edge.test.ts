/**
 * Where the WAF is in front (#709, ADR-040), the connector reaches the core at
 * the address API Gateway gave it, carrying the header the distribution of the
 * core would have added, on every call: the tools' and the binding's.
 */

import { afterEach, describe, expect, it, vi } from 'vitest';
import { EDGE_HEADER } from '@memorysmithapp/contracts';
import { HttpConnectorBinder } from '../src/connector-binding.js';
import { HttpKnowledgeGateway } from '../src/adapters/http-gateways.js';
import { buildConnectorBinder } from '../src/main/composition-root.js';
import type { AgentCaller } from '../src/mcp/gateway.js';

const SECRET = 'the-value-of-the-edge-secret';

const caller = {
  userId: 'user-1',
  email: 'person@example.com',
  subscriptionId: 'sub-1',
  bearerToken: 'access.jwt',
} as unknown as AgentCaller;

afterEach(() => {
  vi.unstubAllGlobals();
});

function apiAnswering(status: number, body: unknown) {
  const fetchMock = vi.fn(
    async (_url: string | URL | Request, _init?: RequestInit) =>
      new Response(JSON.stringify(body), {
        status,
        headers: { 'content-type': 'application/json' },
      }),
  );
  vi.stubGlobal('fetch', fetchMock);
  return fetchMock;
}

describe('a call of a tool to the core', () => {
  it('carries the header of the edge beside the caller’s token', async () => {
    const fetchMock = apiAnswering(200, { notebooks: [] });
    await new HttpKnowledgeGateway('https://abc.execute-api.us-east-1.amazonaws.com', {
      [EDGE_HEADER]: SECRET,
    })
      .listNotebooks(caller)
      .catch(() => undefined);
    expect(fetchMock.mock.calls[0]?.[1]?.headers).toMatchObject({
      authorization: 'Bearer access.jwt',
      [EDGE_HEADER]: SECRET,
    });
  });

  it('carries none where there is no secret', async () => {
    const fetchMock = apiAnswering(200, { notebooks: [] });
    await new HttpKnowledgeGateway('https://api.example.com')
      .listNotebooks(caller)
      .catch(() => undefined);
    expect(Object.keys(fetchMock.mock.calls[0]?.[1]?.headers ?? {})).not.toContain(EDGE_HEADER);
  });

  it('carries it on the notebook context, read as text', async () => {
    const fetchMock = vi.fn(async () => new Response('# Context', { status: 200 }));
    vi.stubGlobal('fetch', fetchMock);
    await new HttpKnowledgeGateway('https://api.example.com', {
      [EDGE_HEADER]: SECRET,
    }).notebookContext(caller, '01HNOTEBOOK');
    expect((fetchMock.mock.calls[0] as unknown[])[1]).toMatchObject({
      headers: { [EDGE_HEADER]: SECRET },
    });
  });
});

describe('the binding of a connector', () => {
  it('signs and sends the header of the edge', async () => {
    const signed: Array<Record<string, string>> = [];
    const sent: RequestInit[] = [];
    const binder = new HttpConnectorBinder(
      'https://abc.execute-api.us-east-1.amazonaws.com',
      async (request) => {
        signed.push(request.headers);
        return { ...request.headers, authorization: 'AWS4-HMAC-SHA256 signed' };
      },
      (async (_url: string | URL | Request, init?: RequestInit) => {
        sent.push(init ?? {});
        return new Response(null, { status: 204 });
      }) as typeof fetch,
      { [EDGE_HEADER]: SECRET },
    );
    await binder.bind({
      accessToken: 'access.jwt',
      connector: { clientId: 'https://example.com/client', clientName: 'Client' },
      refreshToken: 'refresh-1',
    });
    expect(signed[0]).toMatchObject({ [EDGE_HEADER]: SECRET });
    expect(sent[0]?.headers).toMatchObject({ [EDGE_HEADER]: SECRET });
  });

  it('is built with the secret the function was given', async () => {
    const fetchMock = vi.fn(async () => new Response(null, { status: 204 }));
    vi.stubGlobal('fetch', fetchMock);
    const binder = buildConnectorBinder(async (request) => request.headers, {
      INTERNAL_API_ORIGIN: 'https://abc.execute-api.us-east-1.amazonaws.com',
      EDGE_SECRET: SECRET,
    });
    await binder.bind({
      accessToken: 'access.jwt',
      connector: { clientId: 'https://example.com/client', clientName: 'Client' },
      refreshToken: null,
    });
    expect((fetchMock.mock.calls[0] as unknown[])[1]).toMatchObject({
      headers: { [EDGE_HEADER]: SECRET },
    });
  });
});
