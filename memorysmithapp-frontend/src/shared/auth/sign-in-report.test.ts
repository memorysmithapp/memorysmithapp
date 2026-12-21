import { afterEach, describe, expect, it, vi } from 'vitest';
import { reportSignInFailure } from './sign-in-report';

afterEach(() => vi.unstubAllGlobals());

describe('a sign-in that failed at the provider is told to the core (#735)', () => {
  it('sends the failure, the error and the description, without waiting', () => {
    const fetch = vi.fn().mockResolvedValue(new Response(null, { status: 204 }));
    vi.stubGlobal('fetch', fetch);

    reportSignInFailure(
      'https://api.example.test',
      'unavailable',
      'server_error',
      'Error response from Identity Provider; error=server_error',
    );

    expect(fetch).toHaveBeenCalledOnce();
    const [url, init] = fetch.mock.calls[0] as [string, RequestInit];
    expect(url).toBe('https://api.example.test/public/sign-in-failures');
    expect(init).toMatchObject({ method: 'POST', keepalive: true, credentials: 'omit' });
    expect(JSON.parse(init.body as string)).toEqual({
      failure: 'unavailable',
      error: 'server_error',
      description: 'Error response from Identity Provider; error=server_error',
    });
  });

  it('sends no more of the description than the core reads', () => {
    const fetch = vi.fn().mockResolvedValue(new Response(null, { status: 204 }));
    vi.stubGlobal('fetch', fetch);

    reportSignInFailure('https://api.example.test', 'provider', null, 'x'.repeat(5000));

    const body = JSON.parse((fetch.mock.calls[0] as [string, RequestInit])[1].body as string) as {
      description: string;
    };
    expect(body.description).toHaveLength(1000);
  });

  it('never fails the page, whatever the network does', () => {
    vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new TypeError('offline')));
    expect(() => reportSignInFailure('https://api.example.test', 'codeRefused')).not.toThrow();

    vi.stubGlobal(
      'fetch',
      vi.fn(() => {
        throw new TypeError('refused');
      }),
    );
    expect(() => reportSignInFailure('https://api.example.test', 'codeRefused')).not.toThrow();
  });

  it('sends nothing where the API is not known', () => {
    const fetch = vi.fn();
    vi.stubGlobal('fetch', fetch);
    reportSignInFailure(null, 'declined');
    expect(fetch).not.toHaveBeenCalled();
  });
});
