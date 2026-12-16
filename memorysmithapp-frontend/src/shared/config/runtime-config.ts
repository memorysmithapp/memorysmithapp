/**
 * The configuration of the environment the page was served from, read at
 * runtime from `/config.json`.
 *
 * It used to be compiled in from `.env.local`, which made the bundle of one
 * environment unusable in another, and forced the interface to be built between
 * two backend deploys, once the API it talks to existed. Now one build serves
 * any environment: the release of each one publishes this file beside the
 * bundle, and the page reads it before rendering anything.
 */

import type { DeploymentEnvironment } from '@memorysmithapp/contracts';

export interface RuntimeConfig {
  /** Where the product API answers, with no trailing slash. */
  readonly apiOrigin: string;
  /**
   * The origin of the connector of this environment, with no trailing slash.
   * It is the host, not the address a client is pointed at, which is
   * {@link connectorEndpoint}.
   */
  readonly connectorOrigin: string;
  /**
   * Where an assistant sends the parts of a file (#241, #244), with no
   * trailing slash, or `null` for a configuration published before it existed.
   */
  readonly uploadsOrigin: string | null;
  /**
   * Where anybody reads the community catalog, through the edge (#360), or
   * `null` for a configuration published before it existed: the API then.
   */
  readonly catalogOrigin: string | null;
  /**
   * Whether the installation serves the community catalog. An installation
   * that turns it off answers not-found on every route of it, so the interface
   * shows no trace of it. Only an explicit `false` turns it off: a
   * configuration published before the field existed keeps the community on.
   */
  readonly community: boolean;
  /** Where the sign-in page answers, with no trailing slash. */
  readonly cognitoDomain: string;
  /** The app client of the interface. */
  readonly cognitoClientId: string;
  /**
   * The organization's provider the sign-in goes straight to, when the
   * installation signs in only through it (#395), or `null` everywhere else.
   */
  readonly identityProvider: string | null;
  readonly environment: DeploymentEnvironment;
  readonly version: string;
}

const ENVIRONMENTS: readonly DeploymentEnvironment[] = ['production', 'staging', 'development'];

let loaded: RuntimeConfig | null = null;

function text(raw: Record<string, unknown>, key: keyof RuntimeConfig): string {
  const value = raw[key];
  if (typeof value !== 'string' || value.trim() === '') {
    throw new Error(`config.json has no "${key}", and the interface cannot start without it.`);
  }
  return value.trim();
}

/** A configuration, validated field by field, or an error naming what is missing. */
export function parseRuntimeConfig(raw: unknown): RuntimeConfig {
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) {
    throw new Error('config.json is not an object.');
  }
  const fields = raw as Record<string, unknown>;
  const environment = text(fields, 'environment');
  if (!ENVIRONMENTS.includes(environment as DeploymentEnvironment)) {
    throw new Error(`config.json names "${environment}", which is not an environment.`);
  }
  return {
    apiOrigin: text(fields, 'apiOrigin').replace(/\/$/, ''),
    connectorOrigin: text(fields, 'connectorOrigin').replace(/\/$/, ''),
    uploadsOrigin:
      typeof fields['uploadsOrigin'] === 'string' && fields['uploadsOrigin'].trim()
        ? fields['uploadsOrigin'].trim().replace(/\/$/, '')
        : null,
    catalogOrigin:
      typeof fields['catalogOrigin'] === 'string' && fields['catalogOrigin'].trim()
        ? fields['catalogOrigin'].trim().replace(/\/$/, '')
        : null,
    community: fields['community'] !== false,
    cognitoDomain: text(fields, 'cognitoDomain').replace(/\/$/, ''),
    cognitoClientId: text(fields, 'cognitoClientId'),
    identityProvider:
      typeof fields['identityProvider'] === 'string' && fields['identityProvider'].trim()
        ? fields['identityProvider'].trim()
        : null,
    environment: environment as DeploymentEnvironment,
    version: text(fields, 'version'),
  };
}

/**
 * Reads `/config.json`, once, before the application renders. It is never
 * cached by the browser: the file changes with every release of the
 * environment, and its name does not.
 */
export async function loadRuntimeConfig(fetchImpl: typeof fetch = fetch): Promise<RuntimeConfig> {
  const response = await fetchImpl('/config.json', { cache: 'no-store' });
  if (!response.ok) {
    throw new Error(`The configuration of this environment answered ${response.status}.`);
  }
  loaded = parseRuntimeConfig(await response.json());
  return loaded;
}

/** The configuration, for code that only runs once the application has started. */
export function runtimeConfig(): RuntimeConfig {
  if (!loaded) throw new Error('The runtime configuration was read before it was loaded.');
  return loaded;
}

/** The configuration when it is loaded, and null before, for code that may run either way. */
export function loadedRuntimeConfig(): RuntimeConfig | null {
  return loaded;
}

/**
 * Whether the community is on, for the screens that show it. The page renders
 * nothing before the configuration is loaded, so the answer before then is the
 * one of a configuration with no `community` field: on.
 */
export function communityOn(): boolean {
  return loaded?.community ?? true;
}

/**
 * The address a client is pointed at to reach the connector (RN-ACC-020): the
 * origin and the path the MCP server answers on. The welcome surface published
 * the origin alone, and a client given it found no server there (#180).
 */
export function connectorEndpoint(config: Pick<RuntimeConfig, 'connectorOrigin'>): string {
  return `${config.connectorOrigin}/mcp`;
}

/**
 * The Client ID of a client that publishes no metadata document of its own:
 * the URL of the one the connector's host publishes for it (#665).
 */
export function hostedClientId(
  config: Pick<RuntimeConfig, 'connectorOrigin'>,
  name: string,
): string {
  return `${config.connectorOrigin}/clients/${name}.json`;
}
