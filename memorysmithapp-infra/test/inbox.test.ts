/**
 * The inbox of an environment (#731): the addresses of its zone that receive
 * mail. What makes it work is a template no compiler reads: the MX of the zone,
 * a receipt rule per address that keeps the message under its local part and
 * then tells the administrators, a set SES makes active, and a bucket that
 * keeps everything. An environment that declares none has none of it.
 */

import { readFileSync } from 'node:fs';
import { Match, Template } from 'aws-cdk-lib/assertions';
import { describe, expect, it } from 'vitest';
import { environmentOf, inboxOf } from '../config/environments.js';
import { installationEnvironmentOf } from '../installation/index.js';
import { appFor, ENVIRONMENTS, stacksOf } from './stacks.js';

function identity(inbox?: readonly string[]): Template {
  const app = appFor('staging', {
    environments: {
      ...ENVIRONMENTS,
      staging: { ...ENVIRONMENTS.staging, ...(inbox ? { inbox } : {}) },
    },
  });
  return Template.fromStack(stacksOf(app).identity);
}

describe('an environment that receives mail', () => {
  const template = identity(['support', 'privacy']);

  it('hands the mail of its zone to SES in its region', () => {
    template.hasResourceProperties('AWS::Route53::RecordSet', {
      Type: 'MX',
      Name: 'stg.memorysmith.app.',
      ResourceRecords: ['10 inbound-smtp.us-east-1.amazonaws.com'],
    });
  });

  it('keeps each address under its local part, scanned, and then tells the administrators', () => {
    template.resourceCountIs('AWS::SES::ReceiptRule', 2);
    for (const local of ['support', 'privacy']) {
      template.hasResourceProperties('AWS::SES::ReceiptRule', {
        Rule: Match.objectLike({
          Enabled: true,
          Recipients: [`${local}@stg.memorysmith.app`],
          ScanEnabled: true,
          Actions: [
            { S3Action: Match.objectLike({ ObjectKeyPrefix: `${local}/` }) },
            { LambdaAction: Match.objectLike({ InvocationType: 'Event' }) },
          ],
        }),
      });
    }
  });

  it('makes its rule set the active one, and lets it go before the set is deleted', () => {
    template.hasResourceProperties('AWS::SES::ReceiptRuleSet', {
      RuleSetName: 'memorysmith-inbox-staging',
    });
    const activation = template.findResources('Custom::AWS');
    const calls = Object.values(activation).map((resource) =>
      JSON.stringify(resource['Properties']),
    );
    expect(calls.some((call) => call.includes('setActiveReceiptRuleSet'))).toBe(true);
    expect(calls.some((call) => call.includes('memorysmith-inbox-staging'))).toBe(true);
  });

  it('keeps the messages in a private bucket of its own, retained, with nothing expiring', () => {
    const buckets = template.findResources('AWS::S3::Bucket');
    const inbox = Object.entries(buckets).filter(([logical]) => logical.startsWith('Inbox'));
    expect(inbox).toHaveLength(1);
    const [, bucket] = inbox[0]!;
    expect(bucket['DeletionPolicy']).toBe('Retain');
    expect(bucket['Properties']['LifecycleConfiguration']).toBeUndefined();
    expect(bucket['Properties']['PublicAccessBlockConfiguration']).toEqual({
      BlockPublicAcls: true,
      BlockPublicPolicy: true,
      IgnorePublicAcls: true,
      RestrictPublicBuckets: true,
    });
    template.hasOutput('InboxBucket', {});
    template.hasOutput('InboxAddresses', {
      Value: 'support@stg.memorysmith.app,privacy@stg.memorysmith.app',
    });
  });

  it('tells the administrators from the sender of the zone, with what the function reads', () => {
    template.hasResourceProperties('AWS::Lambda::Function', {
      Description: Match.stringLikeRegexp('message the inbox received'),
      Environment: {
        Variables: Match.objectLike({
          INBOX_ADDRESSES: 'support,privacy',
          SENDER_ADDRESS: 'no-reply@stg.memorysmith.app',
          SITE_ORIGIN: 'https://stg.memorysmith.app',
        }),
      },
    });
  });
});

describe('an environment that receives no mail', () => {
  it('declares no MX, no rule and no bucket for it', () => {
    const template = identity();
    template.resourceCountIs('AWS::SES::ReceiptRuleSet', 0);
    template.resourceCountIs('AWS::SES::ReceiptRule', 0);
    expect(
      Object.values(template.findResources('AWS::Route53::RecordSet')).filter(
        (record) => record['Properties']['Type'] === 'MX',
      ),
    ).toEqual([]);
    expect(template.findOutputs('InboxBucket')).toEqual({});
  });
});

describe('the addresses an environment declares', () => {
  const where = { zone: 'example.org', relay: false, origin: 'The installation' };

  it('are local parts of its zone, once each', () => {
    expect(inboxOf([' Support', 'privacy'], where)).toEqual(['support', 'privacy']);
    expect(inboxOf([], where)).toBeNull();
    expect(() => inboxOf(['support@example.org'], where)).toThrow(
      /part of an address before the @/,
    );
    expect(() => inboxOf(['support', 'support'], where)).toThrow(/twice/);
  });

  it('need a zone of the installation, whose MX they write', () => {
    expect(() => inboxOf(['support'], { ...where, zone: null })).toThrow(/DOMAIN_NAME/);
  });

  it('need SES, which an answer leaves through', () => {
    expect(() => inboxOf(['support'], { ...where, relay: true })).toThrow(/MAIL=ses/);
  });

  it('are read from INBOX on an installation', () => {
    const variables = {
      INSTALLATION: 'acme',
      AWS_ACCOUNT_ID: '333333333333',
      AWS_REGION: 'us-east-1',
      DOMAIN_NAME: 'memory.example.org',
      HOSTED_ZONE_ID: 'ZACME',
      INBOX: 'support, privacy',
    };
    const node = { tryGetContext: () => undefined };
    expect(installationEnvironmentOf('staging', node, variables).inbox).toEqual([
      'support',
      'privacy',
    ]);
    const { INBOX: _left, ...none } = variables;
    expect(installationEnvironmentOf('staging', node, none).inbox).toBeUndefined();
  });

  it('are privacy alone for both environments of memorysmith.app', () => {
    const declared = JSON.parse(readFileSync(new URL('../cdk.json', import.meta.url), 'utf8')) as {
      context: { environments: Record<string, unknown> };
    };
    for (const name of ['production', 'staging'] as const) {
      const environment = environmentOf(
        {
          tryGetContext: (key: string) =>
            ({
              environment: name,
              environments: declared.context.environments,
              alarmEmail: 'ops@example.org',
            })[key],
        },
        {},
      );
      expect(environment.inbox, name).toEqual(['privacy']);
    }
  });
});
