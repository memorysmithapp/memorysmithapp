/**
 * The direct address of an HTTP API answers nobody who did not come through
 * its CloudFront distribution, where a delivery puts the WAF in front (#709).
 */

import { describe, expect, it, vi } from 'vitest';
import {
  cameThroughEdge,
  EDGE_HEADER,
  EDGE_REFUSAL,
  edgeHeaders,
  guardedByEdge,
} from '../src/api/edge.js';

const SECRET = 'a-long-value-cloudfront-adds-to-every-request';

describe('a request at the address of an HTTP API', () => {
  it('passes unchecked where no secret is expected', () => {
    expect(cameThroughEdge({}, undefined)).toBe(true);
    expect(cameThroughEdge(undefined, '')).toBe(true);
  });

  it('passes with the secret, and is refused without it or with another', () => {
    expect(cameThroughEdge({ [EDGE_HEADER]: SECRET }, SECRET)).toBe(true);
    expect(cameThroughEdge({}, SECRET)).toBe(false);
    expect(cameThroughEdge(null, SECRET)).toBe(false);
    expect(cameThroughEdge({ [EDGE_HEADER]: '' }, SECRET)).toBe(false);
    expect(cameThroughEdge({ [EDGE_HEADER]: `${SECRET}x` }, SECRET)).toBe(false);
    expect(cameThroughEdge({ [EDGE_HEADER]: SECRET.slice(0, -1) }, SECRET)).toBe(false);
    expect(cameThroughEdge({ [EDGE_HEADER]: SECRET.toUpperCase() }, SECRET)).toBe(false);
  });
});

describe('a handler guarded by the edge', () => {
  it('is the handler itself where no secret is expected', () => {
    const handler = vi.fn(
      async (_event: { headers?: Record<string, string> }, _context: unknown) => ({
        statusCode: 200,
      }),
    );
    expect(guardedByEdge(handler, undefined)).toBe(handler);
  });

  it('answers 403 with no detail, and never runs, for a request without the secret', async () => {
    const handler = vi.fn(
      async (_event: { headers?: Record<string, string> }, _context: unknown) => ({
        statusCode: 200,
      }),
    );
    const guarded = guardedByEdge(handler, SECRET);
    await expect(guarded({ headers: { authorization: 'Bearer x' } }, {})).resolves.toBe(
      EDGE_REFUSAL,
    );
    expect(EDGE_REFUSAL.statusCode).toBe(403);
    expect(EDGE_REFUSAL.body).not.toContain(EDGE_HEADER);
    expect(handler).not.toHaveBeenCalled();
  });

  it('runs the handler for a request that came through the edge', async () => {
    const handler = vi.fn(
      async (_event: { headers?: Record<string, string> }, _context: unknown) => ({
        statusCode: 200,
      }),
    );
    const guarded = guardedByEdge(handler, SECRET);
    await expect(guarded({ headers: { [EDGE_HEADER]: SECRET } }, {})).resolves.toEqual({
      statusCode: 200,
    });
    expect(handler).toHaveBeenCalledOnce();
  });
});

describe('a caller inside the product', () => {
  it('adds the header only where there is a secret', () => {
    expect(edgeHeaders(undefined)).toEqual({});
    expect(edgeHeaders(SECRET)).toEqual({ [EDGE_HEADER]: SECRET });
  });
});
