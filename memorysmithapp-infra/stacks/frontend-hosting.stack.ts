/**
 * The SPA on S3 behind CloudFront with Origin Access Control. The bucket, the
 * distribution and its record, and nothing that is published into them: that
 * is the release stack, which goes last.
 *
 * The bucket is private: only the distribution reads it. The application
 * answers on the apex alone: `www` belongs to the organization's website,
 * served from its own repository (#508), and CloudFront refuses one name on
 * two distributions. The record is created here, in code, like every other
 * record of the zone.
 *
 * Every response carries the headers that keep the page its own: HSTS, no
 * framing, no sniffing, a referrer reduced to the origin across origins, and a
 * Content-Security-Policy enforced from the origins the interface reaches,
 * named from the same configuration the API, the uploads, the files and the
 * sign-in are declared from, so another installation gets its own.
 */

import { CfnOutput, Duration, RemovalPolicy, Stack, type StackProps } from 'aws-cdk-lib';
import {
  AllowedMethods,
  Distribution,
  Function as CloudFrontFunction,
  FunctionCode,
  FunctionEventType,
  HeadersFrameOption,
  HeadersReferrerPolicy,
  HttpVersion,
  PriceClass,
  ResponseHeadersPolicy,
  ViewerProtocolPolicy,
} from 'aws-cdk-lib/aws-cloudfront';
import { S3BucketOrigin } from 'aws-cdk-lib/aws-cloudfront-origins';
import { BlockPublicAccess, Bucket, BucketEncryption } from 'aws-cdk-lib/aws-s3';
import { ARecord, RecordTarget, type IHostedZone } from 'aws-cdk-lib/aws-route53';
import { CloudFrontTarget } from 'aws-cdk-lib/aws-route53-targets';
import type { ICertificate } from 'aws-cdk-lib/aws-certificatemanager';
import type { Construct } from 'constructs';
import type { EnvironmentConfig } from '../config/environments.js';
import { hostedUiOriginOf } from './identity.stack.js';

/**
 * The origins the interface reaches from the browser, besides its own. Each is
 * a string known at synthesis: this stack is deployed before the ones that
 * declare them, and a reference to any of those would deploy it with them.
 */
export interface FrontendOrigins {
  /** The product API, `apiOrigin` of the runtime configuration. */
  readonly api: string;
  /** Where the parts of an upload are PUT, `uploadsOrigin`. */
  readonly uploads: string;
  /** Where a kept file and an export are read, played and downloaded. */
  readonly files: string;
  /** The sign-in page, whose token endpoint the page calls, `cognitoDomain`. */
  readonly signIn: string;
  /**
   * Whether the community catalog is served, on a CloudFront distribution of
   * its own whose host is known only once the API stack is deployed.
   */
  readonly catalog: boolean;
}

/** The origins of an environment, from the hosts its network declares. */
export function frontendOriginsOf(
  environment: Pick<
    EnvironmentConfig,
    'hostedZoneName' | 'name' | 'installation' | 'region' | 'community'
  >,
  hosts: {
    readonly apiDomainName: string;
    readonly uploadsDomainName: string;
    readonly filesDomainName: string;
    readonly authDomainName: string;
  },
): FrontendOrigins {
  return {
    api: `https://${hosts.apiDomainName}`,
    uploads: `https://${hosts.uploadsDomainName}`,
    files: `https://${hosts.filesDomainName}`,
    signIn: hostedUiOriginOf(environment, hosts.authDomainName),
    catalog: environment.community,
  };
}

/**
 * The Content-Security-Policy of the interface, enforced. Each source is what
 * the page loads or calls, and nothing it does not:
 *
 * - scripts only from the bundle, with no inline script and no `eval`;
 * - styles from the bundle and the stylesheets of Google Fonts, and inline,
 *   because KaTeX, Mermaid, the editor and the paged layout of a print write
 *   `<style>` elements and `style` attributes as they draw;
 * - fonts from the bundle, from Google Fonts and as `data:`;
 * - images from anywhere on HTTPS, `data:` and `blob:`: a note shows an image
 *   by its web address (RN-KNW-054), a picture comes from Gravatar or the
 *   provider of the account, a chart is exported as `data:`, and a picture
 *   chosen is previewed as `blob:`;
 * - audio and video kept in a notebook, from the files host;
 * - calls to the API, the uploads and files hosts, the token endpoint of the
 *   sign-in, Gravatar's profiles, the bucket the archive of an import is PUT
 *   to by its own name, and, with a community, the distribution of its catalog;
 * - no plugin, no `<base>` elsewhere, no form sent elsewhere, and no page of
 *   another origin may frame it.
 */
export function contentSecurityPolicy(origins: FrontendOrigins, region: string): string {
  const connect = [
    "'self'",
    origins.api,
    origins.uploads,
    origins.files,
    origins.signIn,
    'https://api.gravatar.com',
    `https://*.s3.${region}.amazonaws.com`,
    ...(origins.catalog ? ['https://*.cloudfront.net'] : []),
  ];
  return [
    "default-src 'self'",
    "script-src 'self'",
    "style-src 'self' 'unsafe-inline' https://fonts.googleapis.com",
    "font-src 'self' data: https://fonts.gstatic.com",
    "img-src 'self' data: blob: https:",
    `media-src 'self' blob: ${origins.files}`,
    `connect-src ${[...new Set(connect)].join(' ')}`,
    "object-src 'none'",
    "base-uri 'self'",
    "form-action 'self'",
    "frame-ancestors 'none'",
  ].join('; ');
}

export interface FrontendHostingStackProps extends StackProps {
  /** Absent on the default endpoints of AWS: the distribution answers on its own host. */
  readonly hostedZone?: IHostedZone | undefined;
  /** CloudFront requires its certificate in us-east-1, by its own rule. */
  readonly certificate?: ICertificate | undefined;
  readonly domainName: string;
  /** What the page reaches besides itself, which its Content-Security-Policy names. */
  readonly origins: FrontendOrigins;
}

export class FrontendHostingStack extends Stack {
  readonly bucket: Bucket;
  readonly distribution: Distribution;
  /** On every behavior of the distribution, the default and any added after it. */
  readonly securityHeaders: ResponseHeadersPolicy;

  constructor(scope: Construct, id: string, props: FrontendHostingStackProps) {
    super(scope, id, props);

    const bucket = new Bucket(this, 'SiteBucket', {
      encryption: BucketEncryption.S3_MANAGED,
      blockPublicAccess: BlockPublicAccess.BLOCK_ALL,
      enforceSSL: true,
      removalPolicy: RemovalPolicy.DESTROY,
      autoDeleteObjects: true,
    });
    // Where a functional run publishes the document that names it to the connector.
    new CfnOutput(this, 'SiteBucketName', { value: bucket.bucketName });

    /**
     * A single-page app answers every path with index.html, with the router
     * taking it from there. Rewriting at the edge keeps a deep link working on
     * a hard refresh without turning the bucket into a website endpoint.
     */
    const rewrite = new CloudFrontFunction(this, 'SpaRewrite', {
      code: FunctionCode.fromInline(`
function handler(event) {
  var request = event.request;
  if (!request.uri.includes('.')) request.uri = '/index.html';
  return request;
}
`),
    });

    const securityHeaders = new ResponseHeadersPolicy(this, 'SecurityHeaders', {
      comment: 'MemorySmith interface: HSTS, no framing, no sniffing, its own CSP',
      securityHeadersBehavior: {
        contentSecurityPolicy: {
          contentSecurityPolicy: contentSecurityPolicy(props.origins, this.region),
          override: true,
        },
        // Two years and every subdomain; never preloaded, which a browser
        // keeps long after a domain stops asking for it.
        strictTransportSecurity: {
          accessControlMaxAge: Duration.days(730),
          includeSubdomains: true,
          preload: false,
          override: true,
        },
        frameOptions: { frameOption: HeadersFrameOption.DENY, override: true },
        contentTypeOptions: { override: true },
        referrerPolicy: {
          referrerPolicy: HeadersReferrerPolicy.STRICT_ORIGIN_WHEN_CROSS_ORIGIN,
          override: true,
        },
      },
    });

    // No WAF in front of the interface, which is static and cached; it guards
    // the API and the connector, where a request runs code (#709, ADR-040).
    const distribution = new Distribution(this, 'Distribution', {
      defaultBehavior: {
        origin: S3BucketOrigin.withOriginAccessControl(bucket),
        viewerProtocolPolicy: ViewerProtocolPolicy.REDIRECT_TO_HTTPS,
        allowedMethods: AllowedMethods.ALLOW_GET_HEAD_OPTIONS,
        compress: true,
        responseHeadersPolicy: securityHeaders,
        functionAssociations: [{ function: rewrite, eventType: FunctionEventType.VIEWER_REQUEST }],
      },
      defaultRootObject: 'index.html',
      ...(props.certificate
        ? {
            domainNames: [props.domainName],
            certificate: props.certificate,
          }
        : {}),
      httpVersion: HttpVersion.HTTP2_AND_3,
      priceClass: PriceClass.PRICE_CLASS_100,
      errorResponses: [
        { httpStatus: 403, responseHttpStatus: 200, responsePagePath: '/index.html' },
        { httpStatus: 404, responseHttpStatus: 200, responsePagePath: '/index.html' },
      ],
    });

    const zone = props.hostedZone;
    if (zone) {
      new ARecord(this, 'ApexRecord', {
        zone,
        recordName: props.domainName,
        target: RecordTarget.fromAlias(new CloudFrontTarget(distribution)),
      });
    } else {
      // What the next synthesis of the delivery reads back as this host (#342).
      new CfnOutput(this, 'SiteHost', { value: distribution.distributionDomainName });
    }

    this.bucket = bucket;
    this.distribution = distribution;
    this.securityHeaders = securityHeaders;
  }
}
