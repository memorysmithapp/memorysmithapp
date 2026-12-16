/**
 * An environment that keeps no community catalog: no edge, no public route,
 * no permission to empty an edge, and the core and the connector told so.
 * The project's own environments keep theirs as they were.
 */

import { describe, expect, it } from 'vitest';
import { Template } from 'aws-cdk-lib/assertions';
import { environmentOf } from '../config/environments.js';
import { appFor, stacksOf } from './stacks.js';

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
