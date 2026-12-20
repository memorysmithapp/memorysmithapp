/**
 * AWS WAF in front of what the product serves, where a delivery puts it there
 * (#709, ADR-040): one web ACL per distribution, the site's, the core's API's
 * and the connector's, and the distribution that serves each HTTP API.
 *
 * Every web ACL holds the same four rules, within the five of CloudFront's
 * flat-rate Free plan, which counts the managed rule groups of AWS among them
 * and admits no rule group of our own:
 *
 *  1. a rate limit per address over five minutes;
 *  2. AWS's list of addresses of bad reputation;
 *  3. AWS's known bad inputs, without the rules that read a body;
 *  4. AWS's core rule set, without the rules that read a body.
 *
 * The rules that read a body only count: a note's Markdown holds code blocks
 * with `<script>` and SQL, notes pass the 8 KB the core rule set refuses, and
 * every write of the interface and of the connector carries a note in its
 * body. A request without a user agent, and a script in the query of a search
 * for one, only count too. Everything else those groups block, they block.
 *
 * A web ACL of CloudFront is created in us-east-1 alone, which is why the WAF
 * is refused elsewhere (`wafOf`); and on a plan it serves that distribution
 * alone, which is why each has its own.
 */

import { Duration } from 'aws-cdk-lib';
import {
  AllowedMethods,
  CachePolicy,
  Distribution,
  HttpVersion,
  OriginProtocolPolicy,
  OriginRequestPolicy,
  PriceClass,
  ViewerProtocolPolicy,
  type IDistribution,
} from 'aws-cdk-lib/aws-cloudfront';
import { HttpOrigin } from 'aws-cdk-lib/aws-cloudfront-origins';
import type { ICertificate } from 'aws-cdk-lib/aws-certificatemanager';
import type { HttpApi } from 'aws-cdk-lib/aws-apigatewayv2';
import { CfnSubscription } from 'aws-cdk-lib/aws-pricingplanmanager';
import { CfnWebACL } from 'aws-cdk-lib/aws-wafv2';
import { Construct } from 'constructs';
import { EDGE_HEADER } from '@memorysmithapp/contracts';
import { hostOf } from './deployment.js';
import {
  edgeSecretName,
  physicalName,
  type EnvironmentConfig,
  type WafConfig,
} from '../config/environments.js';

/** The rules of a managed group that read the body of a request, which only count. */
export const BODY_RULES = {
  AWSManagedRulesCommonRuleSet: [
    'SizeRestrictions_BODY',
    'GenericLFI_BODY',
    'GenericRFI_BODY',
    'CrossSiteScripting_BODY',
    'EC2MetaDataSSRF_BODY',
  ],
  AWSManagedRulesKnownBadInputsRuleSet: ['JavaDeserializationRCE_BODY', 'Log4JRCE_BODY'],
} as const;

/**
 * Rules of the core rule set a client of the product may trip without meaning
 * harm, which only count: a client of MCP that sends no user agent, a person
 * searching their notes for `<script>`, and the authorization of an assistant
 * that runs on the person's machine, whose `redirect_uri` is a loopback
 * address such as `http://127.0.0.1:<port>/callback` (RFC 8252), which the two
 * rules of a URL with an address in the query read as a forgery of a request
 * to the server, as the first delivery of staging found (#709).
 */
export const LENIENT_RULES = [
  'NoUserAgent_HEADER',
  'CrossSiteScripting_QUERYARGUMENTS',
  'EC2MetaDataSSRF_QUERYARGUMENTS',
  'GenericRFI_QUERYARGUMENTS',
] as const;

/**
 * The value CloudFront adds to every request it forwards to an HTTP API, read
 * by CloudFormation from the parameter `deliver` writes, never from the
 * repository or the template. It is in the configuration of the distribution
 * in clear anyway, which is why a parameter of type String, which costs
 * nothing and which CloudFront and Lambda can be given, holds it.
 */
export function edgeSecretOf(environment: EnvironmentConfig): string {
  return `{{resolve:ssm:${edgeSecretName(environment)}}}`;
}

export interface EdgeWebAclProps {
  readonly environment: EnvironmentConfig;
  readonly waf: WafConfig;
  /** What the web ACL protects, in its name: `site`, `api` or `mcp`. */
  readonly surface: string;
}

/** The web ACL of one distribution (#709). */
export class EdgeWebAcl extends Construct {
  readonly webAcl: CfnWebACL;

  constructor(scope: Construct, id: string, props: EdgeWebAclProps) {
    super(scope, id);
    const name = physicalName(props.environment, `memorysmith-${props.surface}`);
    const visibility = (metric: string): CfnWebACL.VisibilityConfigProperty => ({
      cloudWatchMetricsEnabled: true,
      metricName: `${name}-${metric}`,
      sampledRequestsEnabled: true,
    });
    const managed = (
      priority: number,
      group: string,
      counted: readonly string[],
    ): CfnWebACL.RuleProperty => ({
      name: group,
      priority,
      overrideAction: { none: {} },
      statement: {
        managedRuleGroupStatement: {
          vendorName: 'AWS',
          name: group,
          ...(counted.length > 0
            ? {
                ruleActionOverrides: counted.map((rule) => ({
                  name: rule,
                  actionToUse: { count: {} },
                })),
              }
            : {}),
        },
      },
      visibilityConfig: visibility(group),
    });

    this.webAcl = new CfnWebACL(this, 'WebAcl', {
      name,
      description: `MemorySmith ${props.surface}, ${props.environment.name}, #709`,
      scope: 'CLOUDFRONT',
      defaultAction: { allow: {} },
      visibilityConfig: visibility('all'),
      rules: [
        {
          name: 'RatePerAddress',
          priority: 0,
          // The Free plan answers with the 403 of a block; a custom response
          // is of the paid plans and of AWS WAF at its prices, which answer 429.
          action: {
            block: props.waf.plan === 'free' ? {} : { customResponse: { responseCode: 429 } },
          },
          statement: {
            rateBasedStatement: {
              limit: props.waf.rateLimit,
              aggregateKeyType: 'IP',
              evaluationWindowSec: 300,
            },
          },
          visibilityConfig: visibility('rate'),
        },
        managed(1, 'AWSManagedRulesAmazonIpReputationList', []),
        managed(
          2,
          'AWSManagedRulesKnownBadInputsRuleSet',
          BODY_RULES.AWSManagedRulesKnownBadInputsRuleSet,
        ),
        managed(3, 'AWSManagedRulesCommonRuleSet', [
          ...BODY_RULES.AWSManagedRulesCommonRuleSet,
          ...LENIENT_RULES,
        ]),
      ],
    });
  }
}

/**
 * Puts a distribution and its web ACL on CloudFront's flat-rate Free plan,
 * where the delivery chose it: AWS activates a free subscription at once, and
 * an account holds three. Deleting it, as a delivery that turns the plan or
 * the WAF off does, before the distribution, returns the distribution to its
 * prices.
 */
export function freePlanOf(
  scope: Construct,
  id: string,
  waf: WafConfig,
  distribution: IDistribution,
  webAcl: CfnWebACL,
): CfnSubscription | undefined {
  if (waf.plan !== 'free') return undefined;
  return new CfnSubscription(scope, id, {
    planFamily: 'CloudFront',
    planTier: 'FREE',
    resourceArns: [distribution.distributionArn, webAcl.attrArn],
  });
}

export interface ApiEdgeProps {
  readonly environment: EnvironmentConfig;
  readonly waf: WafConfig;
  readonly surface: 'api' | 'mcp';
  readonly httpApi: HttpApi;
  /** The host the product names, and its certificate, in us-east-1; absent on the default endpoints. */
  readonly domainName?: string | undefined;
  readonly certificate?: ICertificate | undefined;
}

/**
 * The distribution an HTTP API is served through where the WAF is in front
 * (#709): every method, nothing kept, every header of the viewer but Host
 * forwarded, `Authorization` included, through the policies AWS manages, the
 * only ones the Free plan admits; and the header of the edge added, which the
 * function behind refuses a request without.
 */
export class ApiEdge extends Construct {
  readonly distribution: Distribution;
  readonly webAcl: CfnWebACL;

  constructor(scope: Construct, id: string, props: ApiEdgeProps) {
    super(scope, id);
    this.webAcl = new EdgeWebAcl(this, 'Waf', {
      environment: props.environment,
      waf: props.waf,
      surface: props.surface,
    }).webAcl;
    this.distribution = new Distribution(this, 'Distribution', {
      comment: `MemorySmith ${props.surface} (${props.environment.name})`,
      ...(props.domainName && props.certificate
        ? { domainNames: [props.domainName], certificate: props.certificate }
        : {}),
      httpVersion: HttpVersion.HTTP2_AND_3,
      // A flat-rate plan takes only a distribution on every edge location:
      // one on PriceClass_100 is "not eligible", as staging found (#709).
      priceClass:
        props.waf.plan === 'free' ? PriceClass.PRICE_CLASS_ALL : PriceClass.PRICE_CLASS_100,
      webAclId: this.webAcl.attrArn,
      defaultBehavior: {
        origin: new HttpOrigin(hostOf(props.httpApi.apiEndpoint), {
          protocolPolicy: OriginProtocolPolicy.HTTPS_ONLY,
          // API Gateway gives a request 30 seconds, and so does CloudFront.
          readTimeout: Duration.seconds(30),
          customHeaders: { [EDGE_HEADER]: edgeSecretOf(props.environment) },
        }),
        allowedMethods: AllowedMethods.ALLOW_ALL,
        cachePolicy: CachePolicy.CACHING_DISABLED,
        originRequestPolicy: OriginRequestPolicy.ALL_VIEWER_EXCEPT_HOST_HEADER,
        viewerProtocolPolicy: ViewerProtocolPolicy.HTTPS_ONLY,
        compress: false,
      },
    });
    freePlanOf(this, 'Plan', props.waf, this.distribution, this.webAcl);
  }
}
