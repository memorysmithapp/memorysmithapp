/**
 * Delivers an environment from a workstation.
 *
 *   pnpm -C memorysmithapp-infra deliver [--environment staging] [--skip-build]
 *                                        [--alarms] [--dashboards] [--tracing]
 *                                        [--waf]
 *                                        [--without-community]
 *                                        [--acknowledge X.Y.Z]
 *
 * It is what the Deliver and Smoke stages ran, in one command and in the same
 * order, because the order is not a preference: the site of the environment has
 * to resolve an A record before Cognito accepts a sign-in domain below it, and
 * the pool sends only from a verified identity. So the network and the hosting
 * go first, then the wait on DNS and on the sending identity, then every other
 * stack, and the read-only smoke closes it.
 *
 * The version comes from the checkout, exactly as it came from the clone of a
 * build, and the commit it records is the one checked out: a working
 * tree with uncommitted changes is said out loud, because `deploy:sha` would
 * otherwise name a commit that never held what is being served.
 *
 * What costs money is off unless it is asked for (ADR-021): the alarms, the
 * dashboards and the X-Ray tracing are each turned on by a flag, or by `ALARMS`,
 * `DASHBOARDS` and `TRACING` set to `true`, as a manual run of a workflow does,
 * and a delivery that asks for none removes what an earlier one turned on.
 * AWS WAF in front of the site, the core's API and the connector is chosen the
 * same way, by `--waf` or `WAF=true`, with `WAF_RATE_LIMIT` and `WAF_PLAN`
 * (#709, ADR-040): before the synthesis it writes, once, the edge secret the
 * stacks read by name.
 *
 * It refuses any account but the one cdk.json names for the environment, and a
 * delivery of production, which always holds the budget of its account, or one
 * with alarms, when `ALARM_EMAIL` names nobody for them to notify: the address
 * is a variable of the GitHub environment, handed to the synthesis as context,
 * and never written into cdk.json, because the repository is public. Staging
 * holds the budget of its account whenever it has the address (#682).
 *
 * An installation of somebody else (#342) names all of this in variables, from
 * `.env.<environment>` here or from the environment of its pipeline, and
 * `install` prepares its account first. On the default endpoints of AWS a host
 * is only known once its stack exists, and the stacks need each other's hosts,
 * so the first delivery goes round twice: the first pass makes the hosts, the
 * second writes them in. Every later delivery reads them before it synthesises.
 *
 * Before it builds, it reads the version the environment serves off the
 * `app:version` tag of its stacks and lists what `upgrades.json` declares for
 * every version it crosses (#668). An installation below the floor of a
 * version is refused, naming the version to deliver first; the steps due
 * before the deploy refuse it until they are done and acknowledged with
 * `--acknowledge X.Y.Z`, or `ACKNOWLEDGE`, naming the version delivered; the
 * steps due after are listed once the stacks are deployed, before the smoke.
 */

import { CloudFormationClient, DescribeStacksCommand } from '@aws-sdk/client-cloudformation';
import { SecretsManagerClient } from '@aws-sdk/client-secrets-manager';
import { SSMClient } from '@aws-sdk/client-ssm';
import { GetCallerIdentityCommand, STSClient } from '@aws-sdk/client-sts';
import { spawnSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { appendFileSync } from 'node:fs';
import { join } from 'node:path';
import { parseArgs } from 'node:util';
import {
  edgeSecretName,
  identityProviderSecretName,
  installationEnvironmentOf,
  relaySecretName,
  SOCIAL_PROVIDER_NAMES,
  socialProviderSecretName,
  type SocialProviderName,
  loadInstallationFile,
  senderIgnored,
  type DefaultHosts,
  type EnvironmentConfig,
} from '../installation/index.js';
import { ensureEdgeSecret, ensureSecret } from './lib/delivery-secrets.js';
import { deliverOptionsOf } from './lib/deliver-options.js';
import { readDeployed, removalsOf } from './lib/deployed.js';
import { readUpgrades, servedVersionOf } from './lib/served.js';
import {
  coreOf,
  crossing,
  crossingLines,
  crossingRefusal,
  leftOutLine,
  type CrossedStep,
} from './lib/upgrades.js';
import { hostsFromOutputs } from './lib/install.js';
import { servedVersion, type ServingEnvironment } from './lib/release.js';
import { commitsAheadOfMain, git, readText, REPOSITORY_ROOT } from './lib/repository.js';
import { DELIVERY_ORDER, stackIdOf } from './lib/teardown.js';

// The flags carry no default: what is not given is read from its variable once
// the installation file is loaded, below (#692).
const { values: flags } = parseArgs({
  options: {
    environment: { type: 'string', default: process.env['ENVIRONMENT'] ?? 'staging' },
    'skip-build': { type: 'boolean', default: false },
    'skip-smoke': { type: 'boolean', default: false },
    alarms: { type: 'boolean' },
    dashboards: { type: 'boolean' },
    tracing: { type: 'boolean' },
    // AWS WAF in front of the site, the API and the connector (#709).
    waf: { type: 'boolean' },
    // Staging of the project with no community, as an installation keeps none.
    'without-community': { type: 'boolean' },
    // The version whose steps due before the deploy were done (#668).
    acknowledge: { type: 'string' },
  },
});

const say = (line: string): void => void process.stdout.write(`${line}\n`);

function refuse(message: string): never {
  console.error(message);
  process.exit(1);
}

// ---- Which environment, and whose credentials -------------------------------

const environment = flags.environment;
if (environment !== 'production' && environment !== 'staging') {
  refuse(`There is no environment called "${environment}".`);
}

loadInstallationFile(environment);
const values = { ...flags, ...deliverOptionsOf(flags, process.env) };

const alarmEmail = process.env['ALARM_EMAIL']?.trim() ?? '';
if ((values.alarms || environment === 'production') && alarmEmail === '') {
  refuse(
    `${environment} ${values.alarms ? 'carries alarms' : 'carries the budget of its account'}, and ALARM_EMAIL names nobody for them to notify. Nothing was deployed.`,
  );
}
const choices = (['alarms', 'dashboards', 'tracing'] as const).filter((choice) => values[choice]);

// An installation says whether it keeps a community with COMMUNITY; the
// project leaves its own out only in staging, to see what such a one serves.
const withoutCommunity = values['without-community'] === true;
if (withoutCommunity && (environment === 'production' || process.env['INSTALLATION']?.trim())) {
  refuse(
    'Only the staging of the project is delivered without its community; an installation says so with COMMUNITY. Nothing was deployed.',
  );
}

/** What this delivery goes to: the variables of an installation, or what cdk.json declares. */
const destination = (): {
  account: string;
  region: string;
  zone: string | null;
  relayed: boolean;
  installed: EnvironmentConfig | null;
  social: SocialProviderName[];
} => {
  if (process.env['INSTALLATION']?.trim()) {
    const context: Record<string, unknown> = {
      alarms: values.alarms,
      alarmEmail,
      waf: values.waf,
      wafRateLimit: values.wafRateLimit,
      wafPlan: values.wafPlan,
    };
    const named = installationEnvironmentOf(
      environment,
      { tryGetContext: (key) => context[key] },
      process.env,
    );
    if (senderIgnored(named)) {
      say(
        "SENDER_ADDRESS is set and ignored: without a domain and without MAIL=smtp the pool sends through Cognito's own sender.",
      );
    }
    return {
      account: named.account,
      region: named.region,
      zone: named.hostedZoneName,
      relayed: named.relay !== undefined,
      installed: named,
      social: SOCIAL_PROVIDER_NAMES.filter((provider) => named.socialProviders?.[provider]),
    };
  }
  const declared = (
    JSON.parse(readText('memorysmithapp-infra/cdk.json')) as {
      context: {
        environments: Record<
          string,
          | {
              account?: string;
              region?: string;
              hostedZoneName?: string;
              socialProviders?: Record<string, string>;
            }
          | undefined
        >;
      };
    }
  ).context.environments[environment];
  return {
    account: declared?.account ?? refuse(`cdk.json names no account for ${environment}.`),
    region: declared?.region ?? 'us-east-1',
    zone: declared?.hostedZoneName ?? refuse(`cdk.json names no zone for ${environment}.`),
    relayed: false,
    installed: null,
    social: SOCIAL_PROVIDER_NAMES.filter((provider) => declared?.socialProviders?.[provider]),
  };
};

const installation = process.env['INSTALLATION']?.trim() || null;
const { account, region, zone, relayed, installed, social } = (() => {
  try {
    return destination();
  } catch (error) {
    return refuse(`${(error as Error).message} Nothing was deployed.`);
  }
})();

const caller = await new STSClient({ region }).send(new GetCallerIdentityCommand({}));
if (caller.Account !== account) {
  refuse(
    `These credentials belong to account ${caller.Account}, and ${environment} lives in ${account}. Nothing was deployed.`,
  );
}

// ---- The secrets of the installation ----------------------------------------

/**
 * What the variables of the pipeline hold that no template may (#395): each
 * written into Secrets Manager, and the synthesis told which version to pin.
 */
const secretContext: string[] = [];
if (installation && process.env['IDP_NAME']?.trim()) {
  const version = await ensureSecret(
    new SecretsManagerClient({ region }),
    identityProviderSecretName({ name: environment, installation }),
    process.env['IDP_CLIENT_SECRET'],
    {
      'app:project': 'memorysmith',
      'app:installation': installation,
      'app:environment': environment,
    },
  );
  if (!version) {
    refuse(
      'The identity provider is declared, and IDP_CLIENT_SECRET is not set and was never written by an earlier delivery. Nothing was deployed.',
    );
  }
  secretContext.push('-c', `idpSecretVersion=${version}`);
}
// The client secret of each social provider of the open edition (#705), from
// GOOGLE_CLIENT_SECRET and MICROSOFT_CLIENT_SECRET.
for (const provider of social) {
  const variable = `${provider.toUpperCase()}_CLIENT_SECRET`;
  const version = await ensureSecret(
    new SecretsManagerClient({ region }),
    socialProviderSecretName({ name: environment, installation }, provider),
    process.env[variable],
    {
      'app:project': 'memorysmith',
      ...(installation ? { 'app:installation': installation } : {}),
      'app:environment': environment,
    },
  );
  if (!version) {
    refuse(
      `${provider} is declared, and ${variable} is not set and was never written by an earlier delivery. Nothing was deployed.`,
    );
  }
  secretContext.push('-c', `${provider}SecretVersion=${version}`);
}
// What CloudFront adds to every request to an HTTP API behind the WAF, which
// the stacks read by name (#709): written once, and kept when the WAF is off.
if (values.waf) {
  const written = await ensureEdgeSecret(
    new SSMClient({ region }),
    edgeSecretName({ name: environment, installation }),
    {
      'app:project': 'memorysmith',
      ...(installation ? { 'app:installation': installation } : {}),
      'app:environment': environment,
    },
  );
  if (written === 'written') say('The edge secret of the WAF was written.');
}
// The function reads the password of the relay when it sends, so no version
// is pinned: a new one reaches the next message (#396).
if (installation && relayed && process.env['SMTP_USER']?.trim()) {
  const version = await ensureSecret(
    new SecretsManagerClient({ region }),
    relaySecretName({ name: environment, installation }),
    process.env['SMTP_PASSWORD'],
    {
      'app:project': 'memorysmith',
      'app:installation': installation,
      'app:environment': environment,
    },
  );
  if (!version) {
    refuse(
      'The relay names SMTP_USER, and SMTP_PASSWORD is not set and was never written by an earlier delivery. Nothing was deployed.',
    );
  }
}

// ---- What it serves ---------------------------------------------------------

/** A clone of a release has no `main` to count from, and an installation needs no count. */
const aheadOfMain = (): number => {
  try {
    return commitsAheadOfMain();
  } catch (error) {
    if (installation) return 0;
    throw error;
  }
};

const sha = git('rev-parse', 'HEAD');
const version = servedVersion({
  environment: environment as ServingEnvironment,
  packageVersion: (JSON.parse(readText('memorysmithapp-infra/package.json')) as { version: string })
    .version,
  branch: git('rev-parse', '--abbrev-ref', 'HEAD'),
  commitsAhead: environment === 'production' ? 0 : aheadOfMain(),
  sha,
});

say(
  `Delivering ${version} to ${installation ? `${installation} ` : ''}${environment}, account ${account}, ${region}.`,
);
say(`  with ${choices.length > 0 ? choices.join(', ') : 'no alarms, dashboards or tracing'}.`);
if (values.waf) {
  say(
    `  with AWS WAF in front of the site, the API and the connector${values.wafPlan === 'free' ? ", on CloudFront's Free plan" : ''}.`,
  );
}
if (withoutCommunity) say('  without its community.');
if (git('status', '--porcelain').length > 0) {
  say(`  the working tree has changes that ${sha.slice(0, 7)} does not hold.`);
}

// ---- What it crosses --------------------------------------------------------

/** The steps, in the log, and in the summary of the run on GitHub. */
const list = (title: string, steps: readonly CrossedStep[]): void => {
  if (steps.length === 0) return;
  const lines = crossingLines(steps, environment);
  say(`\n${title}`);
  for (const line of lines) say(line);
  const summary = process.env['GITHUB_STEP_SUMMARY'];
  if (summary)
    appendFileSync(
      summary,
      `### ${title}\n\n${lines.map((line) => `- ${line.trim()}`).join('\n')}\n\n`,
    );
};

const upgrades = (() => {
  try {
    return readUpgrades();
  } catch (error) {
    return refuse(`${(error as Error).message} Nothing was deployed.`);
  }
})();
const served = await servedVersionOf({
  region,
  stackId: (name) => stackIdOf(environment, name, installation),
}).catch((error: unknown) =>
  refuse(
    `The version ${environment} serves could not be read off its stacks: ${(error as Error).message} Nothing was deployed.`,
  ),
);
const crossed = crossing({
  upgrades,
  from: served,
  to: version,
  declaration: {
    // memorysmith.app is of the open edition (#705); an installation, of the
    // one its EDITION declares. --waf stands for WAF=true, as the other flags
    // for their variables.
    project: installation === null,
    edition: installation === null || installed?.socialProviders ? 'open' : 'enterprise',
    value: (name) =>
      name === 'WAF' ? (values.waf ? 'true' : '') : (process.env[name]?.trim() ?? ''),
  },
});
say(served ? `  over ${served}.` : '  as its first delivery.');
list(`Due before the deploy of ${coreOf(version)}:`, crossed.before);
const leftOut = leftOutLine(crossed.leftOut);
if (leftOut) say(leftOut);
const stop = crossingRefusal({
  crossing: crossed,
  from: served,
  to: version,
  acknowledged: values.acknowledge ?? null,
});
if (stop) refuse(`\n${stop}`);
if (crossed.before.some((step) => !step.met)) {
  say(`  acknowledged as done for ${coreOf(version)}.`);
}

// What the installation has that its variables alone decide, and whether this
// delivery takes it away without saying so: a provider, a relay, a catalog.
if (installed && served) {
  const deployed = await readDeployed({
    account,
    region,
    stackId: (name) => stackIdOf(environment, name, installation),
  }).catch((error: unknown) =>
    refuse(
      `What ${environment} has deployed could not be read through the lookup role of cdk bootstrap: ${(error as Error).message} Nothing was deployed.`,
    ),
  );
  if (deployed) {
    const { refusals, warnings } = removalsOf(deployed, installed, process.env);
    for (const warning of warnings) say(`  ${warning}`);
    if (refusals.length > 0) refuse(`\n${refusals.join('\n')}\nNothing was deployed.`);
  }
}

// ---- Running the steps ------------------------------------------------------

const require_ = createRequire(import.meta.url);
/** tsx and the CDK, run by node itself, so no shell stands between the arguments. */
const tsx = require_.resolve('tsx/cli');
const cdk = require_.resolve('aws-cdk/bin/cdk');

const run = (
  label: string,
  file: string,
  args: readonly string[],
  options: { readonly shell?: boolean; readonly hint?: string } = {},
): void => {
  say(`\n${label}`);
  const outcome = spawnSync(file, [...args], {
    stdio: 'inherit',
    cwd: join(REPOSITORY_ROOT, 'memorysmithapp-infra'),
    shell: options.shell ?? false,
  });
  if (outcome.status !== 0) refuse(`\n${label} failed. Nothing after it ran.${options.hint ?? ''}`);
};

const node = (label: string, args: readonly string[], hint?: string): void =>
  run(label, process.execPath, args, hint ? { hint } : {});
const command = (label: string, name: string, args: readonly string[]): void =>
  node(label, [tsx, join(REPOSITORY_ROOT, 'memorysmithapp-infra', 'commands', name), ...args]);
/**
 * A first creation that fails rolls back and keeps what is retained, outside
 * any stack, where the next delivery fails on its names (#378). An
 * installation is told where to find what it left; the project's own stacks
 * were created long ago.
 */
const leftBehindHint = installation
  ? `\nIf a stack was being created for the first time, run pnpm -C memorysmithapp-infra install-account --environment ${environment} --check, which names what the failure left behind, before delivering again.`
  : '';

const deploy = (label: string, stacks: readonly string[]): void =>
  node(
    label,
    [cdk, 'deploy', '--app', 'cdk.out', '--require-approval', 'never', ...stacks],
    leftBehindHint,
  );

const ids = (names: readonly string[]): string[] =>
  names.map((name) => stackIdOf(environment, name, installation));

/** The hosts AWS gave, read from the stacks of the last delivery; null before the first. */
const readHosts = async (): Promise<DefaultHosts | null> => {
  const client = new CloudFormationClient({ region });
  const outputs: Record<string, string> = {};
  for (const stack of ids(['Frontend', 'Api', 'Agent'])) {
    try {
      const found = await client.send(new DescribeStacksCommand({ StackName: stack }));
      for (const output of found.Stacks?.[0]?.Outputs ?? []) {
        if (output.OutputKey && output.OutputValue) outputs[output.OutputKey] = output.OutputValue;
      }
    } catch {
      return null;
    }
  }
  return hostsFromOutputs(outputs);
};

if (!values['skip-build']) {
  // Through the pnpm that is running this when there is one, and through the
  // one on the PATH otherwise, which is a shell away on Windows.
  const pnpm = process.env['npm_execpath'];
  if (pnpm) {
    run('Building the SPA', process.execPath, [pnpm, '-C', '../memorysmithapp-frontend', 'build']);
  } else {
    run('Building the SPA', 'pnpm', ['-C', '../memorysmithapp-frontend', 'build'], { shell: true });
  }
}

const synthesise = (hosts: DefaultHosts | null): void =>
  node('Synthesising', [
    cdk,
    'synth',
    '--quiet',
    '-c',
    `environment=${environment}`,
    '-c',
    `version=${version}`,
    '-c',
    `commit=${sha}`,
    ...(alarmEmail === '' ? [] : ['-c', `alarmEmail=${alarmEmail}`]),
    ...(hosts ? ['-c', `defaultHosts=${JSON.stringify(hosts)}`] : []),
    ...choices.flatMap((choice) => ['-c', `${choice}=true`]),
    ...(values.waf
      ? [
          '-c',
          'waf=true',
          ...(values.wafRateLimit ? ['-c', `wafRateLimit=${values.wafRateLimit}`] : []),
          ...(values.wafPlan ? ['-c', `wafPlan=${values.wafPlan}`] : []),
        ]
      : []),
    ...(withoutCommunity ? ['-c', 'community=false'] : []),
    ...secretContext,
  ]);

let hosts = zone ? null : await readHosts();
synthesise(hosts);

deploy('Deploying the network and the hosting', ids(['Network', 'Frontend']));
if (zone) {
  command('Waiting on DNS', 'wait-for-dns.ts', ['--name', zone]);
  // With its own relay, the installation has no sending identity to wait on (#396).
  if (!relayed) {
    command('Waiting on the sending identity', 'wait-for-email-identity.ts', ['--identity', zone]);
  }
}
deploy('Deploying the product', ids(DELIVERY_ORDER));

if (!zone) {
  const given = await readHosts();
  if (!given) refuse('The stacks answered no hosts after being deployed.');
  if (JSON.stringify(given) !== JSON.stringify(hosts)) {
    hosts = given;
    synthesise(hosts);
    deploy('Writing in the hosts AWS gave', ids(DELIVERY_ORDER));
  }
}

// Before the smoke: a smoke that fails leaves the stacks on the new version,
// and the next delivery would cross nothing and list nothing.
list(`Due after the deploy of ${coreOf(version)}, now:`, crossed.after);

const origin = (host: string | undefined, prefix: string): string =>
  `https://${host ?? `${prefix}${zone}`}`;

if (!values['skip-smoke']) {
  command('Smoke', 'smoke.ts', [
    '--environment',
    environment,
    '--version',
    version,
    '--site',
    origin(hosts?.site, ''),
    '--api',
    origin(hosts?.api, 'api.'),
    '--mcp',
    origin(hosts?.mcp, 'mcp.'),
  ]);
}

say(`\n${environment} serves ${version}.`);
if (crossed.after.length > 0) say('The steps due after the deploy are listed above.');
