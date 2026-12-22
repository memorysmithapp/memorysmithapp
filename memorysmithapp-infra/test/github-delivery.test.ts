/**
 * The roles GitHub Actions delivers with.
 * What these cases protect is what would otherwise be found in the account
 * itself: that no run outside this repository and the GitHub environment of the
 * same name can assume a role, and that what staging's suites may touch names
 * staging.
 */

import { Template } from 'aws-cdk-lib/assertions';
import { describe, expect, it } from 'vitest';
import { environmentOf } from '../config/environments.js';
import {
  ADAPTER_SUBSCRIPTIONS,
  GITHUB_ISSUER,
  GithubDeliveryStack,
} from '../stacks/github-delivery.stack.js';
import { SOCIAL_CLIENTS, testApp } from './stacks.js';

const ENVIRONMENTS = {
  production: {
    account: '111111111111',
    region: 'us-east-1',
    hostedZoneName: 'memorysmith.app',
    hostedZoneId: 'ZPRODUCTION',
    socialProviders: SOCIAL_CLIENTS,
    delegations: [],
  },
  staging: {
    account: '111111111111',
    region: 'us-east-1',
    hostedZoneName: 'stg.memorysmith.app',
    hostedZoneId: 'ZSTAGING',
    socialProviders: SOCIAL_CLIENTS,
    delegations: [],
  },
};

function synth(): Template {
  const app = testApp({
    context: { environments: ENVIRONMENTS, alarmEmail: 'operator@example.com' },
  });
  const named = (name: string) =>
    environmentOf({
      tryGetContext: (key) => (key === 'environment' ? name : app.node.tryGetContext(key)),
    });
  const stack = new GithubDeliveryStack(app, 'MemorysmithGithubDelivery', {
    env: { account: '111111111111', region: 'us-east-1' },
    repository: 'memorysmithapp/memorysmithapp',
    subject: 'repo:memorysmithapp@311768902/memorysmithapp@1319284044',
    production: named('production'),
    staging: named('staging'),
  });
  return Template.fromStack(stack);
}

type Statement = {
  Effect?: string;
  Action: string | string[];
  Resource?: unknown;
  Condition?: Record<string, Record<string, string>>;
};

function roleNamed(template: Template, name: string): Record<string, unknown> {
  const roles = template.findResources('AWS::IAM::Role', { Properties: { RoleName: name } });
  const [role] = Object.values(roles);
  expect(role).toBeDefined();
  return role as Record<string, unknown>;
}

function policiesOf(template: Template, logicalPrefix: string): Statement[] {
  const policies = template.findResources('AWS::IAM::Policy');
  return Object.entries(policies)
    .filter(([id]) => id.startsWith(logicalPrefix))
    .flatMap(
      ([, policy]) =>
        (policy as { Properties: { PolicyDocument: { Statement: Statement[] } } }).Properties
          .PolicyDocument.Statement,
    );
}

const actionsOf = (statements: Statement[]): string[] =>
  statements.flatMap((statement) =>
    Array.isArray(statement.Action) ? statement.Action : [statement.Action],
  );

describe('who may assume a role', () => {
  it('is a run of this repository in the GitHub environment of the same name, and nothing else', () => {
    const template = synth();
    for (const environment of ['production', 'staging']) {
      const role = roleNamed(template, `memorysmith-github-${environment}`) as {
        Properties: { AssumeRolePolicyDocument: { Statement: Statement[] } };
      };
      const [trust] = role.Properties.AssumeRolePolicyDocument.Statement;
      expect(trust?.Action).toBe('sts:AssumeRoleWithWebIdentity');
      expect(trust?.Condition).toEqual({
        StringEquals: {
          [`${GITHUB_ISSUER}:aud`]: 'sts.amazonaws.com',
          [`${GITHUB_ISSUER}:sub`]: `repo:memorysmithapp@311768902/memorysmithapp@1319284044:environment:${environment}`,
        },
      });
    }
  });

  it('trusts the one provider of GitHub, and no account', () => {
    const template = synth();
    template.resourceCountIs('AWS::IAM::OIDCProvider', 1);
    template.hasResourceProperties('AWS::IAM::OIDCProvider', {
      Url: `https://${GITHUB_ISSUER}`,
      ClientIdList: ['sts.amazonaws.com'],
    });
    const trusts = Object.values(template.findResources('AWS::IAM::Role')).flatMap(
      (role) =>
        (
          role as {
            Properties: { AssumeRolePolicyDocument: { Statement: { Principal: unknown }[] } };
          }
        ).Properties.AssumeRolePolicyDocument.Statement,
    );
    for (const trust of trusts) {
      expect(JSON.stringify(trust.Principal)).not.toContain(':root');
    }
  });
});

describe('what a role may do', () => {
  it('deploys through the bootstrap roles of this account in both environments', () => {
    const template = synth();
    for (const prefix of ['ProductionRole', 'StagingRole']) {
      const statements = policiesOf(template, prefix);
      expect(statements).toContainEqual(
        expect.objectContaining({
          Action: 'sts:AssumeRole',
          Resource: {
            'Fn::Join': [
              '',
              ['arn:', { Ref: 'AWS::Partition' }, ':iam::111111111111:role/cdk-hnb659fds-*'],
            ],
          },
        }),
      );
    }
  });

  it('lets production deliver, start its reprojection, invoke the deletion of old versions, read the clients of its pool and write the edge secret of the WAF, and nothing more: no table, bucket or account', () => {
    const actions = actionsOf(policiesOf(synth(), 'ProductionRole'));
    expect([...new Set(actions)].sort()).toEqual([
      'cloudformation:DescribeStacks',
      'cognito-idp:DescribeUserPoolClient',
      'lambda:InvokeFunction',
      'secretsmanager:CreateSecret',
      'secretsmanager:GetSecretValue',
      'secretsmanager:PutSecretValue',
      'secretsmanager:TagResource',
      'ses:GetEmailIdentity',
      'ssm:AddTagsToResource',
      'ssm:GetParameter',
      'ssm:PutParameter',
      'states:DescribeExecution',
      'states:DescribeMapRun',
      'states:ListMapRuns',
      'states:StartExecution',
      'sts:AssumeRole',
    ]);
  });

  it('writes only the client secrets of Google and Microsoft of its own environment (#705)', () => {
    for (const [prefix, own, other] of [
      ['ProductionRole', 'production', 'staging'],
      ['StagingRole', 'staging', 'production'],
    ] as const) {
      const statements = policiesOf(synth(), prefix).filter((statement) =>
        actionsOf([statement]).some((action) => action.startsWith('secretsmanager:')),
      );
      expect(statements).toHaveLength(1);
      const reach = JSON.stringify(statements[0]?.Resource);
      expect(reach).toContain(`secret:memorysmith-*-client-secret-${own}-*`);
      expect(reach).not.toContain(other);
    }
  });

  it('writes only the edge secret of the WAF of its own environment (#709)', () => {
    for (const [prefix, own, other] of [
      ['ProductionRole', 'production', 'staging'],
      ['StagingRole', 'staging', 'production'],
    ] as const) {
      const statements = policiesOf(synth(), prefix).filter((statement) =>
        actionsOf([statement]).some((action) => action.startsWith('ssm:')),
      );
      expect(statements).toHaveLength(1);
      const reach = JSON.stringify(statements[0]?.Resource);
      expect(reach).toContain(`parameter/memorysmith-edge-secret-${own}`);
      expect(reach).not.toContain(other);
    }
  });

  it('reads the stacks of its own environment, for the version they serve (#668)', () => {
    for (const [prefix, own, other] of [
      ['ProductionRole', 'Production', 'Staging'],
      ['StagingRole', 'Staging', 'Production'],
    ] as const) {
      const statements = policiesOf(synth(), prefix).filter((statement) =>
        actionsOf([statement]).includes('cloudformation:DescribeStacks'),
      );
      expect(statements).toHaveLength(1);
      const reach = JSON.stringify(statements[0]?.Resource);
      expect(reach).toContain(`stack/Memorysmith${own}*/*`);
      expect(reach).not.toContain(other);
    }
  });

  it('starts and follows the run that rebuilds the link graph of production, and no other', () => {
    const statements = policiesOf(synth(), 'ProductionRole').filter((statement) =>
      actionsOf([statement]).some((action) => action.startsWith('states:')),
    );
    const reach = JSON.stringify(statements.map((statement) => statement.Resource));
    expect(reach).toContain('stateMachine:mv-reproject-links-production');
    expect(reach).toContain('execution:mv-reproject-links-production:*');
    expect(reach).toContain('mapRun:mv-reproject-links-production/*');
    expect(reach).not.toMatch(/staging/);
  });

  it('invokes the one function that deletes the versions models kept before #431, of its own environment (#434)', () => {
    for (const [prefix, own, other] of [
      ['ProductionRole', 'production', 'staging'],
      ['StagingRole', 'staging', 'production'],
    ] as const) {
      const statements = policiesOf(synth(), prefix).filter((statement) =>
        actionsOf([statement]).includes('lambda:InvokeFunction'),
      );
      expect(statements).toHaveLength(1);
      expect(actionsOf(statements)).toEqual(['lambda:InvokeFunction']);
      const reach = JSON.stringify(statements[0]?.Resource);
      expect(reach).toContain(`function:mv-forget-model-versions-${own}`);
      expect(reach).not.toContain(other);
    }
  });

  it('names staging in every table, bucket and stack its suites reach', () => {
    const statements = policiesOf(synth(), 'StagingRole');
    const reach = JSON.stringify(
      statements.filter((statement) => !actionsOf([statement]).includes('sts:AssumeRole')),
    );
    expect(reach).not.toMatch(/[Pp]roduction/);
    expect(reach).toContain('mv-*-staging');
    expect(reach).toContain('memorysmithstagingdata-contentbucket*');
  });

  it('starts and follows the run that rebuilds the link graph of staging, and no other (#311)', () => {
    const statements = policiesOf(synth(), 'StagingRole').filter((statement) =>
      actionsOf([statement]).some((action) => action.startsWith('states:')),
    );
    expect(actionsOf(statements).sort()).toEqual([
      'states:DescribeExecution',
      'states:DescribeMapRun',
      'states:ListMapRuns',
      'states:ListMapRuns',
      'states:StartExecution',
    ]);
    const reach = JSON.stringify(statements.map((statement) => statement.Resource));
    expect(reach).toContain('stateMachine:mv-reproject-links-staging');
    expect(reach).toContain('execution:mv-reproject-links-staging:*');
    expect(reach).not.toMatch(/production/);
  });

  it('touches the accounts of a user pool only when the pool says it is staging', () => {
    const cognito = policiesOf(synth(), 'StagingRole').find((statement) =>
      actionsOf([statement]).includes('cognito-idp:AdminCreateUser'),
    );
    expect(cognito?.Condition).toEqual({
      StringEquals: { 'aws:ResourceTag/app:environment': 'staging' },
    });
  });

  it('deletes nothing it did not write: no stack, table, bucket or pool', () => {
    const actions = actionsOf(policiesOf(synth(), 'StagingRole'));
    for (const forbidden of [
      'cloudformation:DeleteStack',
      'dynamodb:DeleteTable',
      's3:DeleteBucket',
      'cognito-idp:DeleteUserPool',
    ]) {
      expect(actions).not.toContain(forbidden);
    }
  });
});

/**
 * The purge worker is the one principal that removes an entry of the trail
 * and the one that destroys a revision (INV-06, INV-08). The roles of
 * delivery are principals too, so the guarantee is proved over them as well:
 * the template of the Api and the Projections is read by the case of
 * transfer-permissions, and this one reads the stack the roles live in (#321).
 */
describe('the trail and the revisions, for the roles of delivery', () => {
  const reachOf = (statement: Statement) => JSON.stringify(statement.Resource);

  it('never lets staging alter or remove an entry of the trail', () => {
    const statements = policiesOf(synth(), 'StagingRole');
    const denied = statements.find(
      (statement) => statement.Effect === 'Deny' && reachOf(statement).includes('mv-audit-staging'),
    );
    expect(actionsOf(denied ? [denied] : []).sort()).toEqual([
      'dynamodb:BatchWriteItem',
      'dynamodb:DeleteItem',
      'dynamodb:UpdateItem',
    ]);
  });

  it('destroys a revision only under the subscriptions the adapter cases mint', () => {
    const destroying = policiesOf(synth(), 'StagingRole').filter((statement) =>
      actionsOf([statement]).includes('s3:DeleteObjectVersion'),
    );
    expect(destroying).toHaveLength(1);
    expect(actionsOf(destroying)).toEqual(['s3:DeleteObjectVersion']);
    expect(reachOf(destroying[0] as Statement)).toContain(`/${ADAPTER_SUBSCRIPTIONS}`);
  });

  it('gives production neither, since it reaches no table or bucket', () => {
    const actions = actionsOf(policiesOf(synth(), 'ProductionRole'));
    for (const forbidden of [
      'dynamodb:UpdateItem',
      'dynamodb:DeleteItem',
      'dynamodb:BatchWriteItem',
      's3:DeleteObjectVersion',
    ]) {
      expect(actions).not.toContain(forbidden);
    }
  });
});

describe('environments in accounts of their own (#679)', () => {
  const separate = {
    production: { ...ENVIRONMENTS.production, account: '111111111111' },
    staging: { ...ENVIRONMENTS.staging, account: '222222222222' },
  };

  function synthOf(name: 'production' | 'staging'): Template {
    const app = testApp({
      context: { environments: separate, alarmEmail: 'operator@example.com' },
    });
    const environment = environmentOf({
      tryGetContext: (key) => (key === 'environment' ? name : app.node.tryGetContext(key)),
    });
    const stack = new GithubDeliveryStack(app, 'MemorysmithGithubDelivery', {
      env: { account: environment.account, region: 'us-east-1' },
      repository: 'memorysmithapp/memorysmithapp',
      subject: 'repo:memorysmithapp@311768902/memorysmithapp@1319284044',
      [name]: environment,
    });
    return Template.fromStack(stack);
  }

  const roleNames = (template: Template): unknown[] =>
    Object.values(template.findResources('AWS::IAM::Role')).map(
      (role) => (role as { Properties: { RoleName?: unknown } }).Properties.RoleName,
    );

  it('declares in the account of production its provider and the role of production alone', () => {
    const template = synthOf('production');
    template.resourceCountIs('AWS::IAM::OIDCProvider', 1);
    expect(roleNames(template)).toEqual(['memorysmith-github-production']);
  });

  it('declares in the account of staging its provider and the role of staging alone, with what its suites reach', () => {
    const template = synthOf('staging');
    template.resourceCountIs('AWS::IAM::OIDCProvider', 1);
    expect(roleNames(template)).toEqual(['memorysmith-github-staging']);
    const reach = JSON.stringify(policiesOf(template, 'StagingRole'));
    expect(reach).toContain(':iam::222222222222:role/cdk-hnb659fds-*');
    expect(reach).not.toContain('111111111111');
    expect(reach).toContain('mv-audit-staging');
  });
});
