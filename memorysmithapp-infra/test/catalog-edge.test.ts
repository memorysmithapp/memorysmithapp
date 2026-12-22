/**
 * The edge of the community catalog forwards the public route of the catalog
 * and nothing else. Its origin is the API, behind the WAF at the address API
 * Gateway gave it with the header of the edge, so a path it forwarded outside
 * the catalog would reach any route of the API without passing the WAF. Every
 * other path is answered `404` by a function at the edge, which forwards
 * nothing.
 */

import { runInNewContext } from 'node:vm';
import { Match, Template } from 'aws-cdk-lib/assertions';
import { describe, expect, it } from 'vitest';
import { EDGE_HEADER } from '@memorysmithapp/contracts';
import { CATALOG_PATHS } from '../stacks/api.stack.js';
import { appFor, stacksOf } from './stacks.js';

const ALL_VIEWER_EXCEPT_HOST_HEADER = 'b689b0a8-53d0-40ab-baf2-68738e2966ac';

interface Behavior {
  PathPattern?: string;
  TargetOriginId: string;
  CachePolicyId: unknown;
  OriginRequestPolicyId?: string;
  ResponseHeadersPolicyId?: unknown;
  AllowedMethods: string[];
  FunctionAssociations?: Array<{ EventType: string; FunctionARN: unknown }>;
}

interface Edge {
  template: Template;
  config: {
    DefaultCacheBehavior: Behavior;
    CacheBehaviors?: Behavior[];
    Origins: Array<{ Id: string; OriginCustomHeaders?: Array<{ HeaderName: string }> }>;
  };
}

function edgeOf(context: Record<string, unknown>): Edge {
  const template = Template.fromStack(
    stacksOf(appFor('staging', { alarmEmail: 'alarms@example.com', ...context })).api,
  );
  const [catalog] = Object.values(
    template.findResources('AWS::CloudFront::Distribution', {
      Properties: { DistributionConfig: { Comment: Match.stringLikeRegexp('community catalog') } },
    }),
  );
  expect(catalog, 'no distribution of the community catalog').toBeDefined();
  return { template, config: catalog?.Properties.DistributionConfig };
}

/** The logical id of the one resource of a type whose comment matches. */
function idOf(template: Template, type: string, config: string, comment: RegExp): string {
  const found = Object.entries(template.findResources(type)).filter(([, resource]) =>
    comment.test(String(resource.Properties[config]?.Comment ?? '')),
  );
  expect(found).toHaveLength(1);
  return found[0]![0];
}

/** What the function on the default behavior answers to a request for `uri`. */
function answerOf(template: Template, functionArn: unknown, uri: string): unknown {
  const id = (functionArn as { 'Fn::GetAtt': [string, string] })['Fn::GetAtt'][0];
  const code = String(template.toJSON().Resources[id].Properties.FunctionCode);
  return runInNewContext(`${code}\nhandler(event)`, {
    event: { request: { method: 'GET', uri, querystring: {}, headers: {} } },
  });
}

describe.each([
  ['on the API host', {}],
  ['behind the WAF', { waf: 'true', wafPlan: 'free' }],
])('the edge of the community catalog %s', (_, context) => {
  const { template, config } = edgeOf(context);
  const behaviors = config.CacheBehaviors ?? [];

  it('forwards the public route of the catalog alone, with its cache, headers and CORS', () => {
    expect(behaviors.map((each) => each.PathPattern).sort()).toEqual(
      ['/public/catalog', '/public/catalog/*'].sort(),
    );
    expect([...CATALOG_PATHS].sort()).toEqual(behaviors.map((each) => each.PathPattern).sort());
    const cache = idOf(template, 'AWS::CloudFront::CachePolicy', 'CachePolicyConfig', /catalog/);
    const cors = idOf(
      template,
      'AWS::CloudFront::ResponseHeadersPolicy',
      'ResponseHeadersPolicyConfig',
      /catalog/,
    );
    for (const behavior of behaviors) {
      expect(behavior.CachePolicyId).toEqual({ Ref: cache });
      expect(behavior.ResponseHeadersPolicyId).toEqual({ Ref: cors });
      expect(behavior.OriginRequestPolicyId).toBe(ALL_VIEWER_EXCEPT_HOST_HEADER);
      expect(behavior.AllowedMethods.sort()).toEqual(['GET', 'HEAD', 'OPTIONS']);
      expect(behavior.FunctionAssociations).toBeUndefined();
    }
  });

  it('answers 404 at the edge to any other path, forwarding nothing', () => {
    const fallback = config.DefaultCacheBehavior;
    const [association, ...more] = fallback.FunctionAssociations ?? [];
    expect(more).toEqual([]);
    expect(association?.EventType).toBe('viewer-request');
    // Nothing of the catalog's cache, headers or forwarding is on it.
    expect(fallback.AllowedMethods.sort()).toEqual(['GET', 'HEAD']);
    expect(fallback.OriginRequestPolicyId).toBeUndefined();
    for (const uri of ['/', '/portability/models', '/me', '/public/catalogue', '/public']) {
      expect(answerOf(template, association?.FunctionARN, uri)).toEqual(
        expect.objectContaining({ statusCode: 404 }),
      );
    }
  });

  it('keeps one origin, the API, for the route it forwards', () => {
    expect(config.Origins).toHaveLength(1);
    const [origin] = config.Origins;
    for (const behavior of [config.DefaultCacheBehavior, ...behaviors]) {
      expect(behavior.TargetOriginId).toBe(origin?.Id);
    }
    if ('waf' in context) {
      expect(origin?.OriginCustomHeaders?.map((each) => each.HeaderName)).toEqual([EDGE_HEADER]);
    }
  });
});

describe('the paths the edge forwards', () => {
  it('cover every route of the API the public catalog answers on', () => {
    const template = Template.fromStack(
      stacksOf(appFor('staging', { alarmEmail: 'alarms@example.com' })).api,
    );
    const routes = Object.values(template.findResources('AWS::ApiGatewayV2::Route'))
      .map((route) => String(route.Properties.RouteKey))
      .filter((key) => key.includes('/public/'));
    expect(routes.sort()).toEqual(['GET /public/catalog', 'GET /public/catalog/{proxy+}']);
  });
});
