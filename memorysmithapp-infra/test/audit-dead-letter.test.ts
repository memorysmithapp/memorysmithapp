/**
 * An event the audit consumer could not record after its retries is kept in
 * a dead-letter queue, in every environment, instead of being dropped (#699).
 */

import { Match, Template } from 'aws-cdk-lib/assertions';
import { describe, expect, it } from 'vitest';
import { appFor, stacksOf } from './stacks.js';

describe('the events the audit consumer fails to record', () => {
  it.each([
    ['production', { alarmEmail: 'ops@example.com' }],
    ['staging', {}],
  ] as const)('are kept in a dead-letter queue in %s, alarms off', (name, context) => {
    const { projections } = stacksOf(appFor(name, context));
    const template = Template.fromStack(projections);
    template.hasResourceProperties('AWS::SQS::Queue', {
      QueueName: Match.stringLikeRegexp('mv-audit-dlq'),
      MessageRetentionPeriod: 14 * 24 * 3600,
    });
    const rule = Object.values(
      template.findResources('AWS::Events::Rule', {
        Properties: { Description: 'Every event of every service reaches the audit trail.' },
      }),
    )[0] as { Properties: { Targets: Array<{ DeadLetterConfig?: { Arn?: unknown } }> } };
    expect(rule.Properties.Targets[0]?.DeadLetterConfig?.Arn).toBeDefined();
  });
});
