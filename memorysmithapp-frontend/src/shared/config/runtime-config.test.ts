/**
 * The configuration an environment publishes beside the bundle. One build
 * serves any environment, so a missing field has to stop the page at the door,
 * naming the field, rather than reach a screen as an empty origin.
 */

import { describe, expect, it } from 'vitest';
import {
  communityOn,
  connectorEndpoint,
  loadRuntimeConfig,
  parseRuntimeConfig,
  runtimeConfig,
} from './runtime-config';

const STAGING = {
  apiOrigin: 'https://api.stg.memorysmith.app/',
  connectorOrigin: 'https://mcp.stg.memorysmith.app/',
  uploadsOrigin: 'https://uploads.stg.memorysmith.app/',
  catalogOrigin: 'https://d111111abcdef8.cloudfront.net/',
  cognitoDomain: 'https://auth.stg.memorysmith.app',
  cognitoClientId: 'client-id',
  environment: 'staging',
  version: '0.6.0-rc.12+a1b2c3d',
};

describe('the runtime configuration', () => {
  it('reads every field, without a trailing slash on the origins', () => {
    expect(parseRuntimeConfig(STAGING)).toEqual({
      ...STAGING,
      apiOrigin: 'https://api.stg.memorysmith.app',
      connectorOrigin: 'https://mcp.stg.memorysmith.app',
      uploadsOrigin: 'https://uploads.stg.memorysmith.app',
      catalogOrigin: 'https://d111111abcdef8.cloudfront.net',
      identityProvider: null,
      community: true,
    });
  });

  it('turns the community off only when the installation says false', () => {
    expect(parseRuntimeConfig({ ...STAGING, community: false }).community).toBe(false);
    expect(parseRuntimeConfig({ ...STAGING, community: true }).community).toBe(true);
    // A configuration published before the field existed keeps it on.
    expect(parseRuntimeConfig(STAGING).community).toBe(true);
    expect(parseRuntimeConfig({ ...STAGING, community: 'false' }).community).toBe(true);
  });

  it("names the organization's provider only where the installation signs in through it alone (#395)", () => {
    expect(parseRuntimeConfig({ ...STAGING, identityProvider: 'Acme' }).identityProvider).toBe(
      'Acme',
    );
    expect(parseRuntimeConfig({ ...STAGING, identityProvider: '  ' }).identityProvider).toBeNull();
  });

  it('reads a configuration published before the uploads host existed (#241)', () => {
    const { uploadsOrigin: _absent, ...older } = STAGING;
    expect(parseRuntimeConfig(older).uploadsOrigin).toBeNull();
  });

  it('points a client at the path the connector answers on, not at its host (#180)', () => {
    expect(connectorEndpoint(parseRuntimeConfig(STAGING))).toBe(
      'https://mcp.stg.memorysmith.app/mcp',
    );
  });

  it('names the field that is missing', () => {
    const { cognitoClientId: _missing, ...rest } = STAGING;
    expect(() => parseRuntimeConfig(rest)).toThrow('"cognitoClientId"');
  });

  it('refuses an environment that does not exist', () => {
    expect(() => parseRuntimeConfig({ ...STAGING, environment: 'prod' })).toThrow('"prod"');
  });

  it('refuses what is not an object', () => {
    expect(() => parseRuntimeConfig('config')).toThrow('not an object');
  });

  it('is read from /config.json, never from the cache, and kept once loaded', async () => {
    const asked: Array<{ url: string; init: RequestInit | undefined }> = [];
    const config = await loadRuntimeConfig((async (
      url: string | URL | Request,
      init?: RequestInit,
    ) => {
      asked.push({ url: String(url), init });
      return new Response(JSON.stringify(STAGING), { status: 200 });
    }) as typeof fetch);

    expect(asked).toEqual([{ url: '/config.json', init: { cache: 'no-store' } }]);
    expect(config.environment).toBe('staging');
    expect(runtimeConfig()).toBe(config);
  });

  it('answers whether the community is on from the configuration loaded', async () => {
    const serve = (body: unknown) =>
      (async () => new Response(JSON.stringify(body), { status: 200 })) as typeof fetch;
    await loadRuntimeConfig(serve({ ...STAGING, community: false }));
    expect(communityOn()).toBe(false);
    await loadRuntimeConfig(serve(STAGING));
    expect(communityOn()).toBe(true);
  });

  it('says so when the environment publishes no configuration', async () => {
    await expect(
      loadRuntimeConfig((async () => new Response('', { status: 404 })) as typeof fetch),
    ).rejects.toThrow('404');
  });
});
