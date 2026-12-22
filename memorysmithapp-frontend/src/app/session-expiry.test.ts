/**
 * Signing out takes one click (#705).
 *
 * `signOut()` clears the tokens and sends the browser to the logout of the
 * pool, and the page stays alive until it goes. A request leaving in that
 * moment found no token, the session read as expired, and its navigation to
 * the sign-in replaced the one to `/logout`: the pool's session survived, and
 * the sign-in that followed took the same account straight back.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AuthConfig } from '../shared/auth/oauth';

const config: AuthConfig = {
  domain: 'https://auth.example.test',
  clientId: 'client',
  redirectUri: 'https://app.example.test/auth/callback',
  scopes: 'openid email profile',
  lang: 'en',
  identityProvider: null,
};

function memoryStorage(): Storage {
  const items = new Map<string, string>();
  return {
    get length() {
      return items.size;
    },
    clear: () => items.clear(),
    getItem: (key) => items.get(key) ?? null,
    key: (index) => [...items.keys()][index] ?? null,
    removeItem: (key) => void items.delete(key),
    setItem: (key, value) => void items.set(key, value),
  };
}

let assign: ReturnType<typeof vi.fn>;

beforeEach(() => {
  // Each case starts from a page that has not begun to leave.
  vi.resetModules();
  vi.stubGlobal('localStorage', memoryStorage());
  vi.stubGlobal('sessionStorage', memoryStorage());
  assign = vi.fn();
  vi.stubGlobal('window', { location: { assign } });
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('a sign-out on its way to the logout of the pool', () => {
  it('is not cancelled by a request that finds no token', async () => {
    const { signOut } = await import('../shared/auth/oauth');
    const { endExpiredSession } = await import('./session-expiry');

    signOut(config);
    endExpiredSession();

    expect(assign).toHaveBeenCalledTimes(1);
    expect(new URL(String(assign.mock.calls[0]?.[0])).pathname).toBe('/logout');
    // Nor does it leave the mark of a session that ended on its own.
    expect(sessionStorage.getItem('memorysmith.signin.expired')).toBeNull();
  });

  it('is not replaced by a sign-in started on the way out', async () => {
    const { beginSignIn, signOut } = await import('../shared/auth/oauth');

    signOut(config);
    await beginSignIn(config, { chooseAccount: true });

    expect(assign).toHaveBeenCalledTimes(1);
    expect(new URL(String(assign.mock.calls[0]?.[0])).pathname).toBe('/logout');
  });

  it('leaves a session that really expired to send the person to the sign-in', async () => {
    const { endExpiredSession } = await import('./session-expiry');

    endExpiredSession();

    expect(assign).toHaveBeenCalledWith('/login');
  });
});
