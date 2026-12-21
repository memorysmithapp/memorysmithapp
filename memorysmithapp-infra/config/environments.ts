/**
 * The two environments this app describes.
 *
 * `-c environment=production|staging` chooses one, and everything that differs
 * between them is read from `environments` in cdk.json: the account, the
 * region, the hosted zone and the zones it delegates. A synth that names no
 * environment is production. Two things that differ are not in cdk.json, and
 * arrive as context a delivery passes: the address the alarms and the budget
 * notify, because the repository is public, and which of the observability
 * that costs money a delivery turns on (ADR-021). The limit of the budget of
 * each account is `BUDGET_LIMITS`, the default an installation also starts from.
 *
 * The account is never taken from the credentials. Named explicitly in the
 * environment of every stack, it makes the CDK itself refuse to deploy into
 * any account but the one cdk.json names. Production and staging name accounts
 * of their own (#679); what tells one environment from the other is still the
 * name chosen here and every name it produces, never the credentials, so an
 * installation whose environments share an account works the same.
 *
 * An installation of somebody else (#342) names none of this in cdk.json: with
 * `INSTALLATION` set, `installation/` reads all of it from variables, and
 * cdk.json, which keeps only the project's own installation, is not read.
 */

import {
  budgetOf,
  choiceOf,
  DEFAULT_SESSION_DAYS,
  inboxOf,
  installationEnvironmentOf,
  socialProvidersOf,
  type ContextReader,
  type Delegation,
  type EnvironmentConfig,
  type EnvironmentName,
  type InstallationVariables,
  wafOf,
} from '../installation/index.js';

export {
  edgeSecretName,
  inboxOf,
  GITHUB_ISSUER,
  MICROSOFT_CONSUMERS_ISSUER,
  physicalName,
  socialProviderSecretName,
  suitePasswordsAdmitted,
  stackId,
  trustOf,
  type DefaultHosts,
  type Delegation,
  type EnvironmentConfig,
  type EnvironmentName,
  type RepositoryHost,
  type SocialProviderName,
  type SocialProviders,
  type WafConfig,
  type WafPlan,
} from '../installation/index.js';

export const ENVIRONMENT_NAMES: readonly EnvironmentName[] = ['production', 'staging'];

function delegationOf(raw: unknown, environment: string): Delegation {
  const entry = (raw ?? {}) as Record<string, unknown>;
  const recordName = entry['recordName'];
  const nameServers = entry['nameServers'];
  if (
    typeof recordName !== 'string' ||
    !Array.isArray(nameServers) ||
    nameServers.length === 0 ||
    !nameServers.every((server) => typeof server === 'string' && server.length > 0)
  ) {
    throw new Error(
      `A delegation of the ${environment} environment in cdk.json needs a recordName and its name servers.`,
    );
  }
  return { recordName, nameServers: nameServers as string[] };
}

/**
 * Whether one of the project's own environments keeps its community: always,
 * but for a delivery of staging whose context `community` is false, which is
 * how the project sees what an installation with none serves. Production keeps
 * the community of memorysmith.app, and refuses to leave it out.
 */
export function projectCommunityOf(node: ContextReader, environment: string): boolean {
  const value = node.tryGetContext('community');
  if (value === undefined || value === true || value === 'true') return true;
  if (value !== false && value !== 'false') {
    throw new Error(`The context "community" is "${String(value)}": it is true or false.`);
  }
  if (environment === 'production') {
    throw new Error(
      'Production keeps the community of memorysmith.app: the context "community" is false only in staging.',
    );
  }
  return false;
}

/**
 * The origins of the development server, which talks only to the project's own
 * staging: production and every installation accept none of them as a
 * callback, a logout address or a CORS origin (#693).
 */
export function developmentOrigins(
  environment: Pick<EnvironmentConfig, 'name' | 'installation'>,
): readonly string[] {
  return environment.name === 'staging' && environment.installation === null
    ? ['http://localhost:5173']
    : [];
}

/** The environment a synth describes, validated field by field. */
export function environmentOf(
  node: ContextReader,
  variables: InstallationVariables = process.env,
): EnvironmentConfig {
  const requested = String(node.tryGetContext('environment') ?? 'production');
  if (!ENVIRONMENT_NAMES.includes(requested as EnvironmentName)) {
    throw new Error(
      `There is no environment called "${requested}". Choose one of: ${ENVIRONMENT_NAMES.join(', ')}.`,
    );
  }
  if (variables['INSTALLATION']?.trim()) {
    return installationEnvironmentOf(requested as EnvironmentName, node, variables);
  }
  const all = node.tryGetContext('environments') as Record<string, unknown> | undefined;
  const raw = all?.[requested] as Record<string, unknown> | undefined;
  if (!raw) throw new Error(`cdk.json declares no "${requested}" under "environments".`);

  const text = (key: string): string => {
    const value = raw[key];
    if (typeof value !== 'string' || value.trim() === '') {
      throw new Error(`The ${requested} environment in cdk.json has no "${key}".`);
    }
    return value.trim();
  };

  const account = text('account');
  if (!/^\d{12}$/.test(account)) {
    throw new Error(
      `The ${requested} environment names "${account}" as its account, which is not an account id.`,
    );
  }
  const delegations = Array.isArray(raw['delegations']) ? raw['delegations'] : [];
  if ('alarms' in raw) {
    throw new Error(
      `The ${requested} environment in cdk.json declares "alarms", which a delivery chooses (ADR-021): remove it.`,
    );
  }
  const alarms = choiceOf(node, 'alarms');
  const notified = alarms || requested === 'production';
  const alarmEmail = String(node.tryGetContext('alarmEmail') ?? '').trim();
  if (notified && !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(alarmEmail)) {
    throw new Error(
      `The ${requested} environment ${alarms ? 'carries alarms' : 'carries the budget of its account'}, and no address to notify was given. ` +
        'Pass it as -c alarmEmail=…, which deliver takes from ALARM_EMAIL: an alarm is never created with nowhere to go.',
    );
  }
  const budget = budgetOf(requested as EnvironmentName, alarmEmail);
  // memorysmith.app is of the open edition (#705): its clients of Google and
  // Microsoft are named here, since a client id is no secret; their secrets
  // travel from the GitHub environment through `deliver`.
  const declaredSocial = raw['socialProviders'];
  if (
    typeof declaredSocial !== 'object' ||
    declaredSocial === null ||
    Array.isArray(declaredSocial)
  ) {
    throw new Error(
      `The ${requested} environment in cdk.json has no "socialProviders": memorysmith.app signs in with Google and Microsoft, each named by its client id.`,
    );
  }
  const clientIds = declaredSocial as Record<string, unknown>;
  const socialProviders = socialProvidersOf(
    node,
    Object.keys(clientIds),
    (provider) => String(clientIds[provider] ?? ''),
    `The ${requested} environment in cdk.json`,
  );
  const repository =
    typeof node.tryGetContext('repository') === 'string'
      ? String(node.tryGetContext('repository'))
      : 'memorysmithapp/memorysmithapp';

  const region = text('region');
  const waf = wafOf(node, region);
  // The addresses memorysmith.app receives mail at (#731), as local parts.
  const declaredInbox = raw['inbox'] ?? [];
  if (!Array.isArray(declaredInbox) || !declaredInbox.every((part) => typeof part === 'string')) {
    throw new Error(
      `The ${requested} environment in cdk.json names its "inbox" as a list of local parts, e.g. ["support", "privacy"].`,
    );
  }
  const inbox = inboxOf(declaredInbox as string[], {
    zone: text('hostedZoneName'),
    relay: false,
    origin: `The ${requested} environment in cdk.json`,
  });

  return {
    name: requested as EnvironmentName,
    installation: null,
    account,
    region,
    hostedZoneName: text('hostedZoneName'),
    hostedZoneId: text('hostedZoneId'),
    hosts: null,
    delegations: delegations.map((entry) => delegationOf(entry, requested)),
    repository,
    repositoryHost: 'github',
    repositorySubject:
      typeof node.tryGetContext('repositorySubject') === 'string'
        ? String(node.tryGetContext('repositorySubject'))
        : `repo:${repository}`,
    alarms,
    dashboards: choiceOf(node, 'dashboards'),
    tracing: choiceOf(node, 'tracing'),
    // The project's own environments keep the community of memorysmith.app;
    // a delivery of staging may leave it out, to see an installation with none.
    community: projectCommunityOf(node, requested),
    ...(notified ? { alarmEmail } : {}),
    ...(budget ? { budget } : {}),
    sessionDays: DEFAULT_SESSION_DAYS,
    socialProviders,
    ...(waf ? { waf } : {}),
    ...(inbox ? { inbox } : {}),
  };
}
