/**
 * An installation of somebody else (#342): what it refuses, the names it
 * produces, and what its stacks hold on each of the two DNS modes. The project's
 * own installation is held by the other suites, whose names these cases do not
 * touch.
 */

import { Stack } from 'aws-cdk-lib';
import { Match, Template } from 'aws-cdk-lib/assertions';
import { Table } from 'aws-cdk-lib/aws-dynamodb';
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import {
  bootstrapVerdict,
  DATA_TABLES,
  delegationProblem,
  DYNAMODB_KEY_ALIAS,
  hostsFromOutputs,
  humanSteps,
  leftBehindProblem,
  managedKeyExists,
  servicesMissingIn,
  sesSandboxLine,
  tablesLeftBehind,
} from '../commands/lib/install.js';
import { stackIdOf } from '../commands/lib/teardown.js';
import {
  environmentOf,
  physicalName,
  stackId,
  trustOf,
  type EnvironmentConfig,
} from '../config/environments.js';
import { entraTenantOf, PENDING_HOSTS, senderIgnored } from '../installation/index.js';
import { DataStack } from '../stacks/data.stack.js';
import { FrontendHostingStack, frontendOriginsOf } from '../stacks/frontend-hosting.stack.js';
import { IdentityStack } from '../stacks/identity.stack.js';
import { InstallationDeliveryStack } from '../stacks/github-delivery.stack.js';
import { NetworkStack } from '../stacks/network.stack.js';
import { appFor, stacksOf, testApp } from './stacks.js';

const VARIABLES = {
  INSTALLATION: 'acme',
  AWS_ACCOUNT_ID: '222222222222',
  AWS_REGION: 'eu-west-1',
  DOMAIN_NAME: 'notes.acme.example',
  HOSTED_ZONE_ID: 'ZACME',
};

const reader = (context: Record<string, unknown> = {}) => ({
  tryGetContext: (key: string) => ({ environment: 'staging', ...context })[key],
});

const installed = (
  variables: Record<string, string> = VARIABLES,
  context: Record<string, unknown> = {},
): EnvironmentConfig => environmentOf(reader(context), variables);

describe('the variables of an installation', () => {
  it('never reads the environments of cdk.json', () => {
    const environment = environmentOf(
      reader({ environments: { staging: { account: '111111111111', region: 'us-east-1' } } }),
      VARIABLES,
    );
    expect(environment.account).toBe('222222222222');
    expect(environment.region).toBe('eu-west-1');
    expect(environment.installation).toBe('acme');
  });

  it.each([
    ['AWS_ACCOUNT_ID', 'names no AWS_ACCOUNT_ID'],
    ['AWS_REGION', 'names no AWS_REGION'],
  ])('refuses an installation with no %s, with no fallback', (name, message) => {
    const variables: Record<string, string> = { ...VARIABLES };
    delete variables[name];
    expect(() => installed(variables)).toThrow(message);
  });

  it('refuses a domain with no zone', () => {
    expect(() => installed({ ...VARIABLES, HOSTED_ZONE_ID: '' })).toThrow('go together');
  });

  it('refuses a name a sign-in domain would refuse', () => {
    expect(() => installed({ ...VARIABLES, INSTALLATION: 'my-aws' })).toThrow('INSTALLATION');
    expect(() => installed({ ...VARIABLES, INSTALLATION: 'Acme' })).toThrow('INSTALLATION');
  });

  it('asks a fork for its repository, and the command path for none', () => {
    expect(() => installed({ ...VARIABLES, REPOSITORY_HOST: 'github' })).toThrow('REPOSITORY');
    expect(installed().repositoryHost).toBe('none');
  });

  it('asks production for who the budget of its account notifies', () => {
    expect(() => installed(VARIABLES, { environment: 'production' })).toThrow('ALARM_EMAIL');
  });

  it('takes SIGN_IN=password as no provider on purpose, and only with none declared', () => {
    expect(installed({ ...VARIABLES, SIGN_IN: 'password' }).identityProvider).toBeUndefined();
    expect(() =>
      installed({
        ...VARIABLES,
        SIGN_IN: 'password',
        IDP_NAME: 'Acme',
        IDP_ISSUER: 'https://sso.acme.example/realms/acme',
        IDP_CLIENT_ID: 'memorysmith',
      }),
    ).toThrow('SIGN_IN');
    expect(() => installed({ ...VARIABLES, SIGN_IN: 'idp' })).toThrow('no identity provider');
  });

  it('keeps no community unless COMMUNITY says on', () => {
    expect(installed().community).toBe(false);
    expect(installed({ ...VARIABLES, COMMUNITY: 'off' }).community).toBe(false);
    expect(installed({ ...VARIABLES, COMMUNITY: 'on' }).community).toBe(true);
    expect(() => installed({ ...VARIABLES, COMMUNITY: 'yes' })).toThrow('COMMUNITY');
  });

  it('holds the budget of the account wherever ALARM_EMAIL names somebody, at BUDGET or the default (#682)', () => {
    const address = { ALARM_EMAIL: 'ops@acme.example' };
    expect(installed({ ...VARIABLES, ...address }, { environment: 'production' }).budget).toEqual({
      limit: 3,
      address: 'ops@acme.example',
    });
    expect(installed({ ...VARIABLES, ...address, BUDGET: '40' }).budget).toEqual({
      limit: 40,
      address: 'ops@acme.example',
    });
    expect(installed({ ...VARIABLES, ...address, BUDGET: '0' }).budget).toBeUndefined();
    expect(installed().budget).toBeUndefined();
    expect(() => installed({ ...VARIABLES, ...address, BUDGET: 'forty' })).toThrow('BUDGET');
  });

  it('reads a delegation written flat, and refuses one that is not', () => {
    const delegations = 'stg:ns-1.awsdns-01.org,ns-2.awsdns-02.com';
    expect(installed({ ...VARIABLES, DNS_DELEGATIONS: delegations }).delegations).toEqual([
      { recordName: 'stg', nameServers: ['ns-1.awsdns-01.org', 'ns-2.awsdns-02.com'] },
    ]);
    expect(() => installed({ ...VARIABLES, DNS_DELEGATIONS: 'stg' })).toThrow('DNS_DELEGATIONS');
  });

  it('reads no identity provider unless the installation declares one (#395)', () => {
    expect(installed().identityProvider).toBeUndefined();
  });

  it("reads the organization's provider, with its defaults (#395)", () => {
    expect(
      installed({
        ...VARIABLES,
        IDP_NAME: 'Acme',
        IDP_ISSUER: 'https://sso.acme.example/realms/acme/',
        IDP_CLIENT_ID: 'memorysmith',
      }).identityProvider,
    ).toEqual({
      name: 'Acme',
      issuer: 'https://sso.acme.example/realms/acme',
      clientId: 'memorysmith',
      emailClaim: 'email',
      trustEmail: false,
      signIn: 'idp',
      quota: null,
      directory: null,
      secretVersion: null,
    });
  });

  it('refuses half a provider, and a choice of a provider nobody declared (#395)', () => {
    const provider = {
      ...VARIABLES,
      IDP_NAME: 'Acme',
      IDP_ISSUER: 'https://sso.acme.example/realms/acme',
      IDP_CLIENT_ID: 'memorysmith',
    };
    expect(() => installed({ ...VARIABLES, IDP_NAME: 'Acme' })).toThrow(
      'IDP_ISSUER, IDP_CLIENT_ID',
    );
    expect(() => installed({ ...VARIABLES, SIGN_IN: 'idp' })).toThrow('no identity provider');
    expect(() => installed({ ...provider, IDP_NAME: 'Acme Corp' })).toThrow('no space');
    expect(() => installed({ ...provider, IDP_ISSUER: 'http://sso' })).toThrow('IDP_ISSUER');
    expect(() => installed({ ...provider, SIGN_IN: 'password' })).toThrow('SIGN_IN');
    expect(() => installed({ ...provider, IDP_QUOTA: '5GB' })).toThrow('500MB, 1GB or 2GB');
    expect(() => installed({ ...VARIABLES, IDP_QUOTA: '1GB' })).toThrow('no identity provider');
    expect(
      installed({ ...provider, SIGN_IN: 'idp', IDP_QUOTA: '2GB' }, { idpSecretVersion: 'v-1' })
        .identityProvider,
    ).toMatchObject({
      signIn: 'idp',
      quota: '2GB',
      secretVersion: 'v-1',
    });
  });

  it('refuses what 0.31.0 removed, saying what to declare instead (#707)', () => {
    const provider = {
      ...VARIABLES,
      IDP_NAME: 'Acme',
      IDP_ISSUER: 'https://sso.acme.example/realms/acme',
      IDP_CLIENT_ID: 'memorysmith',
    };
    expect(() => installed({ ...provider, SIGN_IN: 'idp+password' })).toThrow(
      'declare SIGN_IN=idp or leave it out',
    );
    for (const first of ['request', 'prepared', 'automatic']) {
      expect(() => installed({ ...provider, IDP_FIRST_SIGN_IN: first })).toThrow(
        'Remove it, and set IDP_QUOTA',
      );
    }
    // Refused with no provider too: the variable is gone, whatever else is declared.
    expect(() => installed({ ...VARIABLES, IDP_FIRST_SIGN_IN: 'request' })).toThrow(
      'IDP_FIRST_SIGN_IN',
    );
  });

  it('asks a directory only where IDP_DIRECTORY names one of Entra ID (#707)', () => {
    const entra = {
      ...VARIABLES,
      IDP_NAME: 'Entra',
      IDP_ISSUER: 'https://login.microsoftonline.com/tenant-1/v2.0',
      IDP_CLIENT_ID: 'memorysmith',
    };
    expect(installed(entra).identityProvider?.directory).toBeNull();
    expect(installed({ ...entra, IDP_DIRECTORY: 'entra' }).identityProvider?.directory).toBe(
      'entra',
    );
    expect(() => installed({ ...entra, IDP_DIRECTORY: 'okta' })).toThrow('it is entra');
    expect(() =>
      installed({
        ...entra,
        IDP_ISSUER: 'https://sso.acme.example/realms/acme',
        IDP_DIRECTORY: 'entra',
      }),
    ).toThrow('not of Microsoft Entra ID');
    expect(() => installed({ ...VARIABLES, IDP_DIRECTORY: 'entra' })).toThrow(
      'no identity provider',
    );
  });

  it('keeps a session 30 days unless SESSION_DAYS says otherwise, from 1 to 365 (#707)', () => {
    expect(installed(VARIABLES).sessionDays).toBe(30);
    expect(installed({ ...VARIABLES, SESSION_DAYS: '90' }).sessionDays).toBe(90);
    expect(installed({ ...VARIABLES, SESSION_DAYS: '1' }).sessionDays).toBe(1);
    expect(installed({ ...VARIABLES, SESSION_DAYS: '365' }).sessionDays).toBe(365);
    for (const days of ['0', '366', '7.5', '-1', 'thirty']) {
      expect(() => installed({ ...VARIABLES, SESSION_DAYS: days }), days).toThrow('from 1 to 365');
    }
  });

  it('keeps every variable it reads documented in .env.example', () => {
    const example = readFileSync(new URL('../.env.example', import.meta.url), 'utf8');
    const source = readFileSync(new URL('../installation/index.ts', import.meta.url), 'utf8');
    const named = [...source.matchAll(/(?:value|required)\('([A-Z_]+)'\)/g)].map((m) => m[1]);
    expect(named.length).toBeGreaterThan(5);
    for (const name of named) expect(example).toContain(`${name}`);
  });

  it('has every variable it reads handed to deliver by both workflows of a fork, and the two secrets (#690)', () => {
    const source = readFileSync(new URL('../installation/index.ts', import.meta.url), 'utf8');
    const named = [...source.matchAll(/(?:value|required)\('([A-Z_]+)'\)/g)].map((m) => m[1] ?? '');
    // Where GitLab signs its tokens is the fork's own pipeline on GitLab, never these workflows.
    const handed = [...new Set(named)].filter((name) => name !== 'GITLAB_ISSUER');
    expect(handed.length).toBeGreaterThan(20);
    for (const workflow of ['staging', 'production']) {
      const text = readFileSync(
        new URL(`../../.github/workflows/${workflow}.yml`, import.meta.url),
        'utf8',
      );
      const missing = handed.filter((name) => !text.includes(`${name}: \${{ vars.${name}`));
      expect(missing, `${workflow}.yml`).toEqual([]);
      for (const secret of ['IDP_CLIENT_SECRET', 'SMTP_PASSWORD']) {
        expect(text, `${workflow}.yml`).toContain(`${secret}: \${{ secrets.${secret} }}`);
      }
    }
  });
});

describe('the names of an installation', () => {
  const environment = { name: 'staging', installation: 'acme-co' } as const;

  it('joins what AWS keeps unique, and leaves the project untouched', () => {
    expect(physicalName(environment, 'mv-access')).toBe('mv-access-acme-co-staging');
    expect(physicalName({ name: 'staging' }, 'mv-access')).toBe('mv-access-staging');
  });

  it('writes a stack id the commands agree with', () => {
    expect(stackId(environment, 'Data')).toBe('MemorysmithAcmeCoStagingData');
    expect(stackIdOf('staging', 'Data', 'acme-co')).toBe(stackId(environment, 'Data'));
    expect(stackId({ name: 'staging' }, 'Data')).toBe('MemorysmithStagingData');
  });
});

describe('who a delivery role trusts', () => {
  const fork = (host: string, name: string): EnvironmentConfig =>
    installed(
      { ...VARIABLES, REPOSITORY_HOST: host, REPOSITORY: 'acme/notes' },
      {
        environment: name,
        alarmEmail: 'ops@acme.example',
      },
    );

  it('on GitHub, the repository and its environment', () => {
    expect(trustOf(fork('github', 'production')).subject).toBe(
      'repo:acme/notes:environment:production',
    );
  });

  it('on GitLab, main for production and any branch for staging', () => {
    expect(trustOf(fork('gitlab', 'production')).subject).toBe(
      'project_path:acme/notes:ref_type:branch:ref:main',
    );
    expect(trustOf(fork('gitlab', 'staging')).subject).toBe(
      'project_path:acme/notes:ref_type:branch:ref:*',
    );
    expect(trustOf(fork('gitlab', 'staging')).audience).toBe('https://gitlab.com');
  });

  it('declares the role against the provider of the account, which it does not own', () => {
    const app = testApp();
    const environment = installed(
      { ...VARIABLES, REPOSITORY_HOST: 'gitlab', REPOSITORY: 'acme/notes' },
      { oidcProviderArn: 'arn:aws:iam::222222222222:oidc-provider/gitlab.com' },
    );
    const stack = new InstallationDeliveryStack(app, 'Delivery', {
      env: { account: environment.account, region: environment.region },
      environment,
    });
    const template = Template.fromStack(stack);
    template.resourceCountIs('AWS::IAM::OIDCProvider', 0);
    template.hasResourceProperties('AWS::IAM::Role', {
      RoleName: 'memorysmith-delivery-acme-staging',
    });
  });

  it('reads its stacks, and starts and follows the rebuild of its link graph, as the maintenance workflow does (#668)', () => {
    const app = testApp();
    const environment = installed(
      { ...VARIABLES, REPOSITORY_HOST: 'github', REPOSITORY: 'acme/notes' },
      {
        oidcProviderArn:
          'arn:aws:iam::222222222222:oidc-provider/token.actions.githubusercontent.com',
      },
    );
    const stack = new InstallationDeliveryStack(app, 'Delivery', {
      env: { account: environment.account, region: environment.region },
      environment,
    });
    const statements = Object.values(
      Template.fromStack(stack).findResources('AWS::IAM::Policy'),
    ).flatMap(
      (policy) =>
        (
          policy as {
            Properties: {
              PolicyDocument: {
                Statement: Array<{ Action: string | string[]; Resource: unknown }>;
              };
            };
          }
        ).Properties.PolicyDocument.Statement,
    );
    const reachOf = (action: string): string =>
      JSON.stringify(
        statements
          .filter((statement) => [statement.Action].flat().includes(action))
          .map((statement) => statement.Resource),
      );
    expect(reachOf('cloudformation:DescribeStacks')).toContain('stack/MemorysmithAcmeStaging*/*');
    expect(reachOf('states:StartExecution')).toContain(
      'stateMachine:mv-reproject-links-acme-staging',
    );
    expect(reachOf('states:DescribeExecution')).toContain(
      'execution:mv-reproject-links-acme-staging:*',
    );
    expect(reachOf('states:DescribeMapRun')).toContain('mapRun:mv-reproject-links-acme-staging/*');
  });
});

describe('a domain of its own, outside us-east-1', () => {
  const environment = installed();
  const app = appFor('staging');
  const env = { account: environment.account, region: environment.region };
  const edge = new Stack(app, 'Edge', {
    env: { account: environment.account, region: 'us-east-1' },
    crossRegionReferences: true,
  });
  const network = new NetworkStack(app, 'Network', {
    env,
    environment,
    edge,
    crossRegionReferences: true,
  });

  const identity = new IdentityStack(app, 'Identity', {
    env,
    environment,
    accessTable: Table.fromTableName(network, 'Access', 'mv-access-acme-staging'),
    mcpOrigin: `https://${network.mcpDomainName}`,
    siteDomainName: network.siteDomainName,
    authDomainName: network.authDomainName,
    authCertificate: network.authCertificate,
    hostedZone: network.hostedZone,
    senderAddress: network.senderAddress,
  });

  it('declares the certificates AWS binds to us-east-1 there, and the others here', () => {
    Template.fromStack(edge).resourceCountIs('AWS::CertificateManager::Certificate', 4);
    Template.fromStack(network).resourceCountIs('AWS::CertificateManager::Certificate', 2);
  });

  it('holds nothing of memorysmith.app', () => {
    expect(JSON.stringify(Template.fromStack(network).toJSON())).not.toContain('memorysmith.app');
  });

  it('writes the invitation with its own site', () => {
    const template = JSON.stringify(Template.fromStack(identity).toJSON());
    expect(template).toContain('https://notes.acme.example');
    expect(template).not.toContain('memorysmith.app');
  });
});

describe("the organization's identity provider (#395)", () => {
  const PROVIDER = {
    ...VARIABLES,
    IDP_NAME: 'Acme',
    IDP_ISSUER: 'https://sso.acme.example/realms/acme',
    IDP_CLIENT_ID: 'memorysmith',
  };
  const identityOf = (variables: Record<string, string>, context: Record<string, unknown> = {}) => {
    const environment = installed(variables, context);
    const app = appFor('staging');
    const env = { account: environment.account, region: 'us-east-1' };
    const network = new NetworkStack(app, 'Network', {
      env,
      environment: { ...environment, region: 'us-east-1' },
    });
    const identity = new IdentityStack(app, 'Identity', {
      env,
      environment,
      accessTable: Table.fromTableName(network, 'Access', 'mv-access-acme-staging'),
      mcpOrigin: `https://${network.mcpDomainName}`,
      siteDomainName: network.siteDomainName,
      authDomainName: network.authDomainName,
      authCertificate: network.authCertificate,
      hostedZone: network.hostedZone,
      senderAddress: network.senderAddress,
    });
    return { identity, template: Template.fromStack(identity) };
  };

  it('federates nothing, and adds no trigger, where none is declared', () => {
    const { identity, template } = identityOf(VARIABLES);
    template.resourceCountIs('AWS::Cognito::UserPoolIdentityProvider', 0);
    expect(JSON.stringify(template.toJSON())).not.toContain('PreSignUp');
    expect(identity.directProvider).toBeNull();
  });

  it('declares the provider over OIDC, with its secret only referenced, at the version deliver wrote', () => {
    const { template } = identityOf(PROVIDER, { idpSecretVersion: 'v-42' });
    const [provider] = Object.values(
      template.findResources('AWS::Cognito::UserPoolIdentityProvider'),
    ) as Array<{ Properties: Record<string, unknown> }>;
    expect(provider?.Properties).toMatchObject({
      ProviderName: 'Acme',
      ProviderType: 'OIDC',
      AttributeMapping: { email: 'email', given_name: 'name', email_verified: 'email_verified' },
    });
    const details = provider?.Properties['ProviderDetails'] as Record<string, string>;
    expect(details['oidc_issuer']).toBe('https://sso.acme.example/realms/acme');
    expect(details['client_secret']).toBe(
      '{{resolve:secretsmanager:memorysmith-idp-client-secret-acme-staging:SecretString:::v-42}}',
    );
  });

  it('maps the address from the claim the installation names, and never the name onto name', () => {
    const { template } = identityOf({
      ...PROVIDER,
      IDP_EMAIL_CLAIM: 'preferred_username',
    });
    const [provider] = Object.values(
      template.findResources('AWS::Cognito::UserPoolIdentityProvider'),
    ) as Array<{ Properties: { AttributeMapping: Record<string, string> } }>;
    expect(provider?.Properties.AttributeMapping).toEqual({
      email: 'preferred_username',
      given_name: 'name',
    });
  });

  it('admits the provider alone, declared or by default (#707)', () => {
    const only = identityOf({ ...PROVIDER, SIGN_IN: 'idp' });
    for (const client of Object.values(
      only.template.findResources('AWS::Cognito::UserPoolClient'),
    ) as Array<{ Properties: { SupportedIdentityProviders: unknown[] } }>) {
      expect(client.Properties.SupportedIdentityProviders).toEqual(['Acme']);
    }
    expect(only.identity.directProvider).toBe('Acme');
    expect(identityOf(PROVIDER).identity.directProvider).toBe('Acme');
  });

  it('keeps a person signed in for the days of SESSION_DAYS, in both app clients (#707)', () => {
    const validity = (template: Template) =>
      (
        Object.values(template.findResources('AWS::Cognito::UserPoolClient')) as Array<{
          Properties: {
            RefreshTokenValidity: number;
            TokenValidityUnits: { RefreshToken: string };
          };
        }>
      ).map((client) => [
        client.Properties.RefreshTokenValidity,
        client.Properties.TokenValidityUnits.RefreshToken,
      ]);
    expect(validity(identityOf(PROVIDER).template)).toEqual([
      [43200, 'minutes'],
      [43200, 'minutes'],
    ]);
    expect(validity(identityOf({ ...PROVIDER, SESSION_DAYS: '90' }).template)).toEqual([
      [129600, 'minutes'],
      [129600, 'minutes'],
    ]);
  });

  it('keeps no password flow in the clients when the provider is the only way in', () => {
    const flows = (template: Template) =>
      (
        Object.values(template.findResources('AWS::Cognito::UserPoolClient')) as Array<{
          Properties: { ClientName: string; ExplicitAuthFlows: string[] };
        }>
      ).map((client) => [client.Properties.ClientName, client.Properties.ExplicitAuthFlows]);

    expect(flows(identityOf(VARIABLES).template)).toEqual([
      ['cimd-proxy', ['ALLOW_USER_SRP_AUTH', 'ALLOW_REFRESH_TOKEN_AUTH']],
      [
        'memorysmith-web',
        ['ALLOW_ADMIN_USER_PASSWORD_AUTH', 'ALLOW_USER_SRP_AUTH', 'ALLOW_REFRESH_TOKEN_AUTH'],
      ],
    ]);
    // The administrator still signs in through the admin API, which needs IAM.
    expect(flows(identityOf({ ...PROVIDER, SIGN_IN: 'idp' }).template)).toEqual([
      ['cimd-proxy', ['ALLOW_REFRESH_TOKEN_AUTH']],
      ['memorysmith-web', ['ALLOW_ADMIN_USER_PASSWORD_AUTH', 'ALLOW_REFRESH_TOKEN_AUTH']],
    ]);
  });

  it('links each first sign-in through a trigger that writes the storage of a member (#707)', () => {
    const { template } = identityOf({ ...PROVIDER, IDP_QUOTA: '2GB' });
    template.hasResourceProperties('AWS::Cognito::UserPool', {
      LambdaConfig: Match.objectLike({ PreSignUp: Match.anyValue() }),
    });
    const trigger = Object.entries(template.findResources('AWS::Lambda::Function')).find(
      ([, each]) => JSON.stringify(each).includes('Links an identity of a provider'),
    );
    const variables = (
      trigger?.[1] as { Properties: { Environment: { Variables: Record<string, unknown> } } }
    ).Properties.Environment.Variables;
    expect(variables).toMatchObject({
      EMAIL_CLAIM: 'email',
      REQUIRE_VERIFIED: 'true',
      QUOTA: '2GB',
    });
    expect(variables).not.toHaveProperty('FIRST_SIGN_IN');
    // It writes the storage, its link and the member item in mv-access.
    const role = (trigger?.[1] as { Properties: { Role: { 'Fn::GetAtt': [string, string] } } })
      .Properties.Role['Fn::GetAtt'][0];
    const written = Object.values(template.findResources('AWS::IAM::Policy')).filter((policy) =>
      JSON.stringify(policy).includes(`"Ref":"${role}"`),
    );
    expect(JSON.stringify(written)).toContain('dynamodb:PutItem');
    template.hasResourceProperties('AWS::IAM::Policy', {
      PolicyDocument: {
        Statement: Match.arrayWith([
          Match.objectLike({
            Action: Match.arrayWith(['cognito-idp:AdminLinkProviderForUser']),
          }),
        ]),
      },
    });
  });
  it('takes the face of a federated person on every sign-in, from Entra ID alone (#561)', () => {
    const tokenTrigger = (template: Template) =>
      (
        Object.values(template.findResources('AWS::Lambda::Function')).find((each) =>
          JSON.stringify(each).includes('subscription_status into every token'),
        ) as { Properties: { Environment: { Variables: Record<string, unknown> } } }
      ).Properties.Environment.Variables;

    const other = tokenTrigger(identityOf(PROVIDER).template);
    expect(other['FACES']).toBe('on');
    expect(Object.keys(other).filter((key) => key.startsWith('PICTURES_'))).toEqual([]);

    const entra = identityOf({
      ...PROVIDER,
      IDP_ISSUER: 'https://login.microsoftonline.com/tenant-1/v2.0',
    });
    expect(tokenTrigger(entra.template)).toMatchObject({
      FACES: 'on',
      PICTURES_TENANT: 'tenant-1',
      PICTURES_CLIENT_ID: PROVIDER.IDP_CLIENT_ID,
      PICTURES_SECRET_ID: 'memorysmith-idp-client-secret-acme-staging',
    });
    // The directory is asked only where IDP_DIRECTORY says so (RN-ACC-047, #707).
    expect(tokenTrigger(entra.template)).not.toHaveProperty('DIRECTORY');
    const directory = identityOf({
      ...PROVIDER,
      IDP_ISSUER: 'https://login.microsoftonline.com/tenant-1/v2.0',
      IDP_DIRECTORY: 'entra',
    });
    expect(tokenTrigger(directory.template)['DIRECTORY']).toBe('entra');
    // Only an installation that asks the directory ends sessions from the trigger (#739).
    const signOut = Match.objectLike({ Action: 'cognito-idp:AdminUserGlobalSignOut' });
    directory.template.hasResourceProperties('AWS::IAM::Policy', {
      PolicyDocument: { Statement: Match.arrayWith([signOut]) },
    });
    expect(JSON.stringify(entra.template.toJSON())).not.toContain('AdminUserGlobalSignOut');
    entra.template.hasResourceProperties('AWS::IAM::Policy', {
      PolicyDocument: {
        Statement: Match.arrayWith([
          Match.objectLike({ Action: Match.arrayWith(['secretsmanager:GetSecretValue']) }),
        ]),
      },
    });
  });

  it('leaves the token trigger of an installation with no provider as it was', () => {
    const variables = identityOf(VARIABLES).template.findResources('AWS::Lambda::Function');
    expect(JSON.stringify(variables)).not.toContain('FACES');
  });

  it('knows an issuer of Entra ID by its tenant', () => {
    expect(entraTenantOf('https://login.microsoftonline.com/tenant-1/v2.0')).toBe('tenant-1');
    expect(entraTenantOf('https://login.microsoftonline.com/tenant-1/v2.0/')).toBe('tenant-1');
    expect(entraTenantOf('https://sts.windows.net/tenant-1/')).toBeNull();
    expect(entraTenantOf('https://sso.acme.example/realms/acme')).toBeNull();
  });
});

describe("the organization's relay (#396)", () => {
  const RELAY = {
    ...VARIABLES,
    MAIL: 'smtp',
    SMTP_HOST: 'smtp.acme.example',
    SMTP_USER: 'memorysmith',
    SENDER_ADDRESS: 'no-reply@acme.example',
  };
  const stacksWith = (variables: Record<string, string>) => {
    const environment = { ...installed(variables), region: 'us-east-1' };
    const app = appFor('staging');
    const env = { account: environment.account, region: 'us-east-1' };
    const network = new NetworkStack(app, 'Network', { env, environment });
    const identity = new IdentityStack(app, 'Identity', {
      env,
      environment,
      accessTable: Table.fromTableName(network, 'Access', 'mv-access-acme-staging'),
      mcpOrigin: `https://${network.mcpDomainName}`,
      siteDomainName: network.siteDomainName,
      authDomainName: network.authDomainName,
      authCertificate: network.authCertificate,
      hostedZone: network.hostedZone,
      senderAddress: network.senderAddress,
    });
    return { network, identity, template: Template.fromStack(identity) };
  };

  it('reads SES unless the installation chooses its relay', () => {
    expect(installed().relay).toBeUndefined();
    expect(installed(RELAY).relay).toEqual({
      host: 'smtp.acme.example',
      port: 587,
      user: 'memorysmith',
      sender: 'no-reply@acme.example',
      subnetIds: [],
      securityGroupIds: [],
    });
  });

  it('refuses a relay half declared, and a relay variable with SES chosen', () => {
    expect(() => installed({ ...VARIABLES, SMTP_HOST: 'smtp.acme.example' })).toThrow('MAIL=smtp');
    expect(() => installed({ ...RELAY, MAIL: 'sendgrid' })).toThrow('ses or smtp');
    expect(() => installed({ ...RELAY, SMTP_HOST: '' })).toThrow('SMTP_HOST');
    expect(() => installed({ ...RELAY, SMTP_PORT: '25' })).toThrow('587');
    expect(() => installed({ ...RELAY, SENDER_ADDRESS: '' })).toThrow('SENDER_ADDRESS');
    expect(() => installed({ ...RELAY, MAIL_SUBNET_IDS: 'subnet-0a1b2c3d4e5f60718' })).toThrow(
      'go together',
    );
    expect(() =>
      installed({
        ...RELAY,
        MAIL_SUBNET_IDS: 'subnet-0a1b2c3d4e5f60718',
        MAIL_SECURITY_GROUP_IDS: 'nope',
      }),
    ).toThrow('security group ids');
  });

  it('sends every message of the pool through one function, with no SES identity', () => {
    const { network, template } = stacksWith(RELAY);
    expect(network.sendingIdentity).toBeUndefined();
    Template.fromStack(network).resourceCountIs('AWS::SES::EmailIdentity', 0);
    template.hasResourceProperties('AWS::Cognito::UserPool', {
      LambdaConfig: Match.objectLike({
        CustomEmailSender: Match.objectLike({ LambdaArn: Match.anyValue() }),
        KMSKeyID: Match.anyValue(),
      }),
    });
    const pool = Object.values(template.findResources('AWS::Cognito::UserPool'))[0] as {
      Properties: { EmailConfiguration?: { EmailSendingAccount?: string } };
    };
    expect(pool.Properties.EmailConfiguration?.EmailSendingAccount).not.toBe('DEVELOPER');
    template.hasResourceProperties('AWS::Lambda::Function', {
      Environment: {
        Variables: Match.objectLike({
          SMTP_HOST: 'smtp.acme.example',
          SMTP_PORT: '587',
          SMTP_USER: 'memorysmith',
          SMTP_SECRET_ID: 'memorysmith-smtp-password-acme-staging',
          SENDER_ADDRESS: 'no-reply@acme.example',
        }),
      },
    });
    expect(JSON.stringify(template.toJSON())).not.toContain('ses:SendEmail');
  });

  it('runs that function in the subnets and groups the organization names, and no other', () => {
    const { template } = stacksWith({
      ...RELAY,
      MAIL_SUBNET_IDS: 'subnet-0a1b2c3d4e5f60718, subnet-0a1b2c3d4e5f60719',
      MAIL_SECURITY_GROUP_IDS: 'sg-0a1b2c3d4e5f60718',
    });
    template.hasResourceProperties('AWS::Lambda::Function', {
      VpcConfig: {
        SubnetIds: ['subnet-0a1b2c3d4e5f60718', 'subnet-0a1b2c3d4e5f60719'],
        SecurityGroupIds: ['sg-0a1b2c3d4e5f60718'],
      },
    });
    template.resourceCountIs('AWS::EC2::VPC', 0);
    template.resourceCountIs('AWS::EC2::SecurityGroup', 0);
  });

  it('keeps the SES identity and no mail function where SES is chosen', () => {
    const { network, identity } = stacksWith(VARIABLES);
    expect(network.sendingIdentity).toBeDefined();
    expect(identity.mailFunction).toBeNull();
  });
});

describe('the default endpoints of AWS', () => {
  const variables = {
    INSTALLATION: 'acme',
    AWS_ACCOUNT_ID: '222222222222',
    AWS_REGION: 'sa-east-1',
  };
  const environment = installed(variables);
  const app = appFor('staging');
  const env = { account: environment.account, region: environment.region };
  const network = new NetworkStack(app, 'Network', { env, environment });

  const hosting = new FrontendHostingStack(app, 'Frontend', {
    env,
    domainName: network.siteDomainName,
    origins: frontendOriginsOf(environment, network),
  });

  it('declares no certificate and no sending identity', () => {
    const template = Template.fromStack(network);
    template.resourceCountIs('AWS::CertificateManager::Certificate', 0);
    template.resourceCountIs('AWS::SES::EmailIdentity', 0);
    expect(network.hostedZone).toBeUndefined();
  });

  it('holds placeholders until a delivery reads the hosts AWS gave', () => {
    expect(environment.hosts).toEqual(PENDING_HOSTS);
    const read = { ...PENDING_HOSTS, site: 'd111.cloudfront.net' };
    expect(installed(variables, { defaultHosts: JSON.stringify(read) }).hosts).toEqual(read);
  });

  it('answers its site on the distribution, and says which host that is', () => {
    const template = Template.fromStack(hosting);
    template.hasOutput('SiteHost', {});
    template.resourceCountIs('AWS::Route53::RecordSet', 0);
  });
});

describe('what install-account decides', () => {
  it('finds what a region lacks', () => {
    const regions = { 'cognito-idp': ['eu-west-1'] };
    expect(servicesMissingIn('eu-west-1', regions)).not.toContain('cognito-idp');
    expect(servicesMissingIn('eu-west-1', regions)).toContain('ses');
    expect(servicesMissingIn('eu-west-1', regions)).not.toContain('cloudfront');
  });

  it('bootstraps what has none, reuses what fits, and replaces nothing', () => {
    expect(bootstrapVerdict({ status: null, version: null })).toEqual({ kind: 'absent' });
    expect(bootstrapVerdict({ status: 'UPDATE_COMPLETE', version: 28 })).toEqual({
      kind: 'compatible',
    });
    expect(bootstrapVerdict({ status: 'CREATE_COMPLETE', version: 6 }).kind).toBe('incompatible');
    expect(bootstrapVerdict({ status: 'CREATE_COMPLETE', version: null }).kind).toBe(
      'incompatible',
    );
    expect(bootstrapVerdict({ status: 'ROLLBACK_COMPLETE', version: 28 }).kind).toBe(
      'incompatible',
    );
  });

  it('compares a delegation whatever the order and the final dot', () => {
    const zone = ['ns-1.awsdns-01.org', 'ns-2.awsdns-02.com'];
    expect(
      delegationProblem('a.example', zone, ['NS-2.awsdns-02.com.', 'ns-1.awsdns-01.org']),
    ).toBe(null);
    expect(delegationProblem('a.example', zone, [])).toContain('answers no name servers');
    expect(delegationProblem('a.example', zone, ['ns-9.example'])).toContain('is delegated to');
  });

  it('waits for every host before it writes them in', () => {
    expect(hostsFromOutputs({ SiteHost: 'a' })).toBeNull();
    expect(
      hostsFromOutputs({
        SiteHost: 'a',
        ApiHost: 'b',
        McpHost: 'c',
        UploadsHost: 'd',
        FilesHost: 'e',
      }),
    ).toEqual({ site: 'a', api: 'b', mcp: 'c', uploads: 'd', files: 'e' });
  });

  it('says whether SES of the region is out of its sandbox (#396)', () => {
    expect(sesSandboxLine(true, 'eu-west-1')).toContain('out of its sandbox');
    expect(sesSandboxLine(false, 'eu-west-1')).toContain('Request production access');
    expect(sesSandboxLine(null, 'eu-west-1')).toContain('did not say');
  });

  it('names the secrets of the provider and the relay apart from the variables', () => {
    const steps = humanSteps(
      installed({
        ...VARIABLES,
        REPOSITORY_HOST: 'github',
        REPOSITORY: 'acme/memorysmith',
        IDP_NAME: 'Acme',
        IDP_ISSUER: 'https://sso.acme.example/realms/acme',
        IDP_CLIENT_ID: 'memorysmith',
        MAIL: 'smtp',
        SMTP_HOST: 'smtp.acme.example',
        SMTP_USER: 'memorysmith',
        SENDER_ADDRESS: 'no-reply@acme.example',
      }),
      null,
    ).join('\n');
    expect(steps).toContain('IDP_ISSUER');
    expect(steps).toContain('SMTP_HOST');
    expect(steps).toContain('the secrets IDP_CLIENT_SECRET, SMTP_PASSWORD');
  });

  it('names the choices of an installation beyond the defaults, so its pipeline delivers them (#690)', () => {
    const named = (variables: Record<string, string>): string =>
      humanSteps(
        installed({
          ...VARIABLES,
          REPOSITORY_HOST: 'github',
          REPOSITORY: 'acme/memorysmith',
          ...variables,
        }),
        null,
      ).join('\n');
    const plain = named({});
    for (const name of ['COMMUNITY', 'IDP_QUOTA', 'IDP_TRUST_EMAIL', 'MAIL_SUBNET_IDS']) {
      expect(plain).not.toContain(name);
    }
    expect(named({ COMMUNITY: 'on' })).toContain('COMMUNITY');
    const provider = named({
      IDP_NAME: 'Acme',
      IDP_ISSUER: 'https://sso.acme.example/realms/acme',
      IDP_CLIENT_ID: 'memorysmith',
      IDP_EMAIL_CLAIM: 'preferred_username',
      IDP_TRUST_EMAIL: 'true',
    });
    expect(provider).toContain('IDP_EMAIL_CLAIM');
    expect(provider).toContain('IDP_TRUST_EMAIL');
  });

  it('says SENDER_ADDRESS is ignored only where nothing reads it (#559)', () => {
    const DEFAULT_ENDPOINTS = { ...VARIABLES, DOMAIN_NAME: '', HOSTED_ZONE_ID: '' };
    const SENDER = { SENDER_ADDRESS: 'no-reply@acme.example' };
    const ignored = installed({ ...DEFAULT_ENDPOINTS, ...SENDER });
    expect(senderIgnored(ignored)).toBe(true);
    expect(humanSteps(ignored, null).join(' ')).toContain('here it is ignored');
    // With a domain it names the sender of SES; with the relay, the sender the relay accepts.
    expect(senderIgnored(installed({ ...VARIABLES, ...SENDER }))).toBe(false);
    expect(
      senderIgnored(
        installed({
          ...DEFAULT_ENDPOINTS,
          ...SENDER,
          MAIL: 'smtp',
          SMTP_HOST: 'smtp.acme.example',
        }),
      ),
    ).toBe(false);
    const unset = installed(DEFAULT_ENDPOINTS);
    expect(senderIgnored(unset)).toBe(false);
    const steps = humanSteps(unset, null).join(' ');
    expect(steps).toContain("Cognito's own sender");
    expect(steps).not.toContain('ignored');
  });

  it('tells a person the steps of their path', () => {
    const steps = humanSteps(
      installed({ ...VARIABLES, REPOSITORY_HOST: 'gitlab', REPOSITORY: 'acme/notes' }),
      'arn:aws:iam::222222222222:role/x',
    ).join(' ');
    expect(steps).toContain('On GitLab');
    expect(steps).toContain('protect the branch main');
    // The repository ships no GitLab pipeline: the fork brings its own (#388).
    expect(steps).toContain("The pipeline is the fork's own");
    expect(steps).toContain('AWS_STAGING_ROLE_ARN=arn:aws:iam::222222222222:role/x');
    expect(humanSteps(installed(), null).join(' ')).toContain('deliver --environment staging');
    expect(humanSteps(installed(), null).join(' ')).toContain(
      'with credentials of the management account',
    );
  });
});

describe('what a first delivery into a new account needs (#378)', () => {
  it('reads the key of DynamoDB as absent while AWS lists its alias with no key behind it', () => {
    expect(managedKeyExists([{ AliasName: DYNAMODB_KEY_ALIAS }])).toBe(false);
    expect(managedKeyExists([{ AliasName: 'alias/aws/s3', TargetKeyId: 'k' }])).toBe(false);
    expect(managedKeyExists([])).toBe(false);
    expect(managedKeyExists([{ AliasName: DYNAMODB_KEY_ALIAS, TargetKeyId: 'k' }])).toBe(true);
  });

  it('knows every table the Data stack creates', () => {
    const data = stacksOf(appFor('staging')).all.find((stack) => stack instanceof DataStack);
    const names = Object.values(
      Template.fromStack(data!).findResources('AWS::DynamoDB::Table'),
    ).map((table) => (table as { Properties: { TableName: string } }).Properties.TableName);
    expect([...names].sort()).toEqual(
      DATA_TABLES.map((base) => physicalName({ name: 'staging' }, base)).sort(),
    );
  });

  it('finds the tables a failed creation left, and none a stack holds', () => {
    const expected = ['mv-access-acme-production', 'mv-audit-acme-production'];
    const existing = ['mv-access-acme-production'];
    expect(tablesLeftBehind({ stackStatus: null, expected, existing })).toEqual(existing);
    expect(tablesLeftBehind({ stackStatus: 'ROLLBACK_COMPLETE', expected, existing })).toEqual(
      existing,
    );
    expect(tablesLeftBehind({ stackStatus: 'CREATE_COMPLETE', expected, existing })).toEqual([]);
    expect(
      tablesLeftBehind({ stackStatus: 'UPDATE_ROLLBACK_COMPLETE', expected, existing }),
    ).toEqual([]);
    expect(tablesLeftBehind({ stackStatus: null, expected, existing: [] })).toEqual([]);
  });

  it('names what was left, and tells a table to read from one to delete', () => {
    const problem = leftBehindProblem({
      stack: 'MemorysmithAcmeProductionData',
      stackStatus: 'ROLLBACK_COMPLETE',
      tables: [
        { name: 'mv-access-acme-production', empty: true },
        { name: 'mv-audit-acme-production', empty: false },
      ],
      buckets: ['memorysmithacmeproductiondat-contentbucket-x'],
    });
    expect(problem).toMatch(/empty, to delete .*: mv-access-acme-production\./);
    expect(problem).toMatch(/holding items, to read .*: mv-audit-acme-production\./);
    expect(problem).toContain('memorysmithacmeproductiondat-contentbucket-x');
    expect(problem).toContain('delete the stack MemorysmithAcmeProductionData');
    expect(
      leftBehindProblem({
        stack: 'S',
        stackStatus: null,
        tables: [{ name: 't', empty: true }],
        buckets: [],
      }),
    ).not.toContain('delete the stack');
  });
});

describe('the API of the enterprise edition (#707)', () => {
  const coreOf = (template: Template) =>
    Object.entries(template.findResources('AWS::Lambda::Function')).find(([, each]) =>
      JSON.stringify(each).includes('MemorySmith core API'),
    );

  it('reads the platform administrators of the pool, and binds a connector for the days of a session', () => {
    const { api } = stacksOf(appFor('staging'), { socialProviders: undefined, sessionDays: 90 });
    const template = Template.fromStack(api);
    const core = coreOf(template);
    const variables = (
      core?.[1] as { Properties: { Environment: { Variables: Record<string, unknown> } } }
    ).Properties.Environment.Variables;
    expect(variables).toMatchObject({ EDITION: 'enterprise', SESSION_DAYS: '90' });
    // The members list and the migration leave the platform administrators out.
    template.hasResourceProperties('AWS::IAM::Policy', {
      PolicyDocument: {
        Statement: Match.arrayWith([Match.objectLike({ Action: 'cognito-idp:ListUsersInGroup' })]),
      },
    });
  });
});
