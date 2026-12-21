/**
 * A sign-in that failed at the provider, told by the callback of the
 * interface (#735), read the way an operator reads it: one line of the core,
 * with the failure, the error as a code, a code of Microsoft when there is
 * one and the family of the browser, and never the description, which may
 * carry an address.
 */

import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { captureLines } from '@memorysmithapp/observability/testing';
import { LOG_LINE_FIELDS } from '@memorysmithapp/observability';
import { SIGN_IN_FAILURES_ROUTE } from '@memorysmithapp/contracts';
import { buildTestApp } from './wiring.js';

const IPHONE =
  'Mozilla/5.0 (iPhone; CPU iPhone OS 18_2 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.2 Mobile/15E148 Safari/604.1';

let capture: ReturnType<typeof captureLines>;
let harness: ReturnType<typeof buildTestApp>;

beforeEach(() => {
  capture = captureLines();
  harness = buildTestApp();
});
afterEach(() => capture.restore());

async function tell(body: string, headers: Record<string, string> = {}): Promise<Response> {
  return harness.app.request(SIGN_IN_FAILURES_ROUTE, {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'user-agent': IPHONE, ...headers },
    body,
  });
}

function lineOfTheRoute(): Record<string, unknown> {
  const lines = capture.lines.filter(
    (line) => line['operation'] === `POST ${SIGN_IN_FAILURES_ROUTE}`,
  );
  expect(lines).toHaveLength(1);
  return lines[0]!;
}

describe('a sign-in that failed at the provider (#735)', () => {
  it('writes the failure, the error the provider forwarded and the browser, needing no session', async () => {
    const response = await tell(
      JSON.stringify({
        failure: 'unavailable',
        error: 'invalid_request',
        description: 'Error response from Identity Provider; error=server_error',
      }),
    );

    expect(response.status).toBe(204);
    const line = lineOfTheRoute();
    expect(line).toMatchObject({
      outcome: 'ok',
      status: 204,
      signInFailure: 'unavailable',
      errorCode: 'SERVER_ERROR',
      webClient: 'safari-ios',
    });
    expect(line['userId']).toBeUndefined();
    expect(line['subscriptionId']).toBeUndefined();
  });

  it('keeps a code of Microsoft and never the description, nor the address in it', async () => {
    await tell(
      JSON.stringify({
        failure: 'provider',
        error: 'access_denied',
        description:
          "AADSTS50020: User account 'someone@example.com' from identity provider 'live.com' does not exist in tenant",
      }),
    );

    const line = lineOfTheRoute();
    expect(line).toMatchObject({
      signInFailure: 'provider',
      errorCode: 'ACCESS_DENIED',
      providerCode: 'AADSTS50020',
    });
    const written = JSON.stringify(capture.lines);
    expect(written).not.toContain('someone@example.com');
    expect(written).not.toContain('does not exist');
    for (const key of Object.keys(line)) expect(LOG_LINE_FIELDS.has(key)).toBe(true);
  });

  it('writes only what has its shape when the body is not what it expects', async () => {
    const response = await tell(
      JSON.stringify({ failure: 'whatever I like', error: 'DROP TABLE; --', description: 42 }),
    );

    expect(response.status).toBe(204);
    const line = lineOfTheRoute();
    expect(line['signInFailure']).toBeUndefined();
    expect(line['errorCode']).toBeUndefined();
    expect(line['providerCode']).toBeUndefined();
    expect(line['webClient']).toBe('safari-ios');

    expect((await tell('not json at all')).status).toBe(204);
  });

  it('refuses a body larger than the route reads', async () => {
    const response = await tell(
      JSON.stringify({ failure: 'provider', error: 'server_error', description: 'x'.repeat(4096) }),
    );
    expect(response.status).toBe(413);
  });
});
