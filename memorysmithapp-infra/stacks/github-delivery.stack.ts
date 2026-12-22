/**
 * What lets a pipeline deliver: GitHub Actions, and GitLab CI/CD on a fork there.
 *
 * No AWS key is stored anywhere. A run of a workflow asks GitHub for a token
 * signed by GitHub's OIDC provider, which says which repository and which
 * GitHub environment it runs for, and exchanges it for credentials of one of
 * the two roles below, valid for the run. A role is assumed only by a run of
 * THIS repository in the GitHub environment of the same name, so a fork, a
 * pull request from one or another repository cannot assume either, and a run
 * outside the environment `production` cannot assume the role of production.
 *
 * Each environment lives in an account of its own (#679), and each account has
 * one stack, which declares its OIDC provider (an account has one per issuer)
 * and the role of the environment it holds. It is deployed once, by hand, from
 * a workstation, like every bootstrap, from a synth of that environment. When
 * both environments name one account, as an older installation may, the stack
 * of production declares both roles.
 *
 * What a role may do is what a delivery does: assume the roles `cdk bootstrap`
 * created, which deploy, and read whether the sending identity is verified.
 * Staging may also do what its suites do after the deploy — the adapter tests
 * against its tables and bucket, the functional suite's accounts in its pool,
 * and the maintenance jobs, the run that rebuilds its link graph included —
 * and every one of those permissions names staging. Production may do one
 * thing besides delivering: start and follow the run that rebuilds its link
 * graph, which reads and writes under a role of its own, so the role of
 * production still reaches no table, bucket or pool.
 * A role deploys through the bootstrap roles of its own account, which can
 * change anything there and nothing in another account.
 */

import { CfnOutput, Duration, Stack, type StackProps } from 'aws-cdk-lib';
import * as iam from 'aws-cdk-lib/aws-iam';
import type { Construct } from 'constructs';
import {
  edgeSecretName,
  GITHUB_ISSUER,
  physicalName,
  stackId,
  trustOf,
  type EnvironmentConfig,
} from '../config/environments.js';

export { GITHUB_ISSUER } from '../config/environments.js';

/** Where the adapter cases of staging write: subscriptions of time zero. */
export const ADAPTER_SUBSCRIPTIONS = 's/0000000000*';

export interface GithubDeliveryStackProps extends StackProps {
  /** `owner/name`: the one repository whose runs may assume the roles. */
  readonly repository: string;
  /** What the `sub` of its tokens starts with, ids included when GitHub signs them so. */
  readonly subject: string;
  /** The environments whose account this stack is deployed to: one, or both when they share it. */
  readonly production?: EnvironmentConfig;
  readonly staging?: EnvironmentConfig;
}

/**
 * The role of one environment of an installation (#342). Its OIDC provider
 * belongs to the account and is created by `install`, so no stack of an
 * installation owns what another one trusts.
 */
export interface InstallationDeliveryStackProps extends StackProps {
  readonly environment: EnvironmentConfig;
}

export class InstallationDeliveryStack extends Stack {
  readonly role: iam.Role;

  constructor(scope: Construct, id: string, props: InstallationDeliveryStackProps) {
    super(scope, id, props);
    const { environment } = props;
    if (!environment.oidcProviderArn) {
      throw new Error('The delivery role of an installation needs the context oidcProviderArn.');
    }
    const trust = trustOf(environment);
    const reprojection = physicalName(environment, 'mv-reproject-links');
    const arn = (service: string, resource: string): string =>
      `arn:${this.partition}:${service}:${this.region}:${this.account}:${resource}`;

    this.role = new iam.Role(this, 'Role', {
      roleName: physicalName(environment, 'memorysmith-delivery'),
      description: `Assumed by the pipeline of ${environment.repository} for ${environment.name}.`,
      maxSessionDuration: Duration.hours(2),
      assumedBy: new iam.WebIdentityPrincipal(environment.oidcProviderArn, {
        StringEquals: { [`${trust.issuer}:aud`]: trust.audience },
        StringLike: { [`${trust.issuer}:sub`]: trust.subject },
      }),
    });
    this.role.addToPolicy(
      new iam.PolicyStatement({
        actions: ['sts:AssumeRole'],
        resources: [`arn:${this.partition}:iam::${this.account}:role/cdk-hnb659fds-*`],
      }),
    );
    // A delivery on the default endpoints reads back the hosts AWS gave.
    this.role.addToPolicy(
      new iam.PolicyStatement({
        actions: ['cloudformation:DescribeStacks'],
        resources: [arn('cloudformation', `stack/${stackId(environment, '*')}/*`)],
      }),
    );
    if (environment.hostedZoneName) {
      this.role.addToPolicy(
        new iam.PolicyStatement({
          actions: ['ses:GetEmailIdentity'],
          resources: [arn('ses', `identity/${environment.hostedZoneName}`)],
        }),
      );
    }
    // The rebuild of the link graph, started and followed as the workflow of
    // production maintenance and `pnpm tools data reproject-links` do (#668).
    this.role.addToPolicy(
      new iam.PolicyStatement({
        actions: ['states:StartExecution', 'states:ListMapRuns'],
        resources: [arn('states', `stateMachine:${reprojection}`)],
      }),
    );
    this.role.addToPolicy(
      new iam.PolicyStatement({
        actions: ['states:DescribeExecution', 'states:ListMapRuns', 'states:DescribeMapRun'],
        resources: [
          arn('states', `execution:${reprojection}:*`),
          arn('states', `mapRun:${reprojection}/*`),
        ],
      }),
    );
    // And the deletion of the versions models kept before #431, run in AWS (#434).
    this.role.addToPolicy(
      new iam.PolicyStatement({
        actions: ['lambda:InvokeFunction'],
        resources: [
          arn('lambda', `function:${physicalName(environment, 'mv-forget-model-versions')}`),
        ],
      }),
    );
    // The secrets `deliver` carries from the variables of the pipeline into
    // Secrets Manager (#395, #396), and no other: only names of this
    // installation and environment, which Secrets Manager suffixes.
    this.role.addToPolicy(
      new iam.PolicyStatement({
        actions: [
          'secretsmanager:GetSecretValue',
          'secretsmanager:CreateSecret',
          'secretsmanager:PutSecretValue',
          'secretsmanager:TagResource',
        ],
        resources: [
          arn('secretsmanager', `secret:${physicalName(environment, 'memorysmith-*')}-*`),
        ],
      }),
    );
    // The edge secret of the WAF, which `deliver` writes once (#709).
    this.role.addToPolicy(edgeSecretStatement(arn, environment));
    new CfnOutput(this, 'RoleArn', { value: this.role.roleArn });
  }
}

/**
 * What a delivery may do with the parameter that holds the edge secret of the
 * WAF (#709, ADR-040): read whether it exists, and write it the first time,
 * tagged; that one name and no other.
 */
function edgeSecretStatement(
  arn: (service: string, resource: string) => string,
  environment: EnvironmentConfig,
): iam.PolicyStatement {
  return new iam.PolicyStatement({
    actions: ['ssm:GetParameter', 'ssm:PutParameter', 'ssm:AddTagsToResource'],
    resources: [arn('ssm', `parameter/${edgeSecretName(environment)}`)],
  });
}

export class GithubDeliveryStack extends Stack {
  readonly roles: Partial<Record<'production' | 'staging', iam.Role>>;

  constructor(scope: Construct, id: string, props: GithubDeliveryStackProps) {
    super(scope, id, props);

    const provider = new iam.OidcProviderNative(this, 'GithubProvider', {
      url: `https://${GITHUB_ISSUER}`,
      clientIds: ['sts.amazonaws.com'],
    });

    const arn = (service: string, resource: string): string =>
      `arn:${this.partition}:${service}:${this.region}:${this.account}:${resource}`;

    const roleOf = (environment: EnvironmentConfig): iam.Role => {
      const role = new iam.Role(
        this,
        `${environment.name === 'production' ? 'Production' : 'Staging'}Role`,
        {
          roleName: physicalName(environment, 'memorysmith-github'),
          description: `Assumed by GitHub Actions of ${props.repository} in its ${environment.name} environment.`,
          maxSessionDuration: Duration.hours(2),
          assumedBy: new iam.WebIdentityPrincipal(provider.openIdConnectProviderArn, {
            StringEquals: {
              [`${GITHUB_ISSUER}:aud`]: 'sts.amazonaws.com',
              // The repository AND the GitHub environment: a branch, a pull
              // request or a tag alone never matches.
              [`${GITHUB_ISSUER}:sub`]: `${props.subject}:environment:${environment.name}`,
            },
          }),
        },
      );
      // What deploys: the roles `cdk bootstrap` created in this account.
      role.addToPolicy(
        new iam.PolicyStatement({
          actions: ['sts:AssumeRole'],
          resources: [`arn:${this.partition}:iam::${this.account}:role/cdk-hnb659fds-*`],
        }),
      );
      // A delivery reads the version its environment serves off the tags of
      // its stacks before it builds (#668), and staging its outputs after.
      role.addToPolicy(
        new iam.PolicyStatement({
          actions: ['cloudformation:DescribeStacks'],
          resources: [arn('cloudformation', `stack/${stackId(environment, '*')}/*`)],
        }),
      );
      // The wait of a delivery reads whether the sending identity is verified.
      role.addToPolicy(
        new iam.PolicyStatement({
          actions: ['ses:GetEmailIdentity'],
          resources: [arn('ses', `identity/${environment.hostedZoneName ?? ''}`)],
        }),
      );
      // The client secrets of Google and Microsoft (#705), which `deliver`
      // carries from the GitHub environment into Secrets Manager, and no other
      // secret: only names of this environment, which Secrets Manager suffixes.
      role.addToPolicy(
        new iam.PolicyStatement({
          actions: [
            'secretsmanager:GetSecretValue',
            'secretsmanager:CreateSecret',
            'secretsmanager:PutSecretValue',
            'secretsmanager:TagResource',
          ],
          resources: [
            arn(
              'secretsmanager',
              `secret:${physicalName(environment, 'memorysmith-*-client-secret')}-*`,
            ),
          ],
        }),
      );
      // The edge secret of the WAF, which `deliver` writes once (#709).
      role.addToPolicy(edgeSecretStatement(arn, environment));
      return role;
    };

    const production = props.production ? roleOf(props.production) : undefined;
    const staging = props.staging ? roleOf(props.staging) : undefined;
    this.roles = { ...(production ? { production } : {}), ...(staging ? { staging } : {}) };

    /**
     * Start and follow the run that rebuilds the link graph of one
     * environment, and nothing else: the run reads and writes under a role of
     * its own (#311), so a role that starts it reaches no table and no bucket.
     */
    const followReprojection = (role: iam.Role, environment: EnvironmentConfig): void => {
      const reprojection = physicalName(environment, 'mv-reproject-links');
      role.addToPolicy(
        new iam.PolicyStatement({
          actions: ['states:StartExecution', 'states:ListMapRuns'],
          resources: [arn('states', `stateMachine:${reprojection}`)],
        }),
      );
      role.addToPolicy(
        new iam.PolicyStatement({
          actions: ['states:DescribeExecution', 'states:ListMapRuns', 'states:DescribeMapRun'],
          resources: [
            arn('states', `execution:${reprojection}:*`),
            arn('states', `mapRun:${reprojection}/*`),
          ],
        }),
      );
    };

    /**
     * Invoke the function that deletes the versions models kept before #431,
     * and nothing else: it deletes under a role of its own (#434), so a role
     * that invokes it reaches no table and no bucket for it.
     */
    const forgetVersions = (role: iam.Role, environment: EnvironmentConfig): void => {
      role.addToPolicy(
        new iam.PolicyStatement({
          actions: ['lambda:InvokeFunction'],
          resources: [
            arn('lambda', `function:${physicalName(environment, 'mv-forget-model-versions')}`),
          ],
        }),
      );
    };

    // ---- What production runs besides a delivery ---------------------------

    // The rebuild of its link graph, and the deletion of the versions models
    // kept before #431, which a person starts by hand from the workflow of
    // production maintenance, a report unless they ask to apply.
    if (production && props.production) {
      followReprojection(production, props.production);
      forgetVersions(production, props.production);
      // After its delivery, whether a client of the pool admits the password,
      // which fails the release (#705): it reads the clients, and nothing else.
      production.addToPolicy(
        new iam.PolicyStatement({
          actions: ['cognito-idp:DescribeUserPoolClient'],
          resources: [arn('cognito-idp', 'userpool/*')],
        }),
      );
    }
    if (!staging || !props.staging) return;
    // Staging runs the same function, so it validates what production runs.
    forgetVersions(staging, props.staging);

    // ---- What only staging runs after its deploy ---------------------------

    const env = props.staging;

    /**
     * The adapter tests and the maintenance jobs, against the tables and the
     * bucket of staging: every case writes under a subscription of its own,
     * and a job writes only with `--apply`. Delete too, because the case of
     * the purge destroys what it wrote (RN-KNW-047).
     *
     * Never on the trail (INV-06): no case and no job alters or removes an
     * entry of it, so the Deny below holds in staging what the tables hold in
     * production, and a Deny cannot be undone by a grant written later.
     */
    const tables = arn('dynamodb', `table/mv-*-${env.name}`);
    staging.addToPolicy(
      new iam.PolicyStatement({
        actions: [
          'dynamodb:DescribeTable',
          'dynamodb:GetItem',
          'dynamodb:BatchGetItem',
          'dynamodb:PutItem',
          'dynamodb:UpdateItem',
          'dynamodb:DeleteItem',
          'dynamodb:Query',
          'dynamodb:Scan',
          'dynamodb:BatchWriteItem',
          'dynamodb:TransactWriteItems',
          'dynamodb:ConditionCheckItem',
        ],
        resources: [tables, `${tables}/index/*`],
      }),
    );
    const trail = arn('dynamodb', `table/mv-audit-${env.name}`);
    staging.addToPolicy(
      new iam.PolicyStatement({
        effect: iam.Effect.DENY,
        actions: ['dynamodb:UpdateItem', 'dynamodb:DeleteItem', 'dynamodb:BatchWriteItem'],
        resources: [trail, `${trail}/index/*`],
      }),
    );
    const content = `arn:${this.partition}:s3:::${stackId(env, 'Data').toLowerCase()}-contentbucket*`;
    staging.addToPolicy(
      new iam.PolicyStatement({
        actions: ['s3:GetObject', 's3:GetObjectVersion', 's3:PutObject', 's3:DeleteObject'],
        resources: [`${content}/*`],
      }),
    );
    // Destroying a revision only under the subscriptions the adapter cases
    // mint, whose identifier is a ULID of time zero (INV-08): the purge worker
    // is the one principal that destroys a revision of anybody else.
    staging.addToPolicy(
      new iam.PolicyStatement({
        actions: ['s3:DeleteObjectVersion'],
        resources: [`${content}/${ADAPTER_SUBSCRIPTIONS}`],
      }),
    );
    staging.addToPolicy(
      new iam.PolicyStatement({
        actions: ['s3:ListBucket', 's3:ListBucketVersions'],
        resources: [content],
      }),
    );

    // The run that rebuilds the link graph of staging, started and followed
    // by the command (#311): the run itself acts under a role of its own.
    followReprojection(staging, env);

    // The document that names the functional suite to the connector, on the site of staging.
    staging.addToPolicy(
      new iam.PolicyStatement({
        actions: ['s3:PutObject'],
        resources: [
          `arn:${this.partition}:s3:::${stackId(env, 'Frontend').toLowerCase()}-sitebucket*/functional/*`,
        ],
      }),
    );
    // The accounts of a functional run, created, signed in and deleted by the
    // run itself, and only in a pool that says it is staging.
    staging.addToPolicy(
      new iam.PolicyStatement({
        actions: [
          'cognito-idp:AdminCreateUser',
          'cognito-idp:AdminSetUserPassword',
          'cognito-idp:AdminAddUserToGroup',
          'cognito-idp:AdminInitiateAuth',
          'cognito-idp:AdminGetUser',
          'cognito-idp:AdminDeleteUser',
        ],
        resources: [arn('cognito-idp', 'userpool/*')],
        conditions: { StringEquals: { 'aws:ResourceTag/app:environment': env.name } },
      }),
    );
  }
}
