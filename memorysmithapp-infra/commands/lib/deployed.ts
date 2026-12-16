/**
 * What an installation has deployed that its variables alone decide, and
 * whether a delivery takes it away without saying so.
 *
 * The variables of a delivery are checked against one another before it
 * builds, and the steps of a version against the version served; neither sees
 * what the installation holds now. A delivery missing the variables of its
 * identity provider, of its relay or of its community is a valid installation
 * with none of them, and would remove the one it has: the people who sign in
 * only through the provider would be locked out, the mail would leave another
 * way, and the catalog would close. Such a delivery is refused unless the
 * variables say the removal is meant: `SIGN_IN=password`, `MAIL=ses`,
 * `COMMUNITY=off`.
 *
 * What is deployed is read through the lookup role `cdk bootstrap` created,
 * which reads and writes nothing else, so the delivery role of a fork needs no
 * new permission.
 */

import {
  CloudFormationClient,
  DescribeStacksCommand,
  ListStackResourcesCommand,
  type StackResourceSummary,
} from '@aws-sdk/client-cloudformation';
import {
  CognitoIdentityProviderClient,
  DescribeIdentityProviderCommand,
  DescribeUserPoolCommand,
  ListIdentityProvidersCommand,
} from '@aws-sdk/client-cognito-identity-provider';
import { AssumeRoleCommand, STSClient } from '@aws-sdk/client-sts';
import type { EnvironmentConfig } from '../../config/environments.js';

/** What an installation holds of what its variables alone decide. */
export interface DeployedState {
  /** The provider of the organization, by the name Cognito keys it and its issuer. */
  readonly identityProvider: { readonly name: string; readonly issuer: string } | null;
  /** Whether every message of the pool leaves through the organization's relay. */
  readonly relay: boolean;
  /** Whether the installation keeps a community catalog. */
  readonly community: boolean;
}

export interface Removals {
  /** What this delivery would take away unasked: each one refuses it. */
  readonly refusals: readonly string[];
  /** What it keeps, in a way that will surprise somebody. */
  readonly warnings: readonly string[];
}

type Variables = Readonly<Record<string, string | undefined>>;

const said = (variables: Variables, name: string): string => variables[name]?.trim() ?? '';

/**
 * What a delivery of `environment`, built from `variables`, takes away from
 * what is `deployed`.
 */
export function removalsOf(
  deployed: DeployedState,
  environment: Pick<EnvironmentConfig, 'identityProvider' | 'relay' | 'community'>,
  variables: Variables,
): Removals {
  const refusals: string[] = [];
  const warnings: string[] = [];

  const held = deployed.identityProvider;
  const given = environment.identityProvider;
  if (held && !given && said(variables, 'SIGN_IN') !== 'password') {
    refusals.push(
      `This delivery removes the identity provider ${held.name}: whoever signs in only through it is locked out. ` +
        'To keep it, give the delivery its IDP_* variables; to sign in with passwords alone on purpose, set SIGN_IN=password.',
    );
  }
  if (held && given && held.name === given.name && held.issuer !== given.issuer) {
    warnings.push(
      `The identity provider keeps the name ${held.name} and moves from ${held.issuer} to ${given.issuer}: ` +
        'each person is linked to the provider by that name, so a sign-in through the new issuer is refused until the old link is removed. ' +
        'A new IDP_NAME links each person again on their next sign-in.',
    );
  }

  if (deployed.relay && !environment.relay && said(variables, 'MAIL') !== 'ses') {
    refusals.push(
      "This delivery removes the organization's mail relay: every message would leave through SES or Cognito instead. " +
        'To keep it, give the delivery MAIL=smtp and its SMTP_* variables; to drop it on purpose, set MAIL=ses.',
    );
  }

  if (deployed.community && !environment.community && said(variables, 'COMMUNITY') !== 'off') {
    refusals.push(
      'This delivery closes the community catalog: what was published there stops being read. ' +
        'To keep it, set COMMUNITY=on; to close it on purpose, set COMMUNITY=off.',
    );
  }

  return { refusals, warnings };
}

/** Where an installation's stacks live, and how they are named. */
export interface DeployedTarget {
  readonly account: string;
  readonly region: string;
  readonly stackId: (name: string) => string;
}

/** The lookup role `cdk bootstrap` creates in every account it bootstraps. */
export function lookupRoleArn(account: string, region: string): string {
  return `arn:aws:iam::${account}:role/cdk-hnb659fds-lookup-role-${account}-${region}`;
}

/**
 * What the installation holds now, or null when it has no identity stack yet,
 * which is a first delivery and takes nothing away.
 */
export async function readDeployed(target: DeployedTarget): Promise<DeployedState | null> {
  const { account, region } = target;
  const outputs = await new CloudFormationClient({ region })
    .send(new DescribeStacksCommand({ StackName: target.stackId('Identity') }))
    .then((answer) => answer.Stacks?.[0]?.Outputs ?? [])
    .catch((error: unknown) => {
      if ((error as Error).message?.includes('does not exist')) return null;
      throw error;
    });
  if (outputs === null) return null;
  const userPoolId = outputs.find((output) => output.OutputKey === 'UserPoolId')?.OutputValue;
  if (!userPoolId) throw new Error(`${target.stackId('Identity')} has no UserPoolId output.`);

  const assumed = await new STSClient({ region }).send(
    new AssumeRoleCommand({
      RoleArn: lookupRoleArn(account, region),
      RoleSessionName: 'deliver-deployed-state',
      DurationSeconds: 900,
    }),
  );
  const given = assumed.Credentials;
  if (!given?.AccessKeyId || !given.SecretAccessKey) {
    throw new Error('The lookup role gave no credentials.');
  }
  const credentials = {
    accessKeyId: given.AccessKeyId,
    secretAccessKey: given.SecretAccessKey,
    ...(given.SessionToken ? { sessionToken: given.SessionToken } : {}),
  };

  const cognito = new CognitoIdentityProviderClient({ region, credentials });
  const providers = await cognito.send(
    new ListIdentityProvidersCommand({ UserPoolId: userPoolId, MaxResults: 60 }),
  );
  const oidc = (providers.Providers ?? []).find((each) => each.ProviderType === 'OIDC');
  let identityProvider: DeployedState['identityProvider'] = null;
  if (oidc?.ProviderName) {
    const described = await cognito.send(
      new DescribeIdentityProviderCommand({
        UserPoolId: userPoolId,
        ProviderName: oidc.ProviderName,
      }),
    );
    identityProvider = {
      name: oidc.ProviderName,
      issuer: (described.IdentityProvider?.ProviderDetails?.['oidc_issuer'] ?? '').replace(
        /\/+$/,
        '',
      ),
    };
  }
  const pool = await cognito.send(new DescribeUserPoolCommand({ UserPoolId: userPoolId }));
  const relay = Boolean(pool.UserPool?.LambdaConfig?.CustomEmailSender?.LambdaArn);

  const cloudFormation = new CloudFormationClient({ region, credentials });
  const resources: StackResourceSummary[] = [];
  let next: string | undefined;
  do {
    const page = await cloudFormation
      .send(new ListStackResourcesCommand({ StackName: target.stackId('Api'), NextToken: next }))
      .catch((error: unknown) => {
        if ((error as Error).message?.includes('does not exist')) return null;
        throw error;
      });
    if (!page) break;
    resources.push(...(page.StackResourceSummaries ?? []));
    next = page.NextToken;
  } while (next);
  const community = resources.some(
    (resource) =>
      resource.ResourceType === 'AWS::CloudFront::Distribution' &&
      (resource.LogicalResourceId ?? '').startsWith('CatalogDistribution') &&
      resource.ResourceStatus !== 'DELETE_COMPLETE',
  );

  return { identityProvider, relay, community };
}
