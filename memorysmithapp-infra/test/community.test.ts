/**
 * An environment that keeps no community catalog: no edge, no public route,
 * no permission to empty an edge, and the core and the connector told so.
 * The project's own environments keep theirs as they were.
 */

import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { Template } from 'aws-cdk-lib/assertions';
import { environmentOf } from '../config/environments.js';
import { CATALOG_QUERY_STRINGS } from '../stacks/api.stack.js';
import { appFor, stacksOf } from './stacks.js';

/** The public route of the catalog, whose query strings its edge has to key on. */
const CATALOG_ROUTE = join(
  dirname(fileURLToPath(import.meta.url)),
  '..',
  '..',
  'memorysmithapp-backend',
  'services',
  'portability',
  'src',
  'adapters',
  'catalog-http.ts',
);

function variablesOf(template: Template, description: RegExp): Record<string, unknown> {
  const functions = template.findResources('AWS::Lambda::Function');
  const found = Object.values(functions).find((resource) =>
    description.test(
      String((resource as { Properties: { Description?: string } }).Properties.Description),
    ),
  ) as { Properties: { Environment: { Variables: Record<string, unknown> } } } | undefined;
  if (!found) throw new Error(`No function described as ${description}`);
  return found.Properties.Environment.Variables;
}

function catalogEdges(template: Template): number {
  return Object.values(template.findResources('AWS::CloudFront::Distribution')).filter((resource) =>
    /community catalog/.test(
      String(
        (resource as { Properties: { DistributionConfig: { Comment?: string } } }).Properties
          .DistributionConfig.Comment,
      ),
    ),
  ).length;
}

describe('the community catalog of an environment', () => {
  it('is kept by the project’s own environments, as it was', () => {
    const { api, agent } = stacksOf(appFor('staging'));
    expect(api.catalogOrigin).not.toBeNull();
    const template = Template.fromStack(api);
    expect(catalogEdges(template)).toBe(1);
    template.hasResourceProperties('AWS::ApiGatewayV2::Route', { RouteKey: 'GET /public/catalog' });
    const core = variablesOf(template, /core API/);
    expect(core['COMMUNITY']).toBe('on');
    expect(core['CATALOG_DISTRIBUTION_ID']).toBeDefined();
    expect(variablesOf(Template.fromStack(agent), /MCP server/)['COMMUNITY']).toBe('on');
  });

  it('keeps a copy apart for every query string the public route reads', () => {
    const read = [
      ...readFileSync(CATALOG_ROUTE, 'utf8').matchAll(/c\.req\.quer(?:y|ies)\('([^']+)'\)/g),
    ].map((match) => match[1]);
    expect(read.length).toBeGreaterThan(0);
    expect([...CATALOG_QUERY_STRINGS].sort()).toEqual([...new Set(read)].sort());

    const template = Template.fromStack(stacksOf(appFor('staging')).api);
    const policies = Object.values(template.findResources('AWS::CloudFront::CachePolicy')).map(
      (resource) =>
        (
          resource as {
            Properties: {
              CachePolicyConfig: {
                Comment?: string;
                ParametersInCacheKeyAndForwardedToOrigin: {
                  QueryStringsConfig: { QueryStringBehavior: string; QueryStrings?: string[] };
                };
              };
            };
          }
        ).Properties.CachePolicyConfig,
    );
    const catalog = policies.find((policy) => /catalog/.test(policy.Comment ?? ''));
    expect(catalog).toBeDefined();
    const queries = catalog!.ParametersInCacheKeyAndForwardedToOrigin.QueryStringsConfig;
    expect(queries.QueryStringBehavior).toBe('whitelist');
    expect([...(queries.QueryStrings ?? [])].sort()).toEqual(
      ['cursor', 'language', 'limit', 'q', 'tag'].sort(),
    );
  });

  it('leaves out the edge, the public route and its function where it is off', () => {
    const { api, agent } = stacksOf(appFor('staging'), { community: false });
    expect(api.catalogOrigin).toBeNull();
    const template = Template.fromStack(api);
    expect(catalogEdges(template)).toBe(0);
    const routes = Object.values(template.findResources('AWS::ApiGatewayV2::Route')).map(
      (route) => (route as { Properties: { RouteKey: string } }).Properties.RouteKey,
    );
    expect(routes.filter((key) => key.includes('/public/catalog'))).toEqual([]);
    expect(JSON.stringify(template.toJSON())).not.toContain('community catalog: the public');
    expect(JSON.stringify(template.toJSON())).not.toContain('cloudfront:CreateInvalidation');
    const core = variablesOf(template, /core API/);
    expect(core['COMMUNITY']).toBe('off');
    expect(core).not.toHaveProperty('CATALOG_DISTRIBUTION_ID');
    expect(variablesOf(Template.fromStack(agent), /MCP server/)['COMMUNITY']).toBe('off');
  });

  it('is left out of the project’s staging only when a delivery says so, never out of production', () => {
    expect(environmentOf(appFor('staging').node).community).toBe(true);
    expect(environmentOf(appFor('staging', { community: 'false' }).node).community).toBe(false);
    expect(
      environmentOf(appFor('production', { alarmEmail: 'ops@example.com' }).node, {}).community,
    ).toBe(true);
    expect(() =>
      environmentOf(
        appFor('production', { community: 'false', alarmEmail: 'ops@example.com' }).node,
        {},
      ),
    ).toThrow('Production keeps the community');
    expect(() => environmentOf(appFor('staging', { community: 'maybe' }).node)).toThrow(
      'true or false',
    );
  });
});
