/**
 * An installation of somebody else (#342): one environment, read from
 * variables and never from cdk.json, which keeps only the project's own.
 *
 * On the command path the variables live in `.env.<environment>` beside
 * cdk.json; on a fork they are variables of the GitHub or GitLab environment.
 * `.env.example` documents every name. Nothing here falls back to a value of
 * `memorysmith.app`, so an installation can never deliver over it by leaving a
 * name out.
 *
 * It lives apart from `config/` because the commands read it too, and a command
 * imports no part of the app: what an environment is and how it is named is the
 * one thing both sides need, and here it imports neither.
 */

import { existsSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
export type EnvironmentName = 'production' | 'staging';

/** A zone below this one, delegated by an NS record this environment declares. */
export interface Delegation {
  /** Relative to the zone of this environment, e.g. `stg`. */
  readonly recordName: string;
  /** The four name servers Route 53 drew when that zone was created. */
  readonly nameServers: readonly string[];
}

/** Where an installation with no hosted zone answers: the names AWS gave it. */
export interface DefaultHosts {
  readonly site: string;
  readonly api: string;
  readonly mcp: string;
  readonly uploads: string;
  readonly files: string;
}

export type RepositoryHost = 'github' | 'gitlab' | 'none';

/**
 * How a person signs in where the organization declares its provider: only
 * through it (#395, #707). The password beside it is gone; an installation
 * with no provider signs in with the password alone (`SIGN_IN=password`).
 */
export type SignIn = 'idp';
/** The directory an installation asks whether a person is still there (RN-ACC-047, #707). */
export type IdentityDirectory = 'entra';

/** How long a session lasts, in days, when the installation declares none (#707). */
export const DEFAULT_SESSION_DAYS = 30;

/**
 * The social providers of the open edition (#705), a closed list: an open
 * installation declares one or both, and no other is accepted. The backend
 * keeps the rule each one follows to trust an address (`federation.ts`).
 */
export const SOCIAL_PROVIDER_NAMES = ['google', 'microsoft'] as const;
export type SocialProviderName = (typeof SOCIAL_PROVIDER_NAMES)[number];

/** A client an installation registered at a social provider; its secret is never here. */
export interface SocialProviderConfig {
  readonly clientId: string;
  /** The version of the secret `deliver` wrote, so that a new secret changes the template. */
  readonly secretVersion: string | null;
}

export type SocialProviders = Readonly<Partial<Record<SocialProviderName, SocialProviderConfig>>>;

/**
 * The issuer of Microsoft's `consumers` tenant, the only one the open edition
 * trusts: every token it signs is a personal Microsoft account's, so pinning
 * it is what keeps work and school accounts, and their administrators, out.
 */
export const MICROSOFT_CONSUMERS_ISSUER =
  'https://login.microsoftonline.com/9188040d-6c67-4c5b-b112-36a304b66dad/v2.0';

/** What a client id of each provider looks like, so a pasted secret is refused for one. */
const CLIENT_ID_SHAPE: Record<SocialProviderName, { pattern: RegExp; example: string }> = {
  google: {
    pattern: /^[\w-]+\.apps\.googleusercontent\.com$/,
    example: '1234-abc.apps.googleusercontent.com',
  },
  microsoft: {
    pattern: /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/,
    example: 'the Application (client) ID of the registration, a GUID',
  },
};

/**
 * The social providers declared, validated: a list drawn from the closed one,
 * never empty, each with a client id of its shape. Each secret's version is
 * the context `<provider>SecretVersion`, which `deliver` passes.
 */
export function socialProvidersOf(
  node: ContextReader,
  names: readonly string[],
  clientIdOf: (provider: SocialProviderName) => string,
  where: string,
): SocialProviders {
  if (names.length === 0) {
    throw new Error(
      `${where} declares no social provider: the open edition signs in with ${SOCIAL_PROVIDER_NAMES.join(' and/or ')}.`,
    );
  }
  const config: Partial<Record<SocialProviderName, SocialProviderConfig>> = {};
  for (const name of names) {
    if (!(SOCIAL_PROVIDER_NAMES as readonly string[]).includes(name)) {
      throw new Error(
        `${where} declares the social provider "${name}": only ${SOCIAL_PROVIDER_NAMES.join(' and ')} are accepted.`,
      );
    }
    const provider = name as SocialProviderName;
    const clientId = clientIdOf(provider).trim();
    if (!CLIENT_ID_SHAPE[provider].pattern.test(clientId)) {
      throw new Error(
        `${where} gives ${provider} the client id "${clientId}", which is not one: ${CLIENT_ID_SHAPE[provider].example}.`,
      );
    }
    const version = String(node.tryGetContext(`${provider}SecretVersion`) ?? '').trim();
    config[provider] = { clientId, secretVersion: version || null };
  }
  return config;
}

/** The secret that holds the client secret of a social provider. */
export function socialProviderSecretName(environment: Named, provider: SocialProviderName): string {
  return physicalName(environment, `memorysmith-${provider}-client-secret`);
}

/**
 * Whether the project's own staging, and nothing else, also takes the e-mail
 * and password of the accounts the functional suite creates for itself (#705).
 * No variable expresses it: production and every installation of somebody
 * else have no way to ask for it.
 */
export function suitePasswordsAdmitted(
  environment: Pick<EnvironmentConfig, 'name' | 'installation'>,
): boolean {
  return environment.name === 'staging' && environment.installation === null;
}

/**
 * The organization's own SMTP relay, which every message of the installation
 * leaves through when `MAIL=smtp` (#396). Its password is never here:
 * `deliver` writes it into Secrets Manager and the function reads it.
 */
export interface RelayConfig {
  readonly host: string;
  readonly port: number;
  /** Null for a relay that takes mail from inside its network without a login. */
  readonly user: string | null;
  /** The address the relay accepts as the sender. */
  readonly sender: string;
  /** Subnets of a VPC that reaches the relay, and KMS; empty over the Internet. */
  readonly subnetIds: readonly string[];
  readonly securityGroupIds: readonly string[];
}

/**
 * The identity provider of the organization, federated into the pool over
 * OIDC (#395, ADR-026). Its client secret is never here: `deliver` writes it
 * into Secrets Manager and the template only references it.
 */
export interface IdentityProviderConfig {
  /** The name the sign-in page shows and Cognito keys the provider by. */
  readonly name: string;
  readonly issuer: string;
  readonly clientId: string;
  /** The claim the address of the person travels in: `email`, or `preferred_username`. */
  readonly emailClaim: string;
  /** Whether an address the provider does not assert as verified is taken anyway. */
  readonly trustEmail: boolean;
  readonly signIn: SignIn;
  /** The quota of the storage a first sign-in gives a member (#707). */
  readonly quota: string | null;
  /** The directory asked on every renewal of a session, or null for none (`IDP_DIRECTORY`). */
  readonly directory: IdentityDirectory | null;
  /** The version of the secret `deliver` wrote, so that a new secret changes the template. */
  readonly secretVersion: string | null;
}

export interface EnvironmentConfig {
  readonly name: EnvironmentName;
  /** Whose installation this is, or null for the project's own, `memorysmith.app`. */
  readonly installation: string | null;
  readonly account: string;
  readonly region: string;
  /** Null on the default endpoints of AWS, where `hosts` says where it answers. */
  readonly hostedZoneName: string | null;
  readonly hostedZoneId: string | null;
  readonly hosts: DefaultHosts | null;
  readonly delegations: readonly Delegation[];
  /** `owner/name`: the repository the pipeline delivers from. */
  readonly repository: string;
  /** Which forge that repository lives on, `none` for the command path. */
  readonly repositoryHost: RepositoryHost;
  /**
   * What the `sub` of a token GitHub signs for that repository starts with.
   * A repository with immutable subjects names its owner and itself with their
   * ids, `repo:owner@123/name@456`, so a repository deleted and created again
   * under the same name is another repository; `repo:owner/name` otherwise.
   */
  readonly repositorySubject: string;
  /**
   * Whether this delivery carries the alarms (#267, ADR-021). What costs money
   * is chosen by the delivery and is off unless it is turned on: the context
   * `alarms`, which `deliver --alarms` passes.
   */
  readonly alarms: boolean;
  /** Whether this delivery draws the dashboards (#270, ADR-021): the context `dashboards`. */
  readonly dashboards: boolean;
  /** Whether this delivery traces its functions through X-Ray (#271, ADR-021): the context `tracing`. */
  readonly tracing: boolean;
  /**
   * Whether the environment keeps a community catalog, where anybody reads
   * the models its people publish. On in the project's own environments; an
   * installation of somebody else keeps none unless its `COMMUNITY` is `on`,
   * and with none there is no public route, no catalog address, and the core
   * and the connector refuse every path of it.
   */
  readonly community: boolean;
  /**
   * Who the alarms notify, present in production, which always has an address
   * for its budget, and wherever `alarms` is on. It arrives as the context
   * `alarmEmail`, which `deliver` takes from the variable `ALARM_EMAIL` of the
   * GitHub environment, and it is never written into cdk.json, because the
   * repository is public.
   */
  readonly alarmEmail?: string;
  /** The budget of the account the environment runs in, wherever there is an address for it (#682). */
  readonly budget?: BudgetConfig;
  /**
   * The sender of the pool: in a domain of its own, an address of it in place
   * of `no-reply@`; with the relay, the address it accepts. Ignored on the
   * default endpoints without a relay, where Cognito sends (#559).
   */
  readonly senderAddress?: string;
  /** The OIDC provider of the account an installation trusts, which no stack of it owns. */
  readonly oidcProviderArn?: string;
  /** The issuer of the tokens of a GitLab pipeline, gitlab.com or a host of its own. */
  readonly oidcIssuer?: string;
  /** The organization's identity provider, when the installation declares one (#395). */
  readonly identityProvider?: IdentityProviderConfig;
  /**
   * How long a person stays signed in, in days: the refresh token validity of
   * both app clients, the interface's and the connector's (`SESSION_DAYS`, #707).
   */
  readonly sessionDays: number;
  /**
   * The social providers of the open edition (#705), present exactly when the
   * environment is of that edition: memorysmith.app, and an installation that
   * declares `EDITION=open`.
   */
  readonly socialProviders?: SocialProviders;
  /** The organization's relay, when the installation sends through it instead of SES (#396). */
  readonly relay?: RelayConfig;
  /**
   * AWS WAF in front of the site, the core's API and the connector, when this
   * delivery puts it there (#709, ADR-040): the context `waf`, which
   * `deliver --waf` or `WAF=true` passes. Absent, nothing of it is declared.
   */
  readonly waf?: WafConfig;
  /**
   * The addresses of the zone that receive mail, by their local part, e.g.
   * `support` for `support@memorysmith.app` (#731): absent, the installation
   * receives none, and nothing of it is declared.
   */
  readonly inbox?: readonly string[];
}

/**
 * How a distribution with a web ACL is paid for: on CloudFront's flat-rate
 * Free plan, which includes the WAF, or at the prices of AWS WAF.
 */
export type WafPlan = 'free' | 'none';

/** What the WAF of a delivery holds (#709). */
export interface WafConfig {
  /** Requests one address may make to one distribution in five minutes before it is refused. */
  readonly rateLimit: number;
  readonly plan: WafPlan;
}

/**
 * The requests per address and per five minutes a distribution admits when
 * the delivery names no limit (#709, ADR-040): about 17 a second sustained
 * over the whole window. An assistant in a long Work session makes one call
 * to the connector every second or two; a browser with nothing cached fetches
 * tens of files of the site and tens of calls of the API for one page, which
 * is what the functional suite does from one runner and an office does from
 * one gateway. A flood is hundreds a second.
 */
export const DEFAULT_WAF_RATE_LIMIT = 5000;

/** The bounds of that limit: below 100 a person reading a notebook would be refused. */
export const WAF_RATE_LIMIT_BOUNDS = { min: 100, max: 2_000_000_000 } as const;

/** A cost budget of an account: its limit in US$ a month, and who its alerts write to. */
export interface BudgetConfig {
  readonly limit: number;
  readonly address: string;
}

export type InstallationVariables = Readonly<Record<string, string | undefined>>;

export interface ContextReader {
  tryGetContext(key: string): unknown;
}

/**
 * A choice of the delivery (ADR-021): off unless the context turns it on, as
 * `true` from a test or the text `true` from `cdk synth -c`.
 */
export function choiceOf(node: ContextReader, key: string): boolean {
  const value = node.tryGetContext(key);
  if (value === undefined || value === false || value === 'false') return false;
  if (value === true || value === 'true') return true;
  throw new Error(`The context "${key}" is "${String(value)}": it is true or false.`);
}

const ADDRESS = /^[^@\s]+@[^@\s]+\.[^@\s]+$/;

/**
 * The WAF of a delivery (#709, ADR-040), from the contexts `waf`,
 * `wafRateLimit` and `wafPlan`, which `deliver` passes from `WAF`,
 * `WAF_RATE_LIMIT` and `WAF_PLAN`; undefined when `waf` is not on, whatever
 * the other two say. A web ACL of CloudFront and a pricing plan are created in
 * us-east-1 alone, so an installation in another region is refused.
 */
export function wafOf(node: ContextReader, region: string): WafConfig | undefined {
  if (!choiceOf(node, 'waf')) return undefined;
  if (region !== 'us-east-1') {
    throw new Error(
      `WAF is on, and the installation is in ${region}: the web ACLs of CloudFront and its pricing plans live in us-east-1, where the distributions they protect would have to be declared. Leave WAF out, or install in us-east-1.`,
    );
  }
  const given = String(node.tryGetContext('wafRateLimit') ?? '').trim();
  const rateLimit = given === '' ? DEFAULT_WAF_RATE_LIMIT : Number(given);
  if (
    !/^\d+$/.test(given || '0') ||
    rateLimit < WAF_RATE_LIMIT_BOUNDS.min ||
    rateLimit > WAF_RATE_LIMIT_BOUNDS.max
  ) {
    throw new Error(
      `WAF_RATE_LIMIT is "${given}": the requests one address may make in five minutes, a whole number from ${WAF_RATE_LIMIT_BOUNDS.min} to ${WAF_RATE_LIMIT_BOUNDS.max}, ${DEFAULT_WAF_RATE_LIMIT} when left out.`,
    );
  }
  const plan = String(node.tryGetContext('wafPlan') ?? '').trim() || 'none';
  if (plan !== 'free' && plan !== 'none') {
    throw new Error(
      `WAF_PLAN is "${plan}": free, to put each distribution with a web ACL on CloudFront's flat-rate Free plan, or none, to pay AWS WAF at its prices.`,
    );
  }
  return { rateLimit, plan };
}

/**
 * What the account of each environment is held at, in US$ a month, when the
 * installation does not say (#682). Each environment runs in an account of its
 * own, so its budget is the whole account's. One day of `memorysmith.app`'s
 * production alone cost US$ 0.05 in December 2026, about 2.50 a month with the
 * hosted zone, the tax and the requests to Cost Explorer; its staging cost 9.54
 * in November, most of it the tables the functional suite writes.
 */
export const BUDGET_LIMITS: Readonly<Record<EnvironmentName, number>> = {
  production: 3,
  staging: 10,
};

/**
 * The budget of the account an environment runs in (#682): one wherever there
 * is an address for its alerts, at the limit `given` in US$ a month or, with
 * none given, the one of `BUDGET_LIMITS`. A limit of 0 declares none, for an
 * installation whose staging shares the account of its production, which
 * already holds the budget of the whole account.
 */
export function budgetOf(
  name: EnvironmentName,
  address: string,
  given = '',
): BudgetConfig | undefined {
  if (address === '') return undefined;
  if (!ADDRESS.test(address)) {
    throw new Error(
      `"${address}" is not an address the budget of the ${name} account can write to.`,
    );
  }
  if (given === '') return { limit: BUDGET_LIMITS[name], address };
  if (!/^\d{1,6}(?:\.\d{1,2})?$/.test(given)) {
    throw new Error(
      `BUDGET is "${given}": the limit of the account's budget in US$ a month, such as 25, or 0 for none.`,
    );
  }
  const limit = Number(given);
  return limit === 0 ? undefined : { limit, address };
}

/** Where the hosts of the default endpoints are until the first delivery has read them. */
export const PENDING_HOSTS: DefaultHosts = {
  site: 'pending-site.example.com',
  api: 'pending-api.example.com',
  mcp: 'pending-mcp.example.com',
  uploads: 'pending-uploads.example.com',
  files: 'pending-files.example.com',
};

/** Loads `.env.<environment>` beside cdk.json; a variable already set wins over the file. */
export function loadInstallationFile(environment: string): void {
  const file = join(dirname(fileURLToPath(import.meta.url)), '..', `.env.${environment}`);
  if (existsSync(file)) process.loadEnvFile(file);
}

function delegationsOf(raw: string): Delegation[] {
  return raw
    .split(';')
    .map((entry) => entry.trim())
    .filter(Boolean)
    .map((entry) => {
      const [recordName, servers] = entry.split(':');
      const nameServers = (servers ?? '').split(',').map((server) => server.trim());
      if (!recordName || nameServers.some((server) => server === '')) {
        throw new Error(
          `DNS_DELEGATIONS holds "${entry}": write it as stg:ns-1.awsdns-01.org,ns-2.awsdns-02.com.`,
        );
      }
      return { recordName, nameServers };
    });
}

function hostsOf(node: ContextReader): DefaultHosts {
  const raw = node.tryGetContext('defaultHosts');
  if (raw === undefined) return PENDING_HOSTS;
  return (typeof raw === 'string' ? JSON.parse(raw) : raw) as DefaultHosts;
}

/** The secret that holds the client secret of the organization's provider. */
export function identityProviderSecretName(environment: Named): string {
  return physicalName(environment, 'memorysmith-idp-client-secret');
}

/**
 * The tenant of an issuer of Microsoft Entra ID, or null for any other
 * provider: only Entra ID is asked for the photo of a person, through
 * Microsoft Graph, on their first sign-in (#561).
 */
export function entraTenantOf(issuer: string): string | null {
  const match = /^https:\/\/login\.microsoftonline\.com\/([^/]+)\/v2\.0\/?$/.exec(issuer.trim());
  return match?.[1] ?? null;
}

/** The secret that holds the password of the organization's relay. */
export function relaySecretName(environment: Named): string {
  return physicalName(environment, 'memorysmith-smtp-password');
}

/**
 * The parameter of Systems Manager that holds the value CloudFront adds to
 * every request it forwards to an HTTP API, where the WAF is in front (#709,
 * ADR-040). `deliver` writes it once, at random, and the stacks read it by
 * name, so no stack owns it and turning the WAF off and on keeps it.
 */
export function edgeSecretName(environment: Named): string {
  return physicalName(environment, 'memorysmith-edge-secret');
}

/**
 * Every secret `deliver` may have written for this environment, which
 * `destroy-installation` deletes with it: no stack owns them.
 */
export function deliverySecretNames(environment: Named): string[] {
  return [
    identityProviderSecretName(environment),
    relaySecretName(environment),
    ...SOCIAL_PROVIDER_NAMES.map((provider) => socialProviderSecretName(environment, provider)),
  ];
}

/**
 * The edition of an installation (#705, #707), read from `EDITION`: the open
 * edition signs in only through the social providers it declares and never
 * through an organization's provider; the enterprise edition, the default,
 * declares no social provider.
 */
export function socialProvidersOfInstallation(
  node: ContextReader,
  value: (key: string) => string,
  identityProvider: IdentityProviderConfig | null,
): SocialProviders | null {
  const edition = value('EDITION') || 'enterprise';
  if (!['open', 'enterprise'].includes(edition)) {
    throw new Error(`EDITION is "${edition}": it is open or enterprise.`);
  }
  const social = ['SOCIAL_PROVIDERS', 'GOOGLE_CLIENT_ID', 'MICROSOFT_CLIENT_ID'];
  if (edition === 'enterprise') {
    const stray = social.filter((key) => value(key) !== '');
    if (stray.length > 0) {
      throw new Error(
        `${stray.join(', ')} ${stray.length === 1 ? 'is' : 'are'} set, and EDITION is not open: only the open edition signs in through social providers.`,
      );
    }
    return null;
  }
  if (identityProvider) {
    throw new Error(
      "EDITION is open, and an organization's identity provider is declared: the open edition signs in only through Google and Microsoft, so remove the IDP_ variables or choose EDITION=enterprise.",
    );
  }
  if (value('SIGN_IN') !== '') {
    throw new Error(
      'SIGN_IN is set, and EDITION is open: the open edition signs in only through its social providers.',
    );
  }
  const names = listOf(value('SOCIAL_PROVIDERS').toLowerCase());
  const declared = names.filter((name) =>
    (SOCIAL_PROVIDER_NAMES as readonly string[]).includes(name),
  );
  const undeclared = SOCIAL_PROVIDER_NAMES.filter(
    (provider) =>
      !declared.includes(provider) && value(`${provider.toUpperCase()}_CLIENT_ID`) !== '',
  );
  if (undeclared.length > 0) {
    throw new Error(
      `${undeclared.map((provider) => `${provider.toUpperCase()}_CLIENT_ID`).join(', ')} is set, and SOCIAL_PROVIDERS does not name ${undeclared.join(', ')}.`,
    );
  }
  return socialProvidersOf(
    node,
    names,
    (provider) => {
      const id = value(`${provider.toUpperCase()}_CLIENT_ID`);
      if (id === '') {
        throw new Error(
          `SOCIAL_PROVIDERS names ${provider}, and ${provider.toUpperCase()}_CLIENT_ID is not set: see .env.example.`,
        );
      }
      return id;
    },
    'SOCIAL_PROVIDERS',
  );
}

const listOf = (raw: string): string[] =>
  raw
    .split(',')
    .map((each) => each.trim())
    .filter(Boolean);

/**
 * Which service sends the e-mail of the installation (#396): SES, the
 * default, or the organization's relay, read from the SMTP_ variables. A
 * relay variable with no relay chosen is refused, since it would be ignored.
 */
export function relayOf(value: (key: string) => string): RelayConfig | null {
  const service = value('MAIL') || 'ses';
  if (!['ses', 'smtp'].includes(service)) {
    throw new Error(`MAIL is "${service}": it is ses or smtp.`);
  }
  const relayed = [
    'SMTP_HOST',
    'SMTP_PORT',
    'SMTP_USER',
    'MAIL_SUBNET_IDS',
    'MAIL_SECURITY_GROUP_IDS',
  ];
  if (service === 'ses') {
    const stray = relayed.filter((key) => value(key) !== '');
    if (stray.length > 0) {
      throw new Error(
        `${stray.join(', ')} ${stray.length === 1 ? 'is' : 'are'} set, and MAIL is not smtp: set MAIL=smtp to send through the relay.`,
      );
    }
    return null;
  }

  const host = value('SMTP_HOST');
  if (!/^[A-Za-z0-9.-]+$/.test(host)) {
    throw new Error(
      host === ''
        ? 'MAIL=smtp names no SMTP_HOST: see .env.example.'
        : `SMTP_HOST is "${host}", which is not a host name.`,
    );
  }
  const port = Number(value('SMTP_PORT') || '587');
  if (!Number.isInteger(port) || port < 1 || port > 65535 || port === 25) {
    throw new Error(
      `SMTP_PORT is "${value('SMTP_PORT')}": 587 for STARTTLS or 465 for TLS; port 25 is not used, since AWS throttles it.`,
    );
  }
  const sender = value('SENDER_ADDRESS');
  if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(sender)) {
    throw new Error('MAIL=smtp needs SENDER_ADDRESS: the address the relay accepts as the sender.');
  }
  const subnetIds = listOf(value('MAIL_SUBNET_IDS'));
  const securityGroupIds = listOf(value('MAIL_SECURITY_GROUP_IDS'));
  if ((subnetIds.length === 0) !== (securityGroupIds.length === 0)) {
    throw new Error(
      'MAIL_SUBNET_IDS and MAIL_SECURITY_GROUP_IDS go together: name both to reach the relay from inside a VPC, and neither to reach it over the Internet.',
    );
  }
  if (
    ![...subnetIds, ...securityGroupIds].every((id) =>
      /^(subnet|sg)-([0-9a-f]{8}|[0-9a-f]{17})$/.test(id),
    )
  ) {
    throw new Error(
      'MAIL_SUBNET_IDS holds subnet ids and MAIL_SECURITY_GROUP_IDS security group ids.',
    );
  }
  return { host, port, user: value('SMTP_USER') || null, sender, subnetIds, securityGroupIds };
}

/**
 * The organization's provider, read from the IDP_ variables, or null when the
 * installation declares none. Half a declaration is refused, naming what is
 * missing, because a pool that half-trusts a provider is a sign-in that fails
 * only once somebody tries it.
 */
export function identityProviderOf(
  node: ContextReader,
  value: (key: string) => string,
): IdentityProviderConfig | null {
  const named = ['IDP_NAME', 'IDP_ISSUER', 'IDP_CLIENT_ID'];
  const declared = named.filter((key) => value(key) !== '');
  // Removed in 0.31.0 (#707): a first sign-in on the enterprise edition always
  // gives a member a storage, so there is nothing left to choose.
  if (value('IDP_FIRST_SIGN_IN') !== '') {
    throw new Error(
      'IDP_FIRST_SIGN_IN is set, and it no longer exists: a first sign-in through the provider always gives the person a storage of their own in the enterprise subscription. Remove it, and set IDP_QUOTA for the quota of that storage.',
    );
  }
  if (value('SIGN_IN') === 'idp+password') {
    throw new Error(
      'SIGN_IN is "idp+password", which no longer exists: with a provider a person signs in only through it, so declare SIGN_IN=idp or leave it out; the platform administrator keeps a password through the admin API (onboard --set-password).',
    );
  }
  const choices = ['SIGN_IN', 'IDP_EMAIL_CLAIM', 'IDP_TRUST_EMAIL', 'IDP_QUOTA', 'IDP_DIRECTORY'];
  if (declared.length === 0) {
    // SIGN_IN=password says there is no provider on purpose: a delivery that
    // removes the one an installation has is refused without it.
    const stray = choices.filter(
      (key) => value(key) !== '' && !(key === 'SIGN_IN' && value(key) === 'password'),
    );
    if (stray.length > 0) {
      throw new Error(
        `${stray.join(', ')} ${stray.length === 1 ? 'is' : 'are'} set, and no identity provider is declared: set IDP_NAME, IDP_ISSUER and IDP_CLIENT_ID.`,
      );
    }
    return null;
  }
  const missing = named.filter((key) => value(key) === '');
  if (missing.length > 0) {
    throw new Error(`The identity provider names no ${missing.join(', ')}: see .env.example.`);
  }

  const name = value('IDP_NAME');
  // Cognito keys a provider by this name, which holds no space and no underscore.
  if (!/^[^\s_]{3,32}$/u.test(name)) {
    throw new Error(
      `IDP_NAME is "${name}": 3 to 32 characters, with no space and no underscore, since Cognito keys the provider by it.`,
    );
  }
  const issuer = value('IDP_ISSUER').replace(/\/+$/, '');
  if (!/^https:\/\/[^\s/]+(\/\S*)?$/.test(issuer)) {
    throw new Error(
      `IDP_ISSUER is "${issuer}": the https address of the realm, e.g. https://sso.example.com/realms/acme.`,
    );
  }
  const signIn = (value('SIGN_IN') || 'idp') as SignIn;
  if (signIn !== 'idp') {
    throw new Error(
      `SIGN_IN is "${signIn}": with a provider it is idp, and password only with none.`,
    );
  }
  const emailClaim = value('IDP_EMAIL_CLAIM') || 'email';
  if (!/^[A-Za-z_][\w.:-]{0,63}$/.test(emailClaim)) {
    throw new Error(`IDP_EMAIL_CLAIM is "${emailClaim}", which is not the name of a claim.`);
  }
  const trust = value('IDP_TRUST_EMAIL') || 'false';
  if (!['true', 'false'].includes(trust)) {
    throw new Error(`IDP_TRUST_EMAIL is "${trust}": it is true or false.`);
  }
  const quota = value('IDP_QUOTA');
  // The quotas a subscription may hold, as the Access service names them.
  if (quota !== '' && !['500MB', '1GB', '2GB'].includes(quota)) {
    throw new Error(`IDP_QUOTA is "${quota}": it is 500MB, 1GB or 2GB.`);
  }
  const directory = value('IDP_DIRECTORY');
  if (directory !== '' && directory !== 'entra') {
    throw new Error(
      `IDP_DIRECTORY is "${directory}": it is entra, for a provider of Microsoft Entra ID, or left out.`,
    );
  }
  if (directory === 'entra' && !entraTenantOf(issuer)) {
    throw new Error(
      `IDP_DIRECTORY is entra, and IDP_ISSUER is not of Microsoft Entra ID: it is https://login.microsoftonline.com/<tenant>/v2.0.`,
    );
  }
  const version = String(node.tryGetContext('idpSecretVersion') ?? '').trim();

  return {
    name,
    issuer,
    clientId: value('IDP_CLIENT_ID'),
    emailClaim,
    trustEmail: trust === 'true',
    signIn,
    quota: quota || null,
    directory: directory === 'entra' ? 'entra' : null,
    secretVersion: version || null,
  };
}

/** The environment of an installation, validated name by name. */
export function installationEnvironmentOf(
  name: EnvironmentName,
  node: ContextReader,
  variables: InstallationVariables,
): EnvironmentConfig {
  const value = (key: string): string => variables[key]?.trim() ?? '';
  const required = (key: string): string => {
    const found = value(key);
    if (found === '') {
      throw new Error(`The installation names no ${key}: see .env.example.`);
    }
    return found;
  };

  const installation = required('INSTALLATION');
  if (!/^[a-z][a-z0-9-]{0,15}$/.test(installation) || /aws|amazon|cognito/.test(installation)) {
    throw new Error(
      `INSTALLATION is "${installation}": up to 16 lowercase letters, digits and hyphens, starting with a letter, ` +
        'and without aws, amazon or cognito, which a sign-in domain refuses.',
    );
  }
  const account = required('AWS_ACCOUNT_ID');
  if (!/^\d{12}$/.test(account)) {
    throw new Error(`AWS_ACCOUNT_ID is "${account}", which is not an account id.`);
  }
  const domain = value('DOMAIN_NAME');
  const zoneId = value('HOSTED_ZONE_ID');
  if ((domain === '') !== (zoneId === '')) {
    throw new Error(
      'DOMAIN_NAME and HOSTED_ZONE_ID go together: name both for a domain of your own, and neither for the default endpoints of AWS.',
    );
  }
  const repositoryHost = (value('REPOSITORY_HOST') || 'none') as RepositoryHost;
  if (!['github', 'gitlab', 'none'].includes(repositoryHost)) {
    throw new Error(`REPOSITORY_HOST is "${repositoryHost}": it is github, gitlab or none.`);
  }
  const repository = repositoryHost === 'none' ? '' : required('REPOSITORY');
  const alarms = choiceOf(node, 'alarms');
  const notified = alarms || name === 'production';
  const alarmEmail = String(node.tryGetContext('alarmEmail') ?? value('ALARM_EMAIL')).trim();
  if (notified && !ADDRESS.test(alarmEmail)) {
    throw new Error(
      `The ${name} environment ${alarms ? 'carries alarms' : 'carries the budget of its account'}, and ALARM_EMAIL names nobody to notify.`,
    );
  }
  const budget = budgetOf(name, alarmEmail, value('BUDGET'));
  const sender = value('SENDER_ADDRESS');
  const oidcProviderArn = String(node.tryGetContext('oidcProviderArn') ?? '');
  const oidcIssuer = value('GITLAB_ISSUER') || 'gitlab.com';
  const identityProvider = identityProviderOf(node, value);
  const socialProviders = socialProvidersOfInstallation(node, value, identityProvider);
  const relay = relayOf(value);
  const region = required('AWS_REGION');
  const waf = wafOf(node, region);
  const inbox = inboxOf(listOf(value('INBOX')), {
    zone: domain || null,
    relay: relay !== null,
    origin: 'The installation',
  });

  return {
    name,
    installation,
    account,
    region,
    hostedZoneName: domain || null,
    hostedZoneId: zoneId || null,
    hosts: domain ? null : hostsOf(node),
    delegations: delegationsOf(value('DNS_DELEGATIONS')),
    repository,
    repositoryHost,
    repositorySubject: value('REPOSITORY_SUBJECT') || `repo:${repository}`,
    alarms,
    dashboards: choiceOf(node, 'dashboards'),
    tracing: choiceOf(node, 'tracing'),
    community: communityOf(value('COMMUNITY')),
    ...(notified ? { alarmEmail } : {}),
    ...(budget ? { budget } : {}),
    ...(sender ? { senderAddress: sender } : {}),
    ...(oidcProviderArn ? { oidcProviderArn } : {}),
    oidcIssuer,
    ...(identityProvider ? { identityProvider } : {}),
    sessionDays: sessionDaysOf(value('SESSION_DAYS')),
    ...(socialProviders ? { socialProviders } : {}),
    ...(relay ? { relay } : {}),
    ...(waf ? { waf } : {}),
    ...(inbox ? { inbox } : {}),
  };
}

/** A local part an address of the inbox may have: what the zone's addresses are made of. */
const LOCAL_PART = /^[a-z0-9](?:[a-z0-9._-]{0,62}[a-z0-9])?$/;

/**
 * The addresses an environment receives mail at (#731), by their local part,
 * or null when it declares none. Receiving needs the zone, whose MX it writes,
 * and SES, which a reply leaves through: an installation on the default
 * endpoints, or one that sends through its own relay (#396), is refused.
 */
export function inboxOf(
  given: readonly string[],
  where: { readonly zone: string | null; readonly relay: boolean; readonly origin: string },
): readonly string[] | null {
  if (given.length === 0) return null;
  const parts = given.map((part) => part.trim().toLowerCase());
  const wrong = parts.filter((part) => !LOCAL_PART.test(part));
  if (wrong.length > 0) {
    throw new Error(
      `${where.origin} names ${wrong.map((part) => `"${part}"`).join(', ')} in its inbox: each is the part of an address before the @, e.g. support,privacy.`,
    );
  }
  if (new Set(parts).size !== parts.length) {
    throw new Error(`${where.origin} names an address of its inbox twice.`);
  }
  if (!where.zone) {
    throw new Error(
      `${where.origin} declares an inbox, and has no domain of its own: receiving mail writes the MX of the zone, so name DOMAIN_NAME and HOSTED_ZONE_ID, or leave INBOX out.`,
    );
  }
  if (where.relay) {
    throw new Error(
      `${where.origin} declares an inbox, and sends through its own relay: a reply from the inbox leaves through SES, which the installation does not use. Leave INBOX out, or set MAIL=ses.`,
    );
  }
  return parts;
}

/**
 * How long a person stays signed in (#707): `SESSION_DAYS`, a whole number of
 * days from 1 to 365, the refresh token validity of both app clients; 30 when
 * left out.
 */
export function sessionDaysOf(given = ''): number {
  if (given === '') return DEFAULT_SESSION_DAYS;
  const days = Number(given);
  if (!/^\d+$/.test(given) || days < 1 || days > 365) {
    throw new Error(`SESSION_DAYS is "${given}": a whole number of days from 1 to 365.`);
  }
  return days;
}

/**
 * Whether an installation of somebody else keeps a community catalog: only
 * when its `COMMUNITY` says `on`, since what its people publish there is read
 * by anybody on the internet, which an organization chooses, never inherits.
 */
export function communityOf(given = ''): boolean {
  if (given === '' || given === 'off') return false;
  if (given === 'on') return true;
  throw new Error(
    `COMMUNITY is "${given}": on keeps a community catalog anybody reads, off (the default) keeps none.`,
  );
}

type Named = Pick<EnvironmentConfig, 'name'> & Partial<Pick<EnvironmentConfig, 'installation'>>;

const pascal = (text: string): string =>
  text
    .split('-')
    .map((word) => word.charAt(0).toUpperCase() + word.slice(1))
    .join('');

/** The id of a stack, which says which installation and environment it belongs to. */
export function stackId(environment: Named, name: string): string {
  return `Memorysmith${pascal(environment.installation ?? '')}${pascal(environment.name)}${name}`;
}

/**
 * Whether `SENDER_ADDRESS` names a sender nothing reads (#559). It names the
 * sender of the pool in a domain of its own, where SES sends, and of the relay;
 * on the default endpoints of AWS with no relay the pool sends through
 * Cognito's own sender, which takes no address, so the variable is ignored and
 * is said to be.
 */
export function senderIgnored(
  environment: Pick<EnvironmentConfig, 'senderAddress' | 'hostedZoneName' | 'relay'>,
): boolean {
  return Boolean(environment.senderAddress) && !environment.hostedZoneName && !environment.relay;
}

/**
 * A physical name that says which environment it belongs to. The two
 * environments share one account, so a name that did not say it would collide
 * with the other environment's, and nothing read from a console, a log line or
 * a bill could be told apart from the other environment's. An installation
 * joins the name for the same reason, and the project's own keeps the names it
 * has, because renaming a table or a user pool replaces it.
 */
export function physicalName(environment: Named, base: string): string {
  return environment.installation
    ? `${base}-${environment.installation}-${environment.name}`
    : `${base}-${environment.name}`;
}

/** The issuer of the tokens GitHub Actions signs. */
export const GITHUB_ISSUER = 'token.actions.githubusercontent.com';

/**
 * What `sub` and `aud` a role of an environment of an installation trusts.
 *
 * GitHub names the environment in the subject. GitLab does not: its subject
 * ends in the branch, so production trusts `main` alone and staging any branch
 * of the project, and what keeps production safe there is that `main` is
 * protected.
 */
export function trustOf(environment: EnvironmentConfig): {
  readonly issuer: string;
  readonly audience: string;
  readonly subject: string;
} {
  if (environment.repositoryHost === 'gitlab') {
    const issuer = environment.oidcIssuer ?? 'gitlab.com';
    const branch = environment.name === 'production' ? 'main' : '*';
    return {
      issuer,
      audience: `https://${issuer}`,
      subject: `project_path:${environment.repository}:ref_type:branch:ref:${branch}`,
    };
  }
  return {
    issuer: GITHUB_ISSUER,
    audience: 'sts.amazonaws.com',
    subject: `${environment.repositorySubject}:environment:${environment.name}`,
  };
}
