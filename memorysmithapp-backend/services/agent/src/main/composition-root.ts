/**
 * Composition root of svc-agent. It is the only file that knows the other
 * contexts are reachable over HTTP; the tool adapter above it knows only the
 * gateway ports (ADR-005).
 */

import {
  HttpAccessGateway,
  HttpAuditGateway,
  HttpDiscoveryGateway,
  HttpKnowledgeGateway,
  HttpWorkGateway,
} from '../adapters/http-gateways.js';
import {
  deploymentFromVariables,
  EDGE_SECRET_VARIABLE,
  edgeHeaders,
  type Deployment,
} from '@memorysmithapp/contracts';
import { McpToolAdapter } from '../mcp/tools.js';
import { SERVICE_VERSION } from '../mcp/environment.js';
import { communityOf } from '../config.js';
import { HttpConnectorBinder, type RequestSigner } from '../connector-binding.js';

function internalApiOrigin(env: NodeJS.ProcessEnv): string {
  const origin = (env['INTERNAL_API_ORIGIN'] ?? '').replace(/\/$/, '');
  if (!origin) {
    throw new Error('Missing required environment variable: INTERNAL_API_ORIGIN');
  }
  return origin;
}

/**
 * What every call to the core carries: where the WAF is in front, the core is
 * at the address API Gateway gave it and refuses a request without the header
 * of its distribution, which this function was given too (#709, ADR-040).
 */
function coreHeaders(env: NodeJS.ProcessEnv): Record<string, string> {
  return edgeHeaders(env[EDGE_SECRET_VARIABLE]);
}

/** The deployment this function runs in, as the infrastructure declared it (23.3). */
export function deploymentOf(env: NodeJS.ProcessEnv = process.env): Deployment {
  return deploymentFromVariables(env, SERVICE_VERSION);
}

export function buildToolAdapter(env: NodeJS.ProcessEnv = process.env): McpToolAdapter {
  const origin = internalApiOrigin(env);
  const headers = coreHeaders(env);
  return new McpToolAdapter(
    {
      access: new HttpAccessGateway(origin, headers),
      knowledge: new HttpKnowledgeGateway(origin, headers),
      discovery: new HttpDiscoveryGateway(origin, headers),
      audit: new HttpAuditGateway(origin, headers),
      work: new HttpWorkGateway(origin, headers),
    },
    deploymentOf(env),
    (env['UPLOADS_ORIGIN'] ?? '').replace(/\/$/, '') || null,
    communityOf(env),
    (env['SITE_ORIGIN'] ?? '').replace(/\/$/, '') || null,
  );
}

/** What the token endpoint binds a connector through, with requests signed by `sign`. */
export function buildConnectorBinder(
  sign: RequestSigner,
  env: NodeJS.ProcessEnv = process.env,
): HttpConnectorBinder {
  return new HttpConnectorBinder(internalApiOrigin(env), sign, fetch, coreHeaders(env));
}
