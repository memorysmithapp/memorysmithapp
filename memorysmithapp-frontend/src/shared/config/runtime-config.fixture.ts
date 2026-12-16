/**
 * The configuration of an installation, for a test that renders what depends
 * on it: loaded the way the page loads it, from a `/config.json` served here.
 */

import { loadRuntimeConfig, type RuntimeConfig } from './runtime-config';

export const TEST_CONFIG = {
  apiOrigin: 'https://api.test.invalid',
  connectorOrigin: 'https://mcp.test.invalid',
  cognitoDomain: 'https://auth.test.invalid',
  cognitoClientId: 'client-id',
  environment: 'development',
  version: '0.0.0-test',
} as const;

/** Loads a configuration with the community on or off. */
export function loadTestConfig(community: boolean): Promise<RuntimeConfig> {
  const body = JSON.stringify({ ...TEST_CONFIG, community });
  return loadRuntimeConfig((async () => new Response(body, { status: 200 })) as typeof fetch);
}
