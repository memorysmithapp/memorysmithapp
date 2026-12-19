/**
 * What a command that acts as the platform administrator needs: the
 * environment it reaches, read from its stacks, and a session of the
 * administrator, signed in with the e-mail and password typed here and never
 * echoed. The routes of the platform reach no content (INV-12): every change
 * goes through them, with the domain and its trail, never into a table.
 */

import {
  AdminInitiateAuthCommand,
  CognitoIdentityProviderClient,
} from '@aws-sdk/client-cognito-identity-provider';
import { CloudFormationClient, DescribeStacksCommand } from '@aws-sdk/client-cloudformation';
import { createInterface, type Interface } from 'node:readline/promises';
import { declaredEnvironment, stackIdOf } from './environments.js';
import { ProductApi } from './product-api.js';

export function fail(message: string): never {
  console.error(message);
  process.exit(1);
}

export const say = (line: string): void => void process.stdout.write(`${line}\n`);

export interface PlatformEnvironment {
  readonly name: string;
  readonly region: string;
  readonly account: string | undefined;
  readonly userPoolId: string;
  readonly clientId: string;
  readonly apiOrigin: string;
  readonly siteOrigin: string;
  readonly api: ProductApi;
  readonly cognito: CognitoIdentityProviderClient;
}

/** The environment as its stacks describe it, the way `onboard` reads it. */
export async function platformEnvironment(name: string): Promise<PlatformEnvironment> {
  const declared = declaredEnvironment(name) ?? fail(`There is no environment "${name}".`);
  const region = declared.region ?? process.env['AWS_REGION'] ?? 'us-east-1';
  const cloudFormation = new CloudFormationClient({ region });
  const outputsOf = async (stack: string): Promise<Record<string, string | undefined>> => {
    const found = await cloudFormation.send(
      new DescribeStacksCommand({ StackName: stackIdOf(name, stack) }),
    );
    return Object.fromEntries(
      (found.Stacks?.[0]?.Outputs ?? []).map((output) => [output.OutputKey, output.OutputValue]),
    );
  };
  const identity = await outputsOf('Identity');
  const userPoolId = identity['UserPoolId'] ?? fail('The Identity stack has no UserPoolId output.');
  const clientId = identity['WebClientId'] ?? fail('The Identity stack has no WebClientId output.');
  const zone = declared.hostedZoneName;
  const apiHost = zone
    ? `api.${zone}`
    : ((await outputsOf('Api'))['ApiHost'] ?? fail('The Api stack has no ApiHost output.'));
  const siteHost = zone
    ? zone
    : ((await outputsOf('Frontend'))['SiteHost'] ??
      fail('The Frontend stack has no SiteHost output.'));
  const apiOrigin = `https://${apiHost}`;
  return {
    name,
    region,
    account: declared.account,
    userPoolId,
    clientId,
    apiOrigin,
    siteOrigin: `https://${siteHost}`,
    api: new ProductApi(apiOrigin),
    cognito: new CognitoIdentityProviderClient({ region }),
  };
}

/** Asking at the terminal, with a password asked without echo. */
export class Prompts {
  private readonly lines: Interface = createInterface({
    input: process.stdin,
    output: process.stdout,
    terminal: true,
  });

  async ask(question: string): Promise<string> {
    return (await this.lines.question(`  ${question}: `)).trim();
  }

  /**
   * A password, typed without echo: the output stream is muted while the
   * answer is typed, as `onboard` does it.
   */
  async askSecret(question: string): Promise<string> {
    const stream = process.stdout;
    const original = stream.write.bind(stream);
    stream.write(`  ${question}: `);
    stream.write = (() => true) as typeof stream.write;
    try {
      return await this.lines.question('');
    } finally {
      stream.write = original;
      stream.write('\n');
    }
  }

  close(): void {
    this.lines.close();
  }
}

/**
 * A session of the platform administrator: its e-mail and password asked at
 * the terminal, signed in on the client of the interface, and checked to be
 * the platform's before anything is asked of it.
 */
export async function adminSession(
  environment: PlatformEnvironment,
  prompts: Prompts,
): Promise<string> {
  const email = await prompts.ask('e-mail of the platform administrator');
  if (!email) fail('No administrator: nothing was done.');
  const password = await prompts.askSecret(`password for ${email}`);
  const auth = await environment.cognito.send(
    new AdminInitiateAuthCommand({
      UserPoolId: environment.userPoolId,
      ClientId: environment.clientId,
      AuthFlow: 'ADMIN_USER_PASSWORD_AUTH',
      AuthParameters: { USERNAME: email, PASSWORD: password },
    }),
  );
  if (auth.ChallengeName) {
    fail(
      `Cognito answered the challenge ${auth.ChallengeName}. Finish it at ${environment.siteOrigin} and run this again.`,
    );
  }
  const token = auth.AuthenticationResult?.AccessToken ?? fail('Signing in returned no token.');
  const session = await environment.api.call<{ user: { isPlatformAdmin: boolean } }>(
    'GET',
    '/access/session',
    token,
  );
  if (!session.user.isPlatformAdmin) fail(`${email} is not the platform administrator.`);
  return token;
}
