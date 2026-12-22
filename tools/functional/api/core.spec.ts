/**
 * What the API says about itself, and what answers before a token is read.
 */

import { expect, test } from './fixtures.js';

test.describe('the API itself', () => {
  test('[route:GET /health] answers the environment, the version and the commit of the deploy', async ({
    anonymous,
    state,
  }) => {
    const answer = await anonymous.call<{
      status: string;
      environment: string;
      version: string;
      commit: string | null;
    }>('GET', '/health');

    expect(answer.status).toBe(200);
    expect(answer.body.status).toBe('ok');
    expect(answer.body.environment).toBe(state.environment);
    expect(answer.headers.get('x-memorysmith-environment')).toBe(state.environment);
    if (state.version) {
      expect(answer.body.version).toBe(state.version);
      expect(answer.headers.get('x-memorysmith-version')).toBe(state.version);
    }
  });

  test('[route:OPTIONS /*] answers the preflight a browser sends before any call carrying a token', async ({
    anonymous,
    state,
  }) => {
    // The defect this guards: a catch-all route of the gateway once swallowed
    // OPTIONS, and every call of the interface failed before it was made.
    const answer = await anonymous.call('OPTIONS', '/knowledge/notebooks', undefined, {
      origin: state.surfaces.site,
      'access-control-request-method': 'PUT',
      'access-control-request-headers': 'authorization,content-type',
    });

    expect(answer.status).toBeLessThan(300);
    expect(answer.headers.get('access-control-allow-origin')).toBe(state.surfaces.site);
    expect((answer.headers.get('access-control-allow-headers') ?? '').toLowerCase()).toContain(
      'authorization',
    );
  });

  test('[route:POST /public/sign-in-failures] takes a failed sign-in from the browser, with no session', async ({
    anonymous,
    state,
  }) => {
    // What the callback of the interface sends when the provider failed (#735).
    const preflight = await anonymous.call('OPTIONS', '/public/sign-in-failures', undefined, {
      origin: state.surfaces.site,
      'access-control-request-method': 'POST',
      'access-control-request-headers': 'content-type',
    });
    expect(preflight.status).toBeLessThan(300);
    expect(preflight.headers.get('access-control-allow-origin')).toBe(state.surfaces.site);

    const answer = await anonymous.call('POST', '/public/sign-in-failures', {
      failure: 'unavailable',
      error: 'invalid_request',
      description: 'Error response from Identity Provider; error=server_error',
    });
    expect(answer.status).toBe(204);

    const tooLarge = await anonymous.call('POST', '/public/sign-in-failures', {
      failure: 'provider',
      error: null,
      description: 'x'.repeat(4096),
    });
    expect(tooLarge.status).toBe(413);
  });

  test('[route:POST /public/invitation-refusals] answers the same whatever the token is, with no session (#741)', async ({
    anonymous,
  }) => {
    for (const token of ['x'.repeat(43), '', 7]) {
      expect((await anonymous.call('POST', '/public/invitation-refusals', { token })).status).toBe(
        204,
      );
    }
  });

  test('[route:POST /access/connector-bindings] is refused to anything the proxy role did not sign', async ({
    owner,
  }) => {
    const answer = await owner.call('POST', '/access/connector-bindings', {
      jti: 'forged',
      clientId: 'https://example.com/client.json',
      clientName: 'Forged',
    });

    expect(answer.status).toBe(403);
  });

  test('refuses a call with no token as if nothing were there', async ({ anonymous }) => {
    const answer = await anonymous.call<{ code: string }>('GET', '/knowledge/notebooks');

    expect(answer.status).toBe(404);
    expect(answer.body.code).toBe('FORBIDDEN');
  });
});
