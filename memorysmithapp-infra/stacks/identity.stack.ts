/**
 * Identity stack for the CIMD spike: Cognito user pool, hosted-UI domain, the
 * single pre-registered app client used by the authorization proxy, a test
 * user, and a STUB pre-token-generation trigger that injects a fixed
 * subscription_id (INV-02, ADR-009).
 *
 * The real trigger, which reads the active_subscription attribute and the
 * user-subscription link, replaces the stub in delivery 5.
 */

import {
  CfnOutput,
  Duration,
  RemovalPolicy,
  SecretValue,
  Stack,
  type StackProps,
} from 'aws-cdk-lib';
import * as cognito from 'aws-cdk-lib/aws-cognito';
import * as iam from 'aws-cdk-lib/aws-iam';
import * as kms from 'aws-cdk-lib/aws-kms';
import type { CfnFunction, IFunction } from 'aws-cdk-lib/aws-lambda';
import type { NodejsFunction } from 'aws-cdk-lib/aws-lambda-nodejs';
import { Secret } from 'aws-cdk-lib/aws-secretsmanager';
import type { ITable } from 'aws-cdk-lib/aws-dynamodb';
import type { Construct } from 'constructs';
import { ARecord, RecordTarget, type IHostedZone } from 'aws-cdk-lib/aws-route53';
import { UserPoolDomainTarget } from 'aws-cdk-lib/aws-route53-targets';
import type { ICertificate } from 'aws-cdk-lib/aws-certificatemanager';
import { ServiceLambda } from '../constructs/service-lambda.js';
import { Inbox } from '../constructs/inbox.js';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { readFileSync } from 'node:fs';
import {
  developmentOrigins,
  MICROSOFT_CONSUMERS_ISSUER,
  physicalName,
  socialProviderSecretName,
  suitePasswordsAdmitted,
  type EnvironmentConfig,
} from '../config/environments.js';
import {
  entraTenantOf,
  identityProviderSecretName,
  relaySecretName,
} from '../installation/index.js';

const here = dirname(fileURLToPath(import.meta.url));

/**
 * Where the sign-in page answers: `auth.` of the zone on an installation that
 * has one, and the prefix domain Cognito gives the pool otherwise. A string
 * known at synthesis, so the hosting of the interface, deployed before this
 * stack, names it in what the page may reach.
 */
export function hostedUiOriginOf(
  environment: Pick<EnvironmentConfig, 'hostedZoneName' | 'name' | 'installation' | 'region'>,
  authDomainName: string,
): string {
  return environment.hostedZoneName
    ? `https://${authDomainName}`
    : `https://${physicalName(environment, 'memorysmith')}.auth.${environment.region}.amazoncognito.com`;
}

export interface IdentityStackProps extends StackProps {
  readonly environment: EnvironmentConfig;
  /** The host of the interface, where the sign-in page returns to. */
  readonly siteDomainName: string;
  /** mv-access, where the links of the user live (exception 1 of INV-01). */
  accessTable: ITable;
  /** Public origin of the MCP service, e.g. https://mcp.memorysmith.app */
  mcpOrigin: string;
  /** The sign-in page lives here, e.g. auth.memorysmith.app */
  authDomainName: string;
  /** Absent on the default endpoints of AWS, with the zone: the prefix domain of the pool. */
  authCertificate?: ICertificate | undefined;
  hostedZone?: IHostedZone | undefined;
  /** The address the messages of the pool leave from, on a verified identity (network.stack). */
  readonly senderAddress: string;
}

/**
 * The templates of the pool, which the custom message trigger replaces.
 *
 * Every invitation, confirmation code and forgot-password code is written by
 * the trigger, in HTML, with the signature of the brand and in the language of
 * the account (RN-ACC-042, RN-ACC-018; `pool-messages.ts` in the Access
 * service). They used to be the provider's factory text, and then these
 * templates, in plain text and in en-US whatever the account spoke. What stays
 * here is what the pool would send for a message the trigger left unanswered,
 * which none of the three is, kept in the product's words so that the pool
 * never holds the provider's text again.
 *
 * **Three messages, two templates.** Cognito uses the verification template
 * for the confirmation code AND for the forgot-password code, so that text has
 * to serve both errands. It is written to say what the code is for without
 * claiming which of the two it is.
 */
/**
 * Outside production a subject says which environment sent it, before anything
 * else: an invitation from staging looks exactly like one from production, and
 * the account it creates is thrown away with the environment.
 */
function subject(environment: EnvironmentConfig, text: string): string {
  return environment.name === 'production' ? text : `[${environment.name}] ${text}`;
}

const invitation = (
  environment: EnvironmentConfig,
  site: string,
): cognito.UserInvitationConfig => ({
  emailSubject: subject(environment, 'Your MemorySmith.app account'),
  emailBody: [
    'Your MemorySmith account has been created.',
    '',
    'Username: {username}',
    'Temporary password: {####}',
    '',
    `Sign in at https://${site} and choose a password of your own on`,
    'the first visit. The one above works once.',
    '',
    'MemorySmith keeps knowledge notebooks in Markdown and serves them to AI',
    'tools. If you were not expecting this message, ignore it: without that',
    'first sign-in, the account does nothing.',
  ].join('\n'),
});

const verification = (
  environment: EnvironmentConfig,
  site: string,
): cognito.UserVerificationConfig => ({
  emailStyle: cognito.VerificationEmailStyle.CODE,
  emailSubject: subject(environment, 'Your MemorySmith code'),
  emailBody: [
    // No full stop after the digits: somebody copying a code out of an email
    // copies what they see, and a period sitting against the last digit reads
    // as part of it often enough to be worth losing.
    'Your MemorySmith code is {####}',
    '',
    `It was requested at https://${site}, to confirm your address or to`,
    'set a new password. If it was not you, ignore this message: without the',
    'code, nothing happens.',
  ].join('\n'),
});

export class IdentityStack extends Stack {
  readonly userPool: cognito.UserPool;
  readonly userPoolDomain: cognito.UserPoolDomain;
  /**
   * Where the sign-in page answers. Everything that builds an OAuth URL reads
   * this instead of assembling one, so the day the domain changes there is a
   * single place that knows.
   */
  readonly hostedUiOrigin: string;
  readonly proxyClient: cognito.UserPoolClient;
  /** The app client the SPA authenticates with (authorization code + PKCE). */
  readonly webClient: cognito.UserPoolClient;
  /** The issuer every service validates tokens against. */
  readonly issuer: string;
  /**
   * The provider the sign-in goes straight to, sent as `identity_provider` on
   * `/authorize`, when the installation signs in only through it (#395).
   */
  readonly directProvider: string | null;
  /**
   * How the open edition's own messages leave (#705): the invitation to a
   * person and the notices to the platform administrator. Null when the
   * installation declares no address of its administrator, or is enterprise.
   */
  readonly notices: NoticeWiring | null;
  /** The function every message leaves through when the installation has its own relay (#396). */
  readonly mailFunction: IFunction | null;

  constructor(scope: Construct, id: string, props: IdentityStackProps) {
    super(scope, id, props);

    /**
     * Where the active subscription becomes a signed claim (INV-02). It
     * reads the links of the user from mv-access and the status from the META
     * item, and a user with no link gets no claim at all, which is exactly
     * what a platform session is.
     */
    const preTokenGeneration = new ServiceLambda(this, 'PreTokenGeneration', {
      latencyAlarm: true,
      entry: join(
        here,
        '..',
        '..',
        'memorysmithapp-backend',
        'services',
        'access',
        'src',
        'adapters',
        'inbound',
        'pre-token-generation.ts',
      ),
      description: 'Injects subscription_id and subscription_status into every token.',
      timeout: Duration.seconds(5),
      environment: { ACCESS_TABLE: props.accessTable.tableName },
    }).function;

    // It reads the links and the subscription metadata, and nothing else.
    props.accessTable.grantReadData(preTokenGeneration);

    /**
     * Where the messages of the pool are written, in the language of the account
     * (RN-ACC-042, RN-ACC-018). It reads only the event: the language is an
     * attribute of the account, and the site is where a message sends the person.
     */
    const customMessage = new ServiceLambda(this, 'CustomMessage', {
      entry: join(
        here,
        '..',
        '..',
        'memorysmithapp-backend',
        'services',
        'access',
        'src',
        'adapters',
        'inbound',
        'custom-message.ts',
      ),
      description: 'Writes the messages of the user pool, in the language of the account.',
      timeout: Duration.seconds(5),
      environment: { SITE_ORIGIN: `https://${props.siteDomainName}` },
    }).function;

    const relay = this.relay(props);

    this.userPool = new cognito.UserPool(this, 'UserPool', {
      userPoolName: physicalName(props.environment, 'memorysmith-users'),
      featurePlan: cognito.FeaturePlan.ESSENTIALS,
      selfSignUpEnabled: false,
      signInAliases: { email: true },
      autoVerify: { email: true },
      passwordPolicy: {
        minLength: 12,
        requireDigits: true,
        requireLowercase: true,
        requireUppercase: true,
        requireSymbols: false,
        // Declared, not inherited: the invitation states it, and a message that
        // states a number the pool does not hold is a promise nobody keeps.
        tempPasswordValidity: Duration.days(7),
      },
      mfa: cognito.Mfa.OPTIONAL,
      /**
       * Through SES, from the domain of the environment (RN-ACC-042). The
       * identity is verified before this stack is deployed (network.stack).
       */
      // With its own relay, no message leaves through the pool's sender: the
      // custom email sender below sends them all (#396).
      ...(relay ? { customSenderKmsKey: relay.key } : {}),
      email:
        props.hostedZone && !relay
          ? cognito.UserPoolEmail.withSES({
              fromEmail: props.senderAddress,
              fromName: 'MemorySmith',
              sesVerifiedDomain: props.siteDomainName,
            })
          : // No domain to verify (#342): Cognito's own sender, and its daily limit.
            cognito.UserPoolEmail.withCognito(),
      userInvitation: invitation(props.environment, props.siteDomainName),
      userVerification: verification(props.environment, props.siteDomainName),
    });
    // Access-token claim customization requires the V2_0 trigger event.
    this.userPool.addTrigger(
      cognito.UserPoolOperation.PRE_TOKEN_GENERATION_CONFIG,
      preTokenGeneration,
      cognito.LambdaVersion.V2_0,
    );
    this.userPool.addTrigger(cognito.UserPoolOperation.CUSTOM_MESSAGE, customMessage);
    if (relay) {
      this.userPool.addTrigger(cognito.UserPoolOperation.CUSTOM_EMAIL_SENDER, relay.sender);
    }
    this.mailFunction = relay?.sender ?? null;
    this.notices = this.noticesOf(props, relay?.sender ?? null);

    const federation = props.environment.socialProviders
      ? this.socialize(props, preTokenGeneration)
      : this.federate(props, preTokenGeneration);
    /**
     * Who the clients admit (#705). The open edition admits its social
     * providers, and the password only on the project's own staging, for the
     * accounts the functional suite creates for itself; an organization's
     * installation admits its provider alone (#707); with no provider at all,
     * the password alone.
     */
    const admitted = federation?.admitted ?? [];
    const passwordAdmitted =
      admitted.length === 0 || admitted.includes(cognito.UserPoolClientIdentityProvider.COGNITO);
    const providerNames = federation?.names ?? [];
    this.directProvider =
      !passwordAdmitted && providerNames.length === 1 ? (providerNames[0] ?? null) : null;

    this.issuer = `https://cognito-idp.${this.region}.amazonaws.com/${this.userPool.userPoolId}`;

    /**
     * Managed login, not the classic hosted UI. The classic page accepts a
     * fixed list of CSS properties that has no border radius for the card and
     * no font family at all, so dressing it stops at colour. Managed login is
     * the branding surface that carries a logo, a radius and the palette, and
     * it is the only way this page can look like the product.
     */
    /**
     * Our own domain, not the provider's. The sign-in page is the one screen
     * of the product served by someone else, and an address from another
     * company on it is the seam showing at the worst possible moment: the one
     * where the person is typing a password.
     *
     * A user pool holds ONE domain, so this replaced the prefix domain rather
     * than joining it. The issuer of the tokens does not move with it: it is
     * `cognito-idp.{region}.amazonaws.com/{poolId}` and stays put, so nothing
     * that validates a token is affected by the change.
     */
    this.userPoolDomain = this.userPool.addDomain('HostedDomain', {
      ...(props.authCertificate
        ? {
            customDomain: { domainName: props.authDomainName, certificate: props.authCertificate },
          }
        : {
            cognitoDomain: {
              domainPrefix: physicalName(props.environment, 'memorysmith'),
            },
          }),
      managedLoginVersion: cognito.ManagedLoginVersion.NEWER_MANAGED_LOGIN,
    });
    this.hostedUiOrigin = hostedUiOriginOf(props.environment, props.authDomainName);

    if (props.hostedZone) {
      new ARecord(this, 'AuthRecord', {
        zone: props.hostedZone,
        recordName: props.authDomainName,
        target: RecordTarget.fromAlias(new UserPoolDomainTarget(this.userPoolDomain)),
      });
    }

    /**
     * The interface and the connector sign in through managed login only, the
     * authorization code flow, which needs no auth flow of the client. The
     * password flow by SRP stays only while the password is a way in: where it
     * is not, a local password would sign in past the provider and its second
     * factor, and an account disabled there.
     */
    const passwordFlow = passwordAdmitted;

    this.proxyClient = this.userPool.addClient('CimdProxyClient', {
      userPoolClientName: 'cimd-proxy',
      generateSecret: false,
      authFlows: { userSrp: passwordFlow },
      ...(admitted.length > 0 ? { supportedIdentityProviders: admitted } : {}),
      oAuth: {
        flows: { authorizationCodeGrant: true },
        scopes: [cognito.OAuthScope.OPENID, cognito.OAuthScope.EMAIL, cognito.OAuthScope.PROFILE],
        callbackUrls: [`${props.mcpOrigin}/callback`],
      },
      preventUserExistenceErrors: true,
      accessTokenValidity: Duration.hours(1),
      // How long a person stays signed in, the installation's `SESSION_DAYS` (#707).
      refreshTokenValidity: Duration.days(props.environment.sessionDays),
    });

    /**
     * The SPA has its own app client, separate from the CIMD proxy: they have
     * different redirect URIs, different lifetimes and different reasons to be
     * rotated. Sharing one would tie the browser session to the connector.
     */
    this.webClient = this.userPool.addClient('WebClient', {
      userPoolClientName: 'memorysmith-web',
      generateSecret: false,
      authFlows: {
        userSrp: passwordFlow,
        // Lets an account administrator obtain a token without the hosted UI,
        // which is how the deployment is verified end to end. It is reachable
        // only through the admin API, and that needs IAM permission on the
        // pool, so it grants nothing to whoever holds only a password.
        adminUserPassword: true,
      },
      ...(admitted.length > 0 ? { supportedIdentityProviders: admitted } : {}),
      oAuth: {
        flows: { authorizationCodeGrant: true },
        scopes: [cognito.OAuthScope.OPENID, cognito.OAuthScope.EMAIL, cognito.OAuthScope.PROFILE],
        callbackUrls: [
          `https://${props.siteDomainName}/auth/callback`,
          ...developmentOrigins(props.environment).map((origin) => `${origin}/auth/callback`),
        ],
        logoutUrls: [
          `https://${props.siteDomainName}/`,
          ...developmentOrigins(props.environment).map((origin) => `${origin}/`),
        ],
      },
      preventUserExistenceErrors: true,
      accessTokenValidity: Duration.hours(1),
      // How long a person stays signed in, the installation's `SESSION_DAYS` (#707).
      refreshTokenValidity: Duration.days(props.environment.sessionDays),
    });

    // A client that admits a provider is created after it, or Cognito refuses it.
    for (const provider of federation?.providers ?? []) {
      this.proxyClient.node.addDependency(provider);
      this.webClient.node.addDependency(provider);
    }

    /**
     * The platform group. A PLATFORM_ADMIN operates the platform and is NOT a
     * role inside any subscription (INV-12): the group is what the authorizer
     * reads, and a session that carries it still has no subscription claim, so
     * it reaches no content.
     */
    new cognito.CfnUserPoolGroup(this, 'PlatformAdminGroup', {
      userPoolId: this.userPool.userPoolId,
      groupName: 'platform-admin',
      description: 'Operates the platform: approves, rejects and suspends subscriptions.',
    });

    /**
     * NO USER IS SEEDED HERE, and that is deliberate.
     *
     * A seeded account would put a real person's e-mail address in the
     * repository, where it stays forever and is read by everyone who clones
     * it. It would also make the deploy decide who operates the platform,
     * which is an operational act and not an infrastructure one. The pool
     * therefore comes up empty, and the onboard command of memorysmithapp-infra
     * creates the account, its subscription and its first notebook against the
     * API.
     */

    /**
     * The sign-in page, dressed as the product.
     *
     * The settings document was NOT written by hand: it is the one Cognito
     * generates for a new branding, with the palette, the radius and the logo
     * patched into it. The schema is large and validated on deploy, so
     * starting from what the service itself produces is the difference
     * between a change and a guessing game.
     *
     * The symbol comes from the frontend, which owns the brand assets, so
     * there is one copy of it and not two that drift.
     */
    const brandAsset = (file: string): Buffer =>
      readFileSync(join(here, '..', '..', 'memorysmithapp-frontend', 'public', file));

    /**
     * Vertical breathing room until the artwork fits a ratio the provider
     * accepts. A logo must be between 1:1 and 4:1, and the horizontal
     * signature is almost 6:1, so it is padded rather than cropped or
     * stretched: the extra space is transparent and reads as the clear space
     * the brand book already asks for around the signature (page 05).
     */
    const paddedToRatio = (file: string, maxRatio: number): string => {
      const svg = readFileSync(join(here, '..', 'branding', file), 'utf8');
      const box = /viewBox="([-\d.]+) ([-\d.]+) ([\d.]+) ([\d.]+)"/.exec(svg);
      if (!box) throw new Error(`${file} has no viewBox to pad`);

      const [x, y, width, height] = box.slice(1).map(Number) as [number, number, number, number];
      const wanted = Math.max(height, width / maxRatio);
      if (wanted <= height) return Buffer.from(svg).toString('base64');

      const padded = `viewBox="${x} ${y - (wanted - height) / 2} ${width} ${wanted}"`;
      return Buffer.from(
        svg.replace(box[0], padded).replace(/height="[\d.]+"/, `height="${wanted}"`),
      ).toString('base64');
    };

    /**
     * The icon, from the brand book (page 08), committed as a binary.
     * Everything else here is derived at build time from an SVG, and this is
     * the one thing that cannot be: ICO is raster, and nothing in the
     * toolchain rasterises a vector. The sizes inside it are the ones the
     * brand book names, plus 256 for dense screens.
     *
     * It had to come from an ISOLATED render of the symbol. A plain export
     * flattens whatever sits behind the node in the file, so the first version
     * of this icon carried the white of the page it was standing on, and a
     * favicon with a white plate behind it is worse than no favicon at all.
     */
    const icon = (file: string): string =>
      readFileSync(join(here, '..', 'branding', file)).toString('base64');

    /**
     * The same symbol, on a square canvas. A favicon must be 1:1 and the
     * symbol is 320x231, so the art is centred in a square viewBox instead of
     * being stretched. Derived here rather than committed as a second file:
     * one symbol, one source, and no copy to drift.
     */
    const squareSymbol = (file: string): string => {
      const svg = brandAsset(file).toString('utf8');
      const box = /viewBox="([-\d.]+) ([-\d.]+) ([\d.]+) ([\d.]+)"/.exec(svg);
      if (!box) throw new Error(`${file} has no viewBox to square`);

      const [x, y, width, height] = box.slice(1).map(Number) as [number, number, number, number];
      const side = Math.max(width, height);
      const squared = `viewBox="${x - (side - width) / 2} ${y - (side - height) / 2} ${side} ${side}"`;

      return Buffer.from(
        svg
          .replace(box[0], squared)
          .replace(/width="[\d.]+"/, `width="${side}"`)
          .replace(/height="[\d.]+"/, `height="${side}"`),
      ).toString('base64');
    };

    const brandingSettings = JSON.parse(
      readFileSync(join(here, '..', 'branding', 'managed-login.json'), 'utf8'),
    ) as unknown;

    const brandingAssets = [
      /**
       * The full signature, symbol and logotype, exported from the brand
       * book (page 04) with the type already converted to curves. That last
       * part is why it can live here at all: Space Grotesk is loaded from a
       * font service at runtime and would never reach a page served by the
       * identity provider, so a logotype as live text would fall back to
       * some other typeface on the one screen where the brand is most
       * exposed. The tile background of the export was stripped: what lands
       * on the card has to be the signature, not a grey rectangle.
       */
      {
        category: 'FORM_LOGO',
        colorMode: 'LIGHT',
        extension: 'SVG',
        bytes: paddedToRatio('lockup-light.svg', 4),
      },
      {
        category: 'FORM_LOGO',
        colorMode: 'DARK',
        extension: 'SVG',
        bytes: paddedToRatio('lockup-dark.svg', 4),
      },
      /**
       * ONE favicon, transparent, for both colour modes. The symbol carries
       * its own colour and needs no plate behind it, so there is nothing for
       * a light and a dark version to differ about, and a single mark is
       * what a tab should show.
       *
       * It is still declared twice, once per colour mode, and that is the
       * provider's shape rather than ours: the page asks for the light or
       * the dark variant BY NAME, and a DYNAMIC asset is accepted on deploy
       * and then never requested. Both entries point at the same bytes.
       *
       * The .ico goes alongside the .svg because the page announces both and
       * a browser is free to prefer either; supplying only one leaves the
       * other pointing at the provider's default icon.
       */
      ...(['LIGHT', 'DARK'] as const).flatMap((colorMode) => [
        {
          category: 'FAVICON_SVG',
          colorMode,
          extension: 'SVG',
          bytes: squareSymbol('symbol.svg'),
        },
        {
          category: 'FAVICON_ICO',
          colorMode,
          extension: 'ICO',
          bytes: icon('favicon.ico'),
        },
      ]),
    ];

    /**
     * Managed login dresses ONE APP CLIENT AT A TIME, and a client without a
     * branding of its own gets no page at all: the provider answers "Login
     * pages unavailable" where the sign-in form should be. Both clients open
     * the same screen, the SPA and the connector proxy, so both wear the same
     * dressing. Whoever adds a third client adds it here too.
     */
    for (const [id, client] of [
      ['ManagedLoginBranding', this.webClient],
      ['CimdProxyManagedLoginBranding', this.proxyClient],
    ] as const) {
      new cognito.CfnManagedLoginBranding(this, id, {
        userPoolId: this.userPool.userPoolId,
        clientId: client.userPoolClientId,
        useCognitoProvidedValues: false,
        settings: brandingSettings,
        assets: brandingAssets,
      });
    }

    // The addresses of the zone that receive mail (#731). It needs the zone,
    // whose MX it writes, and the pool, whose administrators it tells.
    if (props.environment.inbox && props.hostedZone) {
      new Inbox(this, 'Inbox', {
        environment: props.environment,
        zone: props.hostedZone,
        addresses: props.environment.inbox,
        userPool: this.userPool,
        senderAddress: props.senderAddress,
        siteOrigin: `https://${props.siteDomainName}`,
      });
    }

    new CfnOutput(this, 'UserPoolId', { value: this.userPool.userPoolId });
    new CfnOutput(this, 'WebClientId', { value: this.webClient.userPoolClientId });
    // Read after a delivery of production, which fails if a client admits the password (#705).
    new CfnOutput(this, 'ConnectorClientId', { value: this.proxyClient.userPoolClientId });
    new CfnOutput(this, 'CognitoDomain', { value: this.hostedUiOrigin });
  }

  /**
   * The function that speaks to the organization's relay, and the key the pool
   * encrypts each code with for it (#396). Nothing here exists unless the
   * installation sends through a relay of its own.
   */
  private relay(props: IdentityStackProps): { sender: IFunction; key: kms.Key } | null {
    const declared = props.environment.relay;
    if (!declared) return null;

    const key = new kms.Key(this, 'MailCodeKey', {
      description: 'Encrypts the codes the user pool hands its custom email sender.',
      enableKeyRotation: true,
      // It guards codes that live minutes, and nothing is ever kept under it.
      removalPolicy: RemovalPolicy.DESTROY,
      pendingWindow: Duration.days(7),
    });
    // The pool encrypts under it; naming the pool here would be a cycle, so
    // the account and the service say who.
    key.addToResourcePolicy(
      new iam.PolicyStatement({
        principals: [new iam.ServicePrincipal('cognito-idp.amazonaws.com')],
        actions: ['kms:Encrypt'],
        resources: ['*'],
        conditions: {
          StringEquals: { 'aws:SourceAccount': this.account },
          ArnLike: {
            'aws:SourceArn': `arn:${this.partition}:cognito-idp:${this.region}:${this.account}:userpool/*`,
          },
        },
      }),
    );

    const secret = Secret.fromSecretNameV2(
      this,
      'RelayPassword',
      relaySecretName(props.environment),
    );
    const service = new ServiceLambda(this, 'MailSender', {
      entry: join(
        here,
        '..',
        '..',
        'memorysmithapp-backend',
        'services',
        'access',
        'src',
        'adapters',
        'inbound',
        'mail-sender.ts',
      ),
      description: "Sends every message of the installation through the organization's relay.",
      timeout: Duration.seconds(15),
      memorySize: 512,
      environment: {
        SMTP_HOST: declared.host,
        SMTP_PORT: String(declared.port),
        ...(declared.user
          ? { SMTP_USER: declared.user, SMTP_SECRET_ID: relaySecretName(props.environment) }
          : {}),
        SENDER_ADDRESS: declared.sender,
        SITE_ORIGIN: `https://${props.siteDomainName}`,
        KEY_ARN: key.keyArn,
      },
    });
    const sender = service.function;
    key.grantDecrypt(sender);
    if (declared.user) secret.grantRead(sender);

    // Inside the organization's VPC, which reaches its relay: the subnets and
    // the groups are theirs, so they are named, never looked up or created.
    if (declared.subnetIds.length > 0) {
      (sender.node.defaultChild as CfnFunction).vpcConfig = {
        subnetIds: [...declared.subnetIds],
        securityGroupIds: [...declared.securityGroupIds],
      };
      sender.role?.addManagedPolicy(
        iam.ManagedPolicy.fromAwsManagedPolicyName('service-role/AWSLambdaVPCAccessExecutionRole'),
      );
    }
    return { sender, key };
  }

  /**
   * The organization's identity provider, over OIDC, and the trigger that
   * links each of its identities to the account of the same e-mail on its
   * first sign-in (#395, ADR-026). Nothing here exists unless the
   * installation declares a provider, so the project's own pool is untouched.
   */
  private federate(
    props: IdentityStackProps,
    preTokenGeneration: NodejsFunction,
  ): Federation | null {
    const declared = props.environment.identityProvider;
    if (!declared) return null;
    const requireVerified = declared.emailClaim === 'email' && !declared.trustEmail;
    const tenant = entraTenantOf(declared.issuer);

    const provider = new cognito.UserPoolIdentityProviderOidc(this, 'OrganizationProvider', {
      userPool: this.userPool,
      name: declared.name,
      issuerUrl: declared.issuer,
      clientId: declared.clientId,
      // A reference the deployment resolves, never the value: `deliver` wrote
      // it into Secrets Manager, and pinning its version makes a new secret a
      // change of the template.
      clientSecret: SecretValue.secretsManager(identityProviderSecretName(props.environment), {
        ...(declared.secretVersion ? { versionId: declared.secretVersion } : {}),
      }).unsafeUnwrap(),
      scopes: ['openid', 'email', 'profile'],
      attributeRequestMethod: cognito.OidcAttributeRequestMethod.GET,
      attributeMapping: {
        email: cognito.ProviderAttribute.other(declared.emailClaim),
        // The provider's name lands in given_name, which nothing else writes:
        // the mapping runs on every sign-in and must never overwrite the name
        // the person typed (RN-ACC-021). The trigger copies it once.
        givenName: cognito.ProviderAttribute.other('name'),
        ...(requireVerified
          ? { emailVerified: cognito.ProviderAttribute.other('email_verified') }
          : {}),
      },
    });

    this.linkOnFirstSignIn(props, {
      EMAIL_CLAIM: declared.emailClaim,
      REQUIRE_VERIFIED: String(requireVerified),
      QUOTA: declared.quota ?? '1GB',
    });

    // The face of a federated person, taken again on every sign-in by the
    // trigger that issues the token (RN-ACC-046, #561): Entra ID is asked for
    // the photo with the app's own credential, the secret the provider
    // already signs in with, and any other provider gives the initials.
    preTokenGeneration.addEnvironment('FACES', 'on');
    props.accessTable.grantReadWriteData(preTokenGeneration);
    if (tenant) {
      preTokenGeneration.addEnvironment('PICTURES_TENANT', tenant);
      preTokenGeneration.addEnvironment('PICTURES_CLIENT_ID', declared.clientId);
      preTokenGeneration.addEnvironment(
        'PICTURES_SECRET_ID',
        identityProviderSecretName(props.environment),
      );
      // Whether every renewal of a session asks the directory whether the
      // person is still there (RN-ACC-047): only where `IDP_DIRECTORY` says
      // so, since the organization grants the permission it takes (#707).
      if (declared.directory === 'entra') {
        preTokenGeneration.addEnvironment('DIRECTORY', 'entra');
        // A person the directory dropped has every session of the account
        // ended before the refusal, so the interface and a connector read a
        // revoked token instead of a failure they try again (#739); a policy
        // of its own, since the pool names the function.
        const policy = new iam.Policy(this, 'PreTokenGenerationSignOut', {
          statements: [
            new iam.PolicyStatement({
              actions: ['cognito-idp:AdminUserGlobalSignOut'],
              resources: [this.userPool.userPoolArn],
            }),
          ],
        });
        if (preTokenGeneration.role) policy.attachToRole(preTokenGeneration.role);
      }
      Secret.fromSecretNameV2(
        this,
        'OrganizationProviderSecret',
        identityProviderSecretName(props.environment),
      ).grantRead(preTokenGeneration);
    }

    return {
      providers: [provider],
      names: [declared.name],
      admitted: [cognito.UserPoolClientIdentityProvider.custom(declared.name)],
    };
  }

  /**
   * The social providers of the open edition (#705), Google and Microsoft,
   * each with the client the installation registered there, and the trigger
   * that links each identity to the account of its e-mail under that
   * provider's rule (`federation.ts`). A person with no account gets one with
   * no subscription, from which they ask for one.
   */
  private socialize(props: IdentityStackProps, preTokenGeneration: NodejsFunction): Federation {
    const declared = props.environment.socialProviders ?? {};
    // A reference the deployment resolves, never the value: `deliver` wrote
    // it into Secrets Manager, and pinning its version makes a new secret a
    // change of the template.
    const secretOf = (provider: 'google' | 'microsoft', version: string | null): SecretValue =>
      SecretValue.secretsManager(socialProviderSecretName(props.environment, provider), {
        ...(version ? { versionId: version } : {}),
      });
    const providers: cognito.IUserPoolIdentityProvider[] = [];
    const names: string[] = [];
    const admitted: cognito.UserPoolClientIdentityProvider[] = [];

    if (declared.google) {
      providers.push(
        new cognito.UserPoolIdentityProviderGoogle(this, 'GoogleProvider', {
          userPool: this.userPool,
          clientId: declared.google.clientId,
          clientSecretValue: secretOf('google', declared.google.secretVersion),
          scopes: ['openid', 'email', 'profile'],
          attributeMapping: {
            email: cognito.ProviderAttribute.GOOGLE_EMAIL,
            // Google's word that the address is the person's, which the
            // trigger requires before linking.
            emailVerified: cognito.ProviderAttribute.GOOGLE_EMAIL_VERIFIED,
            // The provider's name lands in given_name, as for an organization's.
            givenName: cognito.ProviderAttribute.GOOGLE_NAME,
            // The address of the photo, which the trigger that issues the
            // token fetches as the person's face (RN-ACC-046).
            profilePicture: cognito.ProviderAttribute.GOOGLE_PICTURE,
          },
        }),
      );
      names.push('Google');
      admitted.push(cognito.UserPoolClientIdentityProvider.GOOGLE);
    }

    if (declared.microsoft) {
      providers.push(
        new cognito.UserPoolIdentityProviderOidc(this, 'MicrosoftProvider', {
          userPool: this.userPool,
          name: 'Microsoft',
          // The `consumers` tenant alone: personal accounts, never a work or
          // school account, whose tenant is another issuer.
          issuerUrl: MICROSOFT_CONSUMERS_ISSUER,
          clientId: declared.microsoft.clientId,
          clientSecret: secretOf('microsoft', declared.microsoft.secretVersion).unsafeUnwrap(),
          scopes: ['openid', 'email', 'profile'],
          attributeRequestMethod: cognito.OidcAttributeRequestMethod.GET,
          attributeMapping: {
            email: cognito.ProviderAttribute.other('email'),
            givenName: cognito.ProviderAttribute.other('name'),
            // Written on every sign-in through Microsoft, so that the photo a
            // sign-in through Google left in the attribute is not drawn for
            // this one: the address is Graph's, which the trigger never
            // fetches, and the face is the initials (RN-ACC-046).
            profilePicture: cognito.ProviderAttribute.other('picture'),
          },
        }),
      );
      names.push('Microsoft');
      admitted.push(cognito.UserPoolClientIdentityProvider.custom('Microsoft'));
    }

    if (suitePasswordsAdmitted(props.environment)) {
      admitted.push(cognito.UserPoolClientIdentityProvider.COGNITO);
    }

    this.linkOnFirstSignIn(props, {
      EMAIL_CLAIM: 'email',
      REQUIRE_VERIFIED: 'true',
      SOCIAL: 'on',
    });
    // The face of a person of a provider: Google's photo, the initials for
    // Microsoft, whose personal accounts carry no picture (RN-ACC-046).
    preTokenGeneration.addEnvironment('FACES', 'on');
    // A person of a provider with no subscription takes a seat of the free
    // one, and leaves it when their own starts (#705, RN-SUB-029).
    preTokenGeneration.addEnvironment('FREE', 'on');
    props.accessTable.grantReadWriteData(preTokenGeneration);
    if (this.notices) {
      for (const [name, value] of Object.entries(this.notices.environment)) {
        preTokenGeneration.addEnvironment(name, value);
      }
      this.notices.grant(preTokenGeneration);
      // The notices go to the accounts of the group of the platform
      // administrators, each in its language; a policy of its own, since the
      // pool names the function.
      const policy = new iam.Policy(this, 'PreTokenGenerationPool', {
        statements: [
          new iam.PolicyStatement({
            actions: ['cognito-idp:ListUsersInGroup'],
            resources: [this.userPool.userPoolArn],
          }),
        ],
      });
      if (preTokenGeneration.role) policy.attachToRole(preTokenGeneration.role);
    }

    return { providers, names, admitted };
  }

  /**
   * What a function needs to send the open edition's own messages (#705):
   * through SES from the sender of the pool, or handed to the relay's
   * function, which alone reaches the organization's relay (ADR-027).
   */
  private noticesOf(props: IdentityStackProps, relay: IFunction | null): NoticeWiring | null {
    if (!props.environment.socialProviders) return null;
    const common = { SITE_ORIGIN: `https://${props.siteDomainName}` };
    if (relay) {
      return {
        environment: { ...common, NOTICE_RELAY_FUNCTION: relay.functionName },
        grant: (fn) => relay.grantInvoke(fn),
      };
    }
    // Cognito's own sender, on the default endpoints, sends nothing else.
    if (!props.hostedZone) return null;
    const identity = `arn:${this.partition}:ses:${this.region}:${this.account}:identity/${props.siteDomainName}`;
    return {
      environment: { ...common, SENDER_ADDRESS: props.senderAddress },
      grant: (fn) =>
        fn.addToRolePolicy(
          new iam.PolicyStatement({ actions: ['ses:SendEmail'], resources: [identity] }),
        ),
    };
  }

  /**
   * The pre sign-up trigger, which links each identity of a provider to the
   * account of its e-mail on its first sign-in (ADR-026), and its grants.
   */
  private linkOnFirstSignIn(props: IdentityStackProps, environment: Record<string, string>): void {
    const preSignUp = new ServiceLambda(this, 'PreSignUp', {
      latencyAlarm: true,
      entry: join(
        here,
        '..',
        '..',
        'memorysmithapp-backend',
        'services',
        'access',
        'src',
        'adapters',
        'inbound',
        'pre-sign-up.ts',
      ),
      description: 'Links an identity of a provider to the account of its e-mail.',
      // The pool waits five seconds for a trigger, whatever it is given.
      timeout: Duration.seconds(5),
      memorySize: 512,
      environment: { ACCESS_TABLE: props.accessTable.tableName, ...environment },
    }).function;
    this.userPool.addTrigger(cognito.UserPoolOperation.PRE_SIGN_UP, preSignUp);
    // The enterprise edition writes the member's storage, its link and the
    // member of the enterprise subscription on a first sign-in (#707); the
    // open edition writes nothing there.
    if (environment['SOCIAL'] !== 'on') props.accessTable.grantReadWriteData(preSignUp);

    // A policy of its own, not of the function's role: the pool names the
    // function as its trigger, so a statement on the role naming the pool
    // would be a cycle.
    const policy = new iam.Policy(this, 'PreSignUpPool', {
      statements: [
        new iam.PolicyStatement({
          actions: [
            'cognito-idp:AdminGetUser',
            'cognito-idp:AdminCreateUser',
            'cognito-idp:AdminLinkProviderForUser',
            'cognito-idp:AdminUpdateUserAttributes',
            // The platform administrator is never linked, and the open
            // edition takes the password of an account it links (#705).
            'cognito-idp:AdminListGroupsForUser',
            'cognito-idp:AdminSetUserPassword',
          ],
          resources: [this.userPool.userPoolArn],
        }),
      ],
    });
    if (preSignUp.role) policy.attachToRole(preSignUp.role);
  }
}

/** The variables and the grant a function needs to send the open edition's messages (#705). */
export interface NoticeWiring {
  readonly environment: Readonly<Record<string, string>>;
  grant(fn: IFunction): void;
}

/** The providers a pool federates, and what its clients admit. */
interface Federation {
  readonly providers: readonly cognito.IUserPoolIdentityProvider[];
  /** The names the pool keys them by, as `identity_provider` sends them. */
  readonly names: readonly string[];
  readonly admitted: cognito.UserPoolClientIdentityProvider[];
}
