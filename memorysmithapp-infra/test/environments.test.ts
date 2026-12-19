/**
 * One app, two environments. What these
 * cases protect is what cannot be seen before a deploy: which account a stack
 * is bound to, which names it creates, and what production declares on behalf
 * of staging.
 */

import { readFileSync } from 'node:fs';
import type { App } from 'aws-cdk-lib';
import { Template } from 'aws-cdk-lib/assertions';
import { describe, expect, it } from 'vitest';
import {
  environmentOf,
  physicalName,
  stackId,
  type EnvironmentConfig,
} from '../config/environments.js';
import { DataStack } from '../stacks/data.stack.js';
import { IdentityStack } from '../stacks/identity.stack.js';
import { NetworkStack } from '../stacks/network.stack.js';
import { SOCIAL_CLIENTS, testApp } from './stacks.js';

const ENVIRONMENTS = {
  production: {
    account: '111111111111',
    region: 'us-east-1',
    hostedZoneName: 'memorysmith.app',
    hostedZoneId: 'ZPRODUCTION',
    socialProviders: SOCIAL_CLIENTS,
    delegations: [
      {
        recordName: 'stg',
        nameServers: [
          'ns-1.awsdns-01.org',
          'ns-2.awsdns-02.co.uk',
          'ns-3.awsdns-03.com',
          'ns-4.awsdns-04.net',
        ],
      },
      {
        recordName: 'www',
        nameServers: [
          'ns-5.awsdns-05.org',
          'ns-6.awsdns-06.co.uk',
          'ns-7.awsdns-07.com',
          'ns-8.awsdns-08.net',
        ],
      },
    ],
  },
  staging: {
    account: '222222222222',
    region: 'us-east-1',
    hostedZoneName: 'stg.memorysmith.app',
    hostedZoneId: 'ZSTAGING',
    socialProviders: SOCIAL_CLIENTS,
    delegations: [
      {
        recordName: 'chat',
        nameServers: [
          'ns-9.awsdns-09.org',
          'ns-10.awsdns-10.co.uk',
          'ns-11.awsdns-11.com',
          'ns-12.awsdns-12.net',
        ],
      },
    ],
  },
};

function appFor(environment: string): App {
  // No bundling: these cases read templates, and a Lambda bundle is not one.
  return testApp({
    context: {
      environment,
      environments: ENVIRONMENTS,
      alarmEmail: 'operator@example.com',
      'aws:cdk:bundling-stacks': [],
    },
  });
}

function stacksOf(app: App, environment: EnvironmentConfig) {
  const env = { account: environment.account, region: environment.region };
  const network = new NetworkStack(app, stackId(environment, 'Network'), { env, environment });
  const data = new DataStack(app, stackId(environment, 'Data'), {
    env,
    environment,
    siteOrigin: `https://${network.siteDomainName}`,
  });
  const identity = new IdentityStack(app, stackId(environment, 'Identity'), {
    env,
    environment,
    accessTable: data.accessTable.table,
    mcpOrigin: `https://${network.mcpDomainName}`,
    siteDomainName: network.siteDomainName,
    authDomainName: network.authDomainName,
    authCertificate: network.authCertificate,
    hostedZone: network.hostedZone,
    senderAddress: network.senderAddress,
  });
  return { network, data, identity };
}

describe('the environment of a synth', () => {
  it('is production when none is named', () => {
    const app = testApp({
      context: { environments: ENVIRONMENTS, alarmEmail: 'operator@example.com' },
    });
    expect(environmentOf(app.node).name).toBe('production');
  });

  it('refuses an environment that does not exist', () => {
    expect(() => environmentOf(appFor('prod').node)).toThrow('"prod"');
  });

  it('refuses an environment whose account is not written down yet', () => {
    const app = testApp({
      context: {
        environment: 'staging',
        environments: { staging: { ...ENVIRONMENTS.staging, account: '' } },
      },
    });
    expect(() => environmentOf(app.node)).toThrow('"account"');
  });

  it('names every stack and every physical resource after the environment', () => {
    const staging = environmentOf(appFor('staging').node);
    expect(stackId(staging, 'Data')).toBe('MemorysmithStagingData');
    expect(physicalName(staging, 'mv-access')).toBe('mv-access-staging');
  });
});

describe('the stacks of an environment', () => {
  it('bind to the account of the environment, never to the credentials', () => {
    const app = appFor('staging');
    const { data } = stacksOf(app, environmentOf(app.node));
    expect(data.account).toBe('222222222222');
  });

  it('create tables, a bus and a pool whose names say the environment', () => {
    const app = appFor('staging');
    const { data, identity } = stacksOf(app, environmentOf(app.node));

    const tables = Template.fromStack(data).findResources('AWS::DynamoDB::Table');
    expect(
      Object.values(tables)
        .map((table) => table.Properties.TableName)
        .sort(),
    ).toEqual([
      'mv-access-staging',
      'mv-audit-staging',
      'mv-discovery-staging',
      'mv-knowledge-staging',
      'mv-portability-staging',
    ]);
    Template.fromStack(data).hasResourceProperties('AWS::Events::EventBus', {
      Name: 'mv-events-staging',
    });
    Template.fromStack(identity).hasResourceProperties('AWS::Cognito::UserPool', {
      UserPoolName: 'memorysmith-users-staging',
    });
  });

  it('let the site of the environment download an export and upload an import, and no other origin', () => {
    const app = appFor('staging');
    const { data } = stacksOf(app, environmentOf(app.node));
    // PUT is what the import of a `.notebook` needs: without it the browser is
    // refused in the preflight and no file ever reaches the API (#142).
    Template.fromStack(data).hasResourceProperties('AWS::S3::Bucket', {
      CorsConfiguration: {
        CorsRules: [
          { AllowedOrigins: ['https://stg.memorysmith.app'], AllowedMethods: ['GET', 'PUT'] },
        ],
      },
    });
  });

  it('prefix the messages of the pool outside production', () => {
    for (const [name, prefix] of [
      ['staging', '[staging] '],
      ['production', ''],
    ] as const) {
      const app = appFor(name);
      const { identity } = stacksOf(app, environmentOf(app.node));
      const pool = Object.values(
        Template.fromStack(identity).findResources('AWS::Cognito::UserPool'),
      )[0];
      expect(pool?.Properties.AdminCreateUserConfig.InviteMessageTemplate.EmailSubject).toBe(
        `${prefix}Your MemorySmith.app account`,
      );
      expect(pool?.Properties.VerificationMessageTemplate.EmailSubject).toBe(
        `${prefix}Your MemorySmith code`,
      );
    }
  });

  it('delegate the zone of staging from the zone of production, in code', () => {
    const app = appFor('production');
    const { network } = stacksOf(app, environmentOf(app.node));
    Template.fromStack(network).hasResourceProperties('AWS::Route53::RecordSet', {
      Name: 'stg.memorysmith.app.',
      Type: 'NS',
      ResourceRecords: ENVIRONMENTS.production.delegations[0]?.nameServers,
    });
  });

  it("delegate www to the zone of the site's account, after stg so the record of stg keeps its id", () => {
    // The id of a delegation is its index: a record placed before stg would take the id of
    // the record of stg, already deployed, and replace it.
    const declared = JSON.parse(readFileSync(new URL('../cdk.json', import.meta.url), 'utf8'))
      .context.environments.production.delegations as Array<{ recordName: string }>;
    expect(declared.map((delegation) => delegation.recordName)).toEqual(['stg', 'www']);
    const app = appFor('production');
    const { network } = stacksOf(app, environmentOf(app.node));
    Template.fromStack(network).hasResourceProperties('AWS::Route53::RecordSet', {
      Name: 'www.memorysmith.app.',
      Type: 'NS',
      ResourceRecords: ENVIRONMENTS.production.delegations[1]?.nameServers,
    });
  });

  it("delegate chat.stg to the zone of the chat's staging account, from the zone of staging", () => {
    const declared = JSON.parse(readFileSync(new URL('../cdk.json', import.meta.url), 'utf8'))
      .context.environments.staging.delegations as Array<{ recordName: string }>;
    expect(declared.map((delegation) => delegation.recordName)).toEqual(['chat']);
    const app = appFor('staging');
    const { network } = stacksOf(app, environmentOf(app.node));
    Template.fromStack(network).hasResourceProperties('AWS::Route53::RecordSet', {
      Name: 'chat.stg.memorysmith.app.',
      Type: 'NS',
      ResourceRecords: ENVIRONMENTS.staging.delegations[0]?.nameServers,
    });
  });

  it('replace the delegation written by hand before production was first delivered', () => {
    const app = appFor('production');
    const { network } = stacksOf(app, environmentOf(app.node));
    const replacing = Object.values(
      Template.fromStack(network).toJSON().Resources as Record<string, { Type: string }>,
    ).filter((resource) => resource.Type.includes('DeleteExistingRecordSet'));
    expect(replacing).toHaveLength(ENVIRONMENTS.production.delegations.length);
    for (const resource of replacing) expect(JSON.stringify(resource)).toContain('"NS"');
  });

  it('send the messages of the pool through SES, from the domain of the environment, written by a trigger', () => {
    const app = appFor('staging');
    const { network, identity } = stacksOf(app, environmentOf(app.node));

    Template.fromStack(network).hasResourceProperties('AWS::SES::EmailIdentity', {
      EmailIdentity: 'stg.memorysmith.app',
      MailFromAttributes: { MailFromDomain: 'mail.stg.memorysmith.app' },
    });

    const pool = Object.values(
      Template.fromStack(identity).findResources('AWS::Cognito::UserPool'),
    )[0];
    const email = pool?.Properties.EmailConfiguration as Record<string, unknown>;
    expect(email['EmailSendingAccount']).toBe('DEVELOPER');
    expect(String(email['From'])).toContain('no-reply@stg.memorysmith.app');
    expect(JSON.stringify(email['SourceArn'])).toContain('identity/stg.memorysmith.app');
    expect(pool?.Properties.LambdaConfig.CustomMessage).toBeDefined();
    expect(pool?.Properties.Policies.PasswordPolicy.TemporaryPasswordValidityDays).toBe(7);
  });
});
