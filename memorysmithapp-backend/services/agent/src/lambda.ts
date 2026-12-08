/**
 * AWS Lambda entrypoint for svc-agent. The Hono app is transport-agnostic;
 * this file is the only place that knows it runs on Lambda, and the only place
 * that wires the AWS-backed adapters.
 */

import { handle } from 'hono/aws-lambda';
import { createApp } from './app.js';
import { loadConfig } from './config.js';
import { secretsManagerResolver } from './secrets.aws.js';
import { sigV4Signer } from './connector-binding.aws.js';
import { buildConnectorBinder, buildToolAdapter, deploymentOf } from './main/composition-root.js';

const config = loadConfig();

/**
 * The composition root of svc-agent. The tool adapter reaches the core over
 * HTTPS with the caller's own token (ADR-005). The one call signed with the
 * IAM credentials of this function is the connector binding at /token, a
 * route of Access only this role may reach, which records which connector a
 * token was issued to and reaches no content (ADR-009).
 */
export const handler = handle(
  createApp(
    config,
    secretsManagerResolver(config.stateSecretId),
    buildToolAdapter(),
    buildConnectorBinder(sigV4Signer()),
    deploymentOf(),
  ),
);
