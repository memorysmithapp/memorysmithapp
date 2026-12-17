/**
 * A name of dots alone would send the connector's call to another path than
 * the one the tool names, since every URL parser resolves `.` and `..` away:
 * it is refused before any call is made (#697).
 */

import { afterEach, describe, expect, it, vi } from 'vitest';
import { HttpKnowledgeGateway, segmentOf } from '../src/adapters/http-gateways.js';
import { GatewayError, type AgentCaller } from '../src/mcp/gateway.js';

const caller = {
  userId: 'user-1',
  subscriptionId: '01JBQ2X0000000000000000000',
  bearerToken: 'access.jwt',
} as AgentCaller;

afterEach(() => vi.unstubAllGlobals());

describe('a name in the path of a call', () => {
  it('is encoded as one segment', () => {
    expect(segmentOf('Vendas/2026', 'The table')).toBe('Vendas%2F2026');
    expect(segmentOf('...', 'The table')).toBe('...');
  });

  it.each(['.', '..', ' .. '])('is refused when it is %j', (name) => {
    expect(() => segmentOf(name, 'The table')).toThrow(GatewayError);
  });

  it('never reaches the API when a table is named ..', async () => {
    const fetch = vi.fn();
    vi.stubGlobal('fetch', fetch);
    await expect(
      new HttpKnowledgeGateway('https://api.example.com').deleteTable(
        caller,
        '01JBQ2X000000000000000N001',
        '..',
      ),
    ).rejects.toThrow('names nothing');
    expect(fetch).not.toHaveBeenCalled();
  });
});
