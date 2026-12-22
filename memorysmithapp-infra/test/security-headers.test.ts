/**
 * The interface answers with the headers that keep the page its own: HSTS of
 * two years with its subdomains and no preload, no framing, no sniffing, a
 * referrer reduced to the origin across origins, and a Content-Security-Policy
 * that is enforced, never only reported. The origins it names come from the
 * configuration of the environment, so another installation names its own.
 */

import { Match, Template } from 'aws-cdk-lib/assertions';
import { describe, expect, it } from 'vitest';
import { environmentOf } from '../config/environments.js';
import {
  contentSecurityPolicy,
  FrontendHostingStack,
  frontendOriginsOf,
} from '../stacks/frontend-hosting.stack.js';
import { NetworkStack } from '../stacks/network.stack.js';
import { appFor } from './stacks.js';

function hostingOf(name: 'production' | 'staging', context: Record<string, unknown> = {}) {
  const app = appFor(name, { alarmEmail: 'alarms@example.com', ...context });
  const environment = environmentOf(app.node);
  const env = { account: environment.account, region: environment.region };
  const network = new NetworkStack(app, 'Network', { env, environment });
  const hosting = new FrontendHostingStack(app, 'Frontend', {
    env,
    hostedZone: network.hostedZone,
    certificate: network.siteCertificate,
    domainName: network.siteDomainName,
    origins: frontendOriginsOf(environment, network),
  });
  return { hosting, template: Template.fromStack(hosting) };
}

/** The directives of a policy, by name. */
function directives(policy: string): Record<string, string[]> {
  return Object.fromEntries(
    policy.split(';').map((part) => {
      const [name = '', ...sources] = part.trim().split(/\s+/);
      return [name, sources];
    }),
  );
}

function policyOf(template: Template): string {
  const [policy] = Object.values(template.findResources('AWS::CloudFront::ResponseHeadersPolicy'));
  return policy?.Properties.ResponseHeadersPolicyConfig.SecurityHeadersConfig.ContentSecurityPolicy
    .ContentSecurityPolicy as string;
}

describe('the security headers of the interface', () => {
  it('are set on every behavior of the distribution', () => {
    const { template } = hostingOf('production');
    template.resourceCountIs('AWS::CloudFront::ResponseHeadersPolicy', 1);
    const [id] = Object.keys(template.findResources('AWS::CloudFront::ResponseHeadersPolicy'));
    const [distribution] = Object.values(template.findResources('AWS::CloudFront::Distribution'));
    const config = distribution?.Properties.DistributionConfig;
    const behaviors = [config.DefaultCacheBehavior, ...(config.CacheBehaviors ?? [])];
    for (const behavior of behaviors) {
      expect(behavior.ResponseHeadersPolicyId).toEqual({ Ref: id });
    }
  });

  it('say HSTS for two years with the subdomains, DENY, nosniff and the referrer policy', () => {
    const { template } = hostingOf('production');
    template.hasResourceProperties('AWS::CloudFront::ResponseHeadersPolicy', {
      ResponseHeadersPolicyConfig: {
        SecurityHeadersConfig: {
          StrictTransportSecurity: {
            AccessControlMaxAgeSec: 63_072_000,
            IncludeSubdomains: true,
            Preload: false,
            Override: true,
          },
          FrameOptions: { FrameOption: 'DENY', Override: true },
          ContentTypeOptions: { Override: true },
          ReferrerPolicy: { ReferrerPolicy: 'strict-origin-when-cross-origin', Override: true },
          ContentSecurityPolicy: { ContentSecurityPolicy: Match.anyValue(), Override: true },
        },
      },
    });
    // Enforced: there is no report-only header beside it.
    const [policy] = Object.values(
      template.findResources('AWS::CloudFront::ResponseHeadersPolicy'),
    );
    expect(JSON.stringify(policy)).not.toMatch(/report-only/i);
  });

  it('enforce a policy naming the hosts of the environment and nothing inline but styles', () => {
    const { template } = hostingOf('staging');
    const policy = directives(policyOf(template));

    expect(policy['default-src']).toEqual(["'self'"]);
    expect(policy['script-src']).toEqual(["'self'"]);
    expect(policy['object-src']).toEqual(["'none'"]);
    expect(policy['base-uri']).toEqual(["'self'"]);
    expect(policy['form-action']).toEqual(["'self'"]);
    expect(policy['frame-ancestors']).toEqual(["'none'"]);
    expect(policy['style-src']).toEqual([
      "'self'",
      "'unsafe-inline'",
      'https://fonts.googleapis.com',
    ]);
    expect(policy['connect-src']).toEqual([
      "'self'",
      'https://api.stg.memorysmith.app',
      'https://uploads.stg.memorysmith.app',
      'https://files.stg.memorysmith.app',
      'https://auth.stg.memorysmith.app',
      'https://api.gravatar.com',
      'https://*.s3.us-east-1.amazonaws.com',
      'https://*.cloudfront.net',
    ]);
    expect(policy['media-src']).toEqual(["'self'", 'blob:', 'https://files.stg.memorysmith.app']);
    // Nothing anywhere runs a string as code.
    expect(policyOf(template)).not.toContain('unsafe-eval');
    // CloudFront takes a policy of at most 1,783 characters.
    expect(policyOf(template).length).toBeLessThanOrEqual(1783);
  });

  it('name no catalog where the environment keeps no community', () => {
    const { template } = hostingOf('staging', { community: 'false' });
    expect(directives(policyOf(template))['connect-src']).not.toContain('https://*.cloudfront.net');
  });

  it('name the prefix domain of the sign-in and the region of an installation on the default endpoints', () => {
    const environment = environmentOf(
      { tryGetContext: (key: string) => ({ environment: 'staging' })[key] },
      { INSTALLATION: 'acme', AWS_ACCOUNT_ID: '222222222222', AWS_REGION: 'sa-east-1' },
    );
    const origins = frontendOriginsOf(environment, {
      apiDomainName: 'abc123.execute-api.sa-east-1.amazonaws.com',
      uploadsDomainName: 'd111.cloudfront.net',
      filesDomainName: 'd222.cloudfront.net',
      authDomainName: 'auth.null',
    });
    const policy = directives(contentSecurityPolicy(origins, environment.region));
    expect(policy['connect-src']).toEqual(
      expect.arrayContaining([
        'https://abc123.execute-api.sa-east-1.amazonaws.com',
        'https://d111.cloudfront.net',
        'https://d222.cloudfront.net',
        'https://memorysmith-acme-staging.auth.sa-east-1.amazoncognito.com',
        'https://*.s3.sa-east-1.amazonaws.com',
      ]),
    );
  });
});
