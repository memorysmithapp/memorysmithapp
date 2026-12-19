/**
 * Fails when a client of the delivered pool admits the password (#705).
 *
 *   pnpm -C memorysmithapp-infra check-sign-in --environment production
 *
 * The release workflow runs it after delivering production, before the tag:
 * memorysmith.app signs in only through Google and Microsoft, and the e-mail
 * and password of the functional suite exist only on the project's staging.
 * It reads, and changes nothing.
 */

import { CloudFormationClient, DescribeStacksCommand } from '@aws-sdk/client-cloudformation';
import {
  CognitoIdentityProviderClient,
  DescribeUserPoolClientCommand,
} from '@aws-sdk/client-cognito-identity-provider';
import { parseArgs } from 'node:util';
import { passwordAdmissions, type DeliveredClient } from './lib/sign-in-check.js';
import { stackIdOf } from './lib/teardown.js';

const { values } = parseArgs({ options: { environment: { type: 'string' } } });

function refuse(message: string): never {
  console.error(message);
  process.exit(1);
}

const environment = values.environment ?? refuse('Name the environment: --environment production.');
const stackName = stackIdOf(environment, 'Identity');
const described = await new CloudFormationClient({}).send(
  new DescribeStacksCommand({ StackName: stackName }),
);
const outputs = Object.fromEntries(
  (described.Stacks?.[0]?.Outputs ?? []).map((output) => [output.OutputKey, output.OutputValue]),
);
const userPoolId = outputs['UserPoolId'] ?? refuse(`${stackName} has no UserPoolId output.`);

const cognito = new CognitoIdentityProviderClient({});
const clients: DeliveredClient[] = [];
for (const [name, key] of [
  ['The client of the interface', 'WebClientId'],
  ['The client of the connector', 'ConnectorClientId'],
] as const) {
  const clientId = outputs[key] ?? refuse(`${stackName} has no ${key} output.`);
  const found = await cognito.send(
    new DescribeUserPoolClientCommand({ UserPoolId: userPoolId, ClientId: clientId }),
  );
  clients.push({
    name,
    supportedIdentityProviders: found.UserPoolClient?.SupportedIdentityProviders ?? [],
  });
}

const refusals = passwordAdmissions(clients);
if (refusals.length > 0) {
  refuse([`The pool of ${environment} admits a way in it must not:`, ...refusals].join('\n'));
}
process.stdout.write(
  `The pool of ${environment} admits ${clients.map((client) => `${client.name.toLowerCase()}: ${client.supportedIdentityProviders.join(', ')}`).join('; ')}.\n`,
);
