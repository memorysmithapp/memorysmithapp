/**
 * The credential the browser holds, across a silent refresh (RN-SUB-022).
 *
 * The defect this pins down had a two-hour fuse and no symptom: the access
 * token lives an hour, so the FIRST refresh succeeded and disarmed every one
 * after it by writing `null` over a refresh token valid for thirty days.
 * Cognito does not return `refresh_token` on a `grant_type=refresh_token`
 * exchange, and a missing field is not a revoked credential.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  beginSignIn,
  callbackFailure,
  claimsOf,
  clearRetry,
  completeSignIn,
  readableFailure,
  readTokens,
  refresh,
  SignInFailed,
  takeRetry,
  type AuthConfig,
} from './oauth';

const config: AuthConfig = {
  domain: 'https://auth.example.test',
  clientId: 'client',
  redirectUri: 'https://app.example.test/auth/callback',
  scopes: 'openid email profile',
  lang: 'en',
  identityProvider: null,
};

function memoryStorage(): Storage {
  const map = new Map<string, string>();
  return {
    get length() {
      return map.size;
    },
    clear: () => map.clear(),
    getItem: (key: string) => map.get(key) ?? null,
    key: (index: number) => [...map.keys()][index] ?? null,
    removeItem: (key: string) => void map.delete(key),
    setItem: (key: string, value: string) => void map.set(key, value),
  } as Storage;
}

/** What the browser holds after a successful sign-in. */
function signedIn(): void {
  localStorage.setItem(
    'memorysmith.tokens',
    JSON.stringify({
      accessToken: 'access-1',
      idToken: 'id-1',
      refreshToken: 'refresh-30-days',
      expiresAt: Date.now() - 1,
    }),
  );
}

/** What Cognito answers to a refresh: everything but the refresh token. */
function refreshed(): Response {
  return {
    ok: true,
    json: () => Promise.resolve({ access_token: 'access-2', id_token: 'id-2', expires_in: 3600 }),
  } as Response;
}

beforeEach(() => {
  vi.stubGlobal('localStorage', memoryStorage());
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('a silent refresh keeps the credential it was made with', () => {
  it('keeps the refresh token when the answer carries none', async () => {
    signedIn();
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(refreshed()));

    const tokens = await refresh(config);

    expect(tokens?.accessToken).toBe('access-2');
    expect(tokens?.refreshToken).toBe('refresh-30-days');
    expect(readTokens()?.refreshToken).toBe('refresh-30-days');
  });

  it('survives a second refresh, which is where the defect showed', async () => {
    signedIn();
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(refreshed()));

    await refresh(config);
    // The stored token has just been written with a fresh hour of life; a
    // second exchange is what a browser left open long enough performs.
    localStorage.setItem(
      'memorysmith.tokens',
      JSON.stringify({ ...readTokens(), expiresAt: Date.now() - 1 }),
    );
    const second = await refresh(config);

    expect(second?.refreshToken).toBe('refresh-30-days');
  });

  it('takes a rotated refresh token when the provider does send one', async () => {
    signedIn();
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue({
        ok: true,
        json: () =>
          Promise.resolve({
            access_token: 'access-2',
            id_token: 'id-2',
            refresh_token: 'rotated',
            expires_in: 3600,
          }),
      } as Response),
    );

    expect((await refresh(config))?.refreshToken).toBe('rotated');
  });

  it('refuses to refresh with nothing, instead of asking the provider', async () => {
    const fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock);

    expect(await refresh(config)).toBeNull();
    expect(fetchMock).not.toHaveBeenCalled();
  });
});

/** A token with these claims, unsigned: the browser reads, never verifies. */
function tokenWith(claims: Record<string, unknown>): string {
  const encode = (value: unknown) =>
    btoa(JSON.stringify(value)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
  return `${encode({ alg: 'none' })}.${encode(claims)}.`;
}

describe("an account held through the organization's provider (#395)", () => {
  it('is federated when the ID token names a linked identity, and only then', () => {
    expect(
      claimsOf(tokenWith({ sub: 'u', identities: [{ providerName: 'Acme', userId: 'x' }] }))
        ?.federated,
    ).toBe(true);
    expect(claimsOf(tokenWith({ sub: 'u', identities: [] }))?.federated).toBe(false);
    expect(claimsOf(tokenWith({ sub: 'u' }))?.federated).toBe(false);
  });

  it('goes straight to the provider when the installation names one, and to the pool otherwise', async () => {
    vi.stubGlobal('sessionStorage', memoryStorage());
    const assign = vi.fn();
    vi.stubGlobal('window', { location: { assign } });

    await beginSignIn({ ...config, identityProvider: 'Acme' });
    await beginSignIn(config);

    const [direct, own] = assign.mock.calls.map(([url]) => new URL(String(url)));
    expect(direct?.searchParams.get('identity_provider')).toBe('Acme');
    expect(own?.searchParams.has('identity_provider')).toBe(false);
  });
});

describe('choosing the account at Google or Microsoft (#705)', () => {
  it('asks the provider to let the person choose only when told to', async () => {
    vi.stubGlobal('sessionStorage', memoryStorage());
    const assign = vi.fn();
    vi.stubGlobal('window', { location: { assign } });

    await beginSignIn(config, { chooseAccount: true });
    await beginSignIn(config);

    const [chosen, first] = assign.mock.calls.map(([url]) => new URL(String(url)));
    expect(chosen?.searchParams.get('prompt')).toBe('select_account');
    expect(first?.searchParams.has('prompt')).toBe(false);
  });
});

describe('a refusal of the first federated sign-in (#395)', () => {
  it('reads the message, without the wrapping of Cognito', () => {
    expect(
      readableFailure(
        'PreSignUp failed with error ana@acme.example has no account in this installation: ask whoever operates it to prepare one. ',
      ),
    ).toBe(
      'ana@acme.example has no account in this installation: ask whoever operates it to prepare one.',
    );
  });

  it('keeps any other failure as it came', () => {
    expect(readableFailure('access_denied')).toBe('access_denied');
  });
});

describe('the failure the provider sends back to the callback (#730)', () => {
  it('names a consent the person declined at Microsoft, as Cognito forwards it', () => {
    expect(
      callbackFailure(
        'invalid_request',
        'The user has denied access to the scope requested by the client application.; error=access_denied',
      ),
    ).toEqual({ kind: 'declined' });
  });

  it('names a bare access_denied, with or without a description', () => {
    expect(callbackFailure('access_denied', null)).toEqual({ kind: 'declined' });
    expect(callbackFailure(null, 'access_denied')).toEqual({ kind: 'declined' });
  });

  it('keeps the message of a PreSignUp refusal, whatever the error', () => {
    expect(
      callbackFailure(
        'access_denied',
        'PreSignUp failed with error Only personal accounts are accepted. ',
      ),
    ).toEqual({ kind: 'provider', message: 'Only personal accounts are accepted.' });
  });

  it("keeps any other description as the provider's text", () => {
    expect(callbackFailure('access_denied', 'Refused by a functional case')).toEqual({
      kind: 'provider',
      message: 'Refused by a functional case',
    });
    expect(callbackFailure('invalid_request', null)).toEqual({
      kind: 'provider',
      message: 'invalid_request',
    });
    expect(
      callbackFailure('invalid_request', 'Something else went wrong; error=invalid_request'),
    ).toEqual({
      kind: 'provider',
      message: 'Something else went wrong; error=invalid_request',
    });
  });

  it('finds no failure when the provider sent none', () => {
    expect(callbackFailure(null, null)).toBeNull();
    expect(callbackFailure('', ' ')).toBeNull();
  });
});

describe('the exchange of the code says which failure it met (#730)', () => {
  it('a sign-in not started in this browser', async () => {
    vi.stubGlobal('sessionStorage', memoryStorage());
    const failed = await completeSignIn(config, 'code').catch((reason: unknown) => reason);
    expect(failed).toBeInstanceOf(SignInFailed);
    expect((failed as SignInFailed).failure).toEqual({ kind: 'notStarted' });
  });

  it('a code the provider refuses', async () => {
    vi.stubGlobal('sessionStorage', memoryStorage());
    sessionStorage.setItem('memorysmith.pkce', 'verifier');
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue({ ok: false } as Response));
    const failed = await completeSignIn(config, 'code').catch((reason: unknown) => reason);
    expect(failed).toBeInstanceOf(SignInFailed);
    expect((failed as SignInFailed).failure).toEqual({ kind: 'codeRefused' });
  });
});

describe('a provider that failed, rather than refused (#733)', () => {
  it('names server_error as Cognito forwards it from Microsoft', () => {
    expect(
      callbackFailure('server_error', 'Error response from Identity Provider; error=server_error'),
    ).toEqual({ kind: 'unavailable' });
    expect(
      callbackFailure(
        'invalid_request',
        'Error response from Identity Provider; error=server_error',
      ),
    ).toEqual({ kind: 'unavailable' });
  });

  it('names a bare server_error or temporarily_unavailable', () => {
    expect(callbackFailure('server_error', null)).toEqual({ kind: 'unavailable' });
    expect(callbackFailure('temporarily_unavailable', null)).toEqual({ kind: 'unavailable' });
    expect(callbackFailure(null, 'temporarily_unavailable')).toEqual({ kind: 'unavailable' });
  });

  it('starts again once, and again only after a sign-in completed', () => {
    vi.stubGlobal('sessionStorage', memoryStorage());
    expect(takeRetry()).toBe(true);
    expect(takeRetry()).toBe(false);
    expect(takeRetry()).toBe(false);
    clearRetry();
    expect(takeRetry()).toBe(true);
  });

  it('never starts again where the browser keeps nothing', () => {
    vi.stubGlobal('sessionStorage', {
      getItem: () => {
        throw new Error('storage disabled');
      },
      setItem: () => {
        throw new Error('storage disabled');
      },
      removeItem: () => undefined,
    } as unknown as Storage);
    expect(takeRetry()).toBe(false);
  });
});
