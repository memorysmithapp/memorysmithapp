/**
 * AWS WAF in front of the core's API and the connector, as a choice of the
 * delivery (#709, ADR-040). Off, nothing of it exists and nothing costs more;
 * on, each of the two has a distribution with a web ACL of its own, at
 * most five rules that read no body, the API and the connector answer on their
 * distributions, and their functions are told the edge secret.
 */

import { readFileSync } from 'node:fs';
import { Match, Template } from 'aws-cdk-lib/assertions';
import { describe, expect, it } from 'vitest';
import { EDGE_HEADER } from '@memorysmithapp/contracts';
import { environmentOf, type EnvironmentConfig } from '../config/environments.js';
import { BODY_RULES, LENIENT_RULES } from '../constructs/edge-protection.js';
import { DEFAULT_WAF_RATE_LIMIT, wafOf } from '../installation/index.js';
import { FrontendHostingStack, frontendOriginsOf } from '../stacks/frontend-hosting.stack.js';
import { GithubDeliveryStack, InstallationDeliveryStack } from '../stacks/github-delivery.stack.js';
import { appFor, stacksOf } from './stacks.js';

/** The managed policies the Free plan admits: no cache, every viewer header but Host. */
const CACHING_DISABLED = '4135ea2d-6df8-44a3-9df3-4b5a84be39ad';
const ALL_VIEWER_EXCEPT_HOST_HEADER = 'b689b0a8-53d0-40ab-baf2-68738e2966ac';

function delivered(
  context: Record<string, unknown> = {},
  overrides: Partial<EnvironmentConfig> = {},
) {
  const app = appFor('staging', { alarmEmail: 'alarms@example.com', ...context });
  const stacks = stacksOf(app, overrides);
  const environment = { ...environmentOf(app.node), ...overrides };
  const hosting = new FrontendHostingStack(app, 'Frontend', {
    env: { account: environment.account, region: environment.region },
    hostedZone: stacks.network.hostedZone,
    certificate: stacks.network.siteCertificate,
    domainName: stacks.network.siteDomainName,
    origins: frontendOriginsOf(environment, stacks.network),
  });
  return {
    ...stacks,
    hosting,
    api: Template.fromStack(stacks.api),
    agent: Template.fromStack(stacks.agent),
    site: Template.fromStack(hosting),
  };
}

const ON = { waf: 'true', wafPlan: 'free' };

function functionEnvironment(template: Template, description: string): Record<string, unknown> {
  const found = Object.values(
    template.findResources('AWS::Lambda::Function', {
      Properties: { Description: Match.stringLikeRegexp(description) },
    }),
  );
  expect(found).toHaveLength(1);
  return (found[0]?.Properties?.Environment?.Variables ?? {}) as Record<string, unknown>;
}

describe('a delivery that leaves the WAF out', () => {
  const { api, agent, site } = delivered();

  it('declares no web ACL, no plan and no distribution in front of the APIs', () => {
    for (const template of [api, agent, site]) {
      template.resourceCountIs('AWS::WAFv2::WebACL', 0);
      template.resourceCountIs('AWS::PricingPlanManager::Subscription', 0);
    }
    // The uploads, the files and the catalog: the three it always had.
    api.resourceCountIs('AWS::CloudFront::Distribution', 3);
    agent.resourceCountIs('AWS::CloudFront::Distribution', 0);
    site.hasResourceProperties('AWS::CloudFront::Distribution', {
      DistributionConfig: Match.objectLike({ WebACLId: Match.absent() }),
    });
  });

  it('keeps the domains of API Gateway and tells no function an edge secret', () => {
    api.resourceCountIs('AWS::ApiGatewayV2::DomainName', 1);
    agent.resourceCountIs('AWS::ApiGatewayV2::DomainName', 1);
    expect(JSON.stringify(api.toJSON())).not.toContain('EDGE_SECRET');
    expect(JSON.stringify(agent.toJSON())).not.toContain('EDGE_SECRET');
    expect(JSON.stringify(api.toJSON())).not.toContain(EDGE_HEADER);
  });
});

describe('a delivery that puts the WAF in front, on the Free plan', () => {
  const { api, agent, site } = delivered(ON);

  it('gives the API and the connector each a web ACL of CloudFront and a plan', () => {
    for (const template of [api, agent]) {
      template.resourceCountIs('AWS::WAFv2::WebACL', 1);
      template.hasResourceProperties('AWS::WAFv2::WebACL', { Scope: 'CLOUDFRONT' });
      template.resourceCountIs('AWS::PricingPlanManager::Subscription', 1);
      template.hasResourceProperties('AWS::PricingPlanManager::Subscription', {
        PlanFamily: 'CloudFront',
        PlanTier: 'FREE',
        ResourceArns: [Match.anyValue(), { 'Fn::GetAtt': [Match.anyValue(), 'Arn'] }],
      });
    }
  });

  it('leaves the interface as it was: static and cached, and refused by the Free plan', () => {
    site.resourceCountIs('AWS::WAFv2::WebACL', 0);
    site.resourceCountIs('AWS::PricingPlanManager::Subscription', 0);
    site.hasResourceProperties('AWS::CloudFront::Distribution', {
      DistributionConfig: Match.objectLike({ WebACLId: Match.absent() }),
    });
  });

  it('serves the API and the connector from every edge location, which a plan requires', () => {
    // A distribution on PriceClass_100 is "not eligible" for a flat-rate plan.
    for (const template of [api, agent]) {
      template.hasResourceProperties('AWS::CloudFront::Distribution', {
        DistributionConfig: Match.objectLike({
          PriceClass: 'PriceClass_All',
          WebACLId: Match.anyValue(),
        }),
      });
    }
  });

  it('names each web ACL only in what AWS WAF accepts', () => {
    // WAF refuses a description outside this pattern, parentheses included,
    // and the stack rolls back: the first delivery of #709 did.
    const accepted = /^[\w+=:#@/\-,.][\w+=:#@/\-,.\s]+[\w+=:#@/\-,.]$/;
    for (const template of [api, agent]) {
      const acl = Object.values(template.findResources('AWS::WAFv2::WebACL'))[0];
      expect(String(acl?.Properties?.Description)).toMatch(accepted);
      expect(String(acl?.Properties?.Name)).toMatch(/^[\w-]{1,128}$/);
    }
  });

  it('holds at most five rules, no rule group of its own, and counts what reads a body', () => {
    for (const template of [api, agent]) {
      const acl = Object.values(template.findResources('AWS::WAFv2::WebACL'))[0];
      const rules = acl?.Properties?.Rules as Array<Record<string, any>>;
      expect(rules.length).toBeLessThanOrEqual(5);
      expect(JSON.stringify(rules)).not.toContain('RuleGroupReferenceStatement');
      expect(rules.map((rule) => rule['Name'])).toEqual([
        'RatePerAddress',
        'AWSManagedRulesAmazonIpReputationList',
        'AWSManagedRulesKnownBadInputsRuleSet',
        'AWSManagedRulesCommonRuleSet',
      ]);
      const rate = rules[0];
      expect(rate?.['Statement']?.RateBasedStatement).toEqual({
        Limit: DEFAULT_WAF_RATE_LIMIT,
        AggregateKeyType: 'IP',
        EvaluationWindowSec: 300,
      });
      // The Free plan has no custom response: a block answers 403.
      expect(rate?.['Action']).toEqual({ Block: {} });
      const counted = (name: string): string[] =>
        (
          rules.find((rule) => rule['Name'] === name)?.['Statement']?.ManagedRuleGroupStatement
            ?.RuleActionOverrides ?? []
        )
          .filter((override: any) => 'Count' in override.ActionToUse)
          .map((override: any) => override.Name);
      expect(counted('AWSManagedRulesCommonRuleSet')).toEqual([
        ...BODY_RULES.AWSManagedRulesCommonRuleSet,
        ...LENIENT_RULES,
      ]);
      expect(counted('AWSManagedRulesCommonRuleSet')).toContain('SizeRestrictions_BODY');
      expect(counted('AWSManagedRulesKnownBadInputsRuleSet')).toEqual([
        ...BODY_RULES.AWSManagedRulesKnownBadInputsRuleSet,
      ]);
    }
  });

  it('serves the API and the connector through a distribution on their own hosts', () => {
    for (const [template, host] of [
      [api, 'api.stg.memorysmith.app'],
      [agent, 'mcp.stg.memorysmith.app'],
    ] as const) {
      template.resourceCountIs('AWS::ApiGatewayV2::DomainName', 0);
      template.resourceCountIs('AWS::ApiGatewayV2::ApiMapping', 0);
      template.hasResourceProperties('AWS::CloudFront::Distribution', {
        DistributionConfig: Match.objectLike({
          Aliases: [host],
          WebACLId: Match.anyValue(),
          DefaultCacheBehavior: Match.objectLike({
            AllowedMethods: Match.arrayWith(['PUT', 'PATCH', 'POST', 'DELETE']),
            CachePolicyId: CACHING_DISABLED,
            OriginRequestPolicyId: ALL_VIEWER_EXCEPT_HOST_HEADER,
            ViewerProtocolPolicy: 'https-only',
          }),
          Origins: [
            Match.objectLike({
              OriginCustomHeaders: [
                {
                  HeaderName: EDGE_HEADER,
                  HeaderValue: '{{resolve:ssm:memorysmith-edge-secret-staging}}',
                },
              ],
            }),
          ],
        }),
      });
      // The record of the host moves to the distribution.
      template.hasResourceProperties('AWS::Route53::RecordSet', {
        Name: `${host}.`,
        AliasTarget: Match.objectLike({ HostedZoneId: Match.anyValue() }),
      });
      const record = Object.values(
        template.findResources('AWS::Route53::RecordSet', { Properties: { Name: `${host}.` } }),
      )[0];
      expect(JSON.stringify(record?.Properties?.AliasTarget)).toContain('DomainName');
      expect(JSON.stringify(record?.Properties?.AliasTarget)).not.toContain('RegionalDomainName');
    }
  });

  it('tells the core, the catalog and the connector the edge secret, never its value', () => {
    const secret = '{{resolve:ssm:memorysmith-edge-secret-staging}}';
    expect(functionEnvironment(api, '^MemorySmith core API')['EDGE_SECRET']).toBe(secret);
    expect(functionEnvironment(api, 'community catalog')['EDGE_SECRET']).toBe(secret);
    const connector = functionEnvironment(agent, '^MCP server');
    expect(connector['EDGE_SECRET']).toBe(secret);
    // It reaches the core at the address API Gateway gave it, built from the
    // id the stack already imports, so no export is added that turning the
    // WAF off would have to remove while it is read.
    const origin = JSON.stringify(connector['INTERNAL_API_ORIGIN']);
    expect(origin).toContain('.execute-api.');
    expect(origin).not.toContain('ApiEndpoint');
  });

  it('reaches the API from the catalog edge at its own address, with the header', () => {
    const catalog = Object.values(
      api.findResources('AWS::CloudFront::Distribution', {
        Properties: {
          DistributionConfig: { Comment: Match.stringLikeRegexp('community catalog') },
        },
      }),
    )[0];
    const origin = JSON.stringify(catalog?.Properties?.DistributionConfig?.Origins);
    expect(origin).toContain('"HttpApiF5A9A8A7","ApiEndpoint"');
    expect(origin).toContain(EDGE_HEADER);
    expect(origin).not.toContain('api.stg.memorysmith.app');
  });
});

describe('a delivery that puts the WAF in front at the prices of AWS WAF', () => {
  const { api, agent, site } = delivered({ waf: 'true', wafRateLimit: '8000' });

  it('subscribes no plan, and refuses past the limit with 429', () => {
    site.resourceCountIs('AWS::WAFv2::WebACL', 0);
    for (const template of [api, agent]) {
      template.resourceCountIs('AWS::PricingPlanManager::Subscription', 0);
      template.hasResourceProperties('AWS::WAFv2::WebACL', {
        Rules: Match.arrayWith([
          Match.objectLike({
            Name: 'RatePerAddress',
            Action: { Block: { CustomResponse: { ResponseCode: 429 } } },
            Statement: { RateBasedStatement: Match.objectLike({ Limit: 8000 }) },
          }),
        ]),
      });
    }
  });
});

describe('an installation on the default endpoints with the WAF in front', () => {
  const { api, agent } = delivered(ON, {
    installation: 'acme',
    hostedZoneName: null,
    hostedZoneId: null,
    hosts: {
      site: 'd1.cloudfront.net',
      api: 'abc.execute-api.us-east-1.amazonaws.com',
      mcp: 'def.execute-api.us-east-1.amazonaws.com',
      uploads: 'd2.cloudfront.net',
      files: 'd3.cloudfront.net',
    },
  });

  it('answers the hosts of its distributions, which the next pass writes in', () => {
    for (const [template, output] of [
      [api, 'ApiHost'],
      [agent, 'McpHost'],
    ] as const) {
      const value = JSON.stringify(template.toJSON().Outputs?.[output]?.Value);
      expect(value).toContain('DomainName');
      expect(value).not.toContain('execute-api');
      template.hasResourceProperties('AWS::CloudFront::Distribution', {
        DistributionConfig: Match.objectLike({ Aliases: Match.absent() }),
      });
    }
  });
});

describe('the variables of the WAF', () => {
  const reader = (context: Record<string, unknown>) => ({
    tryGetContext: (key: string) => context[key],
  });

  it('is off unless waf is true, whatever its limit and plan say', () => {
    expect(wafOf(reader({ wafPlan: 'free', wafRateLimit: '5' }), 'us-east-1')).toBeUndefined();
    expect(wafOf(reader({ waf: 'true' }), 'us-east-1')).toEqual({
      rateLimit: DEFAULT_WAF_RATE_LIMIT,
      plan: 'none',
    });
  });

  it('takes a limit from 100 to two billion, and a plan that is free or none', () => {
    expect(wafOf(reader({ waf: 'true', wafRateLimit: '100' }), 'us-east-1')?.rateLimit).toBe(100);
    for (const limit of ['99', '0', '7.5', '-1', 'many', '2000000001']) {
      expect(() => wafOf(reader({ waf: 'true', wafRateLimit: limit }), 'us-east-1'), limit).toThrow(
        'WAF_RATE_LIMIT',
      );
    }
    expect(() => wafOf(reader({ waf: 'true', wafPlan: 'pro' }), 'us-east-1')).toThrow('WAF_PLAN');
  });

  it('refuses a region other than us-east-1, where a web ACL of CloudFront cannot be', () => {
    expect(() => wafOf(reader({ waf: 'true' }), 'eu-west-1')).toThrow('us-east-1');
  });

  it('is on, on the Free plan, in both environments of memorysmith.app, and handed on by both workflows', () => {
    for (const workflow of ['staging', 'production']) {
      const text = readFileSync(
        new URL(`../../.github/workflows/${workflow}.yml`, import.meta.url),
        'utf8',
      );
      expect(text, workflow).toContain("WAF: ${{ vars.INSTALLATION == '' && 'true' || vars.WAF }}");
      expect(text, workflow).toContain(
        "WAF_PLAN: ${{ vars.INSTALLATION == '' && 'free' || vars.WAF_PLAN }}",
      );
      expect(text, workflow).toContain('WAF_RATE_LIMIT: ${{ vars.WAF_RATE_LIMIT }}');
    }
  });
});

describe('the roles that deliver', () => {
  it('may read and write the edge secret of their environment, and no other parameter', () => {
    const app = appFor('staging', { alarmEmail: 'alarms@example.com' });
    const environment = environmentOf(app.node);
    const github = new GithubDeliveryStack(app, 'MemorysmithGithubDelivery', {
      env: { account: environment.account, region: environment.region },
      repository: environment.repository,
      subject: environment.repositorySubject,
      staging: environment,
    });
    const installation = new InstallationDeliveryStack(app, 'Delivery', {
      env: { account: environment.account, region: environment.region },
      environment: {
        ...environment,
        installation: 'acme',
        oidcProviderArn: 'arn:aws:iam::1:oidc-provider/x',
      },
    });
    for (const [stack, name] of [
      [github, 'memorysmith-edge-secret-staging'],
      [installation, 'memorysmith-edge-secret-acme-staging'],
    ] as const) {
      const text = JSON.stringify(Template.fromStack(stack).toJSON());
      expect(text).toContain(`:parameter/${name}`);
      expect(text).toContain('ssm:PutParameter');
    }
  });
});
