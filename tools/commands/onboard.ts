/**
 * Creates an account and gives it a subscription, or, when it is the first
 * account of an empty pool, the operation of the platform and nothing else.
 *
 *   pnpm tools onboard --environment staging [--email ana@example.com]
 *     [--name Ana] [--quota 1GB] [--status active] [--set-password | --federated]
 *     [--locale en_US]
 *
 * A deploy seeds nothing: the user pool comes up empty, and no subscription is
 * written behind the rule that a person asks for one and a platform admin
 * approves it (RN-SUB-001, RN-SUB-006). On a new environment that leaves nobody
 * to sign in as, and nobody who could approve anything. This closes that loop,
 * with credentials of the account of the environment and never by hand: it
 * creates the account in Cognito, signs in as it, asks for the subscription and
 * puts it in the status chosen. The account starts with no notebook: designing
 * one is the work of whoever uses it, or of an agent following the skills the
 * connector serves.
 *
 * THE FIRST ACCOUNT OF AN EMPTY POOL BECOMES A PLATFORM ADMIN, and only the
 * first: somebody has to be able to authorize the very first subscription. It
 * gets NO subscription (INV-12): an operator account holds no link, so a
 * session of it reaches no content by construction. The account somebody
 * uses the product with is a second run, which asks for the credentials of
 * that admin to approve its subscription.
 *
 * THE ACCOUNT IS HANDED OVER WITH A PROVISIONAL PASSWORD. The subscription is
 * requested as the account, so this signs in with a password of its own that
 * nobody sees, and at the end it leaves the account waiting for its first
 * password: Cognito e-mails an invitation, and whoever runs this never learns
 * the password of somebody else's account. `--set-password` types a permanent
 * one here instead, and sends no e-mail.
 *
 * ON AN OPEN INSTALLATION IT IS THE INVITATION (#705). The account and its
 * subscription are made the same way, and the message the pool sends says a
 * subscription waits for the person, with no password in it: they sign in with
 * the Google or Microsoft account of that address, which links to this account
 * and lands in its subscription, never in the free one. An invitation nobody
 * accepts within 7 days is removed by `pnpm tools accounts`.
 *
 * `--federated` PREPARES AN ACCOUNT FOR THE ORGANIZATION'S PROVIDER (#395):
 * no invitation and no password anybody learns. The person signs in through
 * the provider, and the first sign-in links that identity to this account,
 * subscription included (RN-ACC-039).
 *
 * ON AN ENTERPRISE INSTALLATION THE SUBSCRIPTION IS A STORAGE (#707): asking
 * for one gives the account a storage of its own in the enterprise
 * subscription, already active, which the status and the quota chosen here
 * then set like any other.
 */

import {
  AdminAddUserToGroupCommand,
  AdminCreateUserCommand,
  AdminGetUserCommand,
  AdminInitiateAuthCommand,
  AdminListGroupsForUserCommand,
  AdminSetUserPasswordCommand,
  CognitoIdentityProviderClient,
  ListUsersInGroupCommand,
  type AdminGetUserCommandOutput,
} from '@aws-sdk/client-cognito-identity-provider';
import { CloudFormationClient, DescribeStacksCommand } from '@aws-sdk/client-cloudformation';
import { createInterface } from 'node:readline/promises';
import { parseArgs } from 'node:util';
import { workingPassword } from './lib/passwords.js';
import { ProductApi } from './lib/product-api.js';
import { declaredEnvironment, editionOf, stackIdOf } from './lib/environments.js';

const QUOTAS = ['500MB', '1GB', '2GB'];
const STATUSES = ['pending_approval', 'trial', 'active', 'rejected', 'suspended', 'canceled'];
const OPERATIONAL = ['trial', 'active'];

const { values } = parseArgs({
  options: {
    environment: { type: 'string', default: 'staging' },
    email: { type: 'string' },
    name: { type: 'string' },
    quota: { type: 'string' },
    status: { type: 'string' },
    'set-password': { type: 'boolean', default: false },
    federated: { type: 'boolean', default: false },
    locale: { type: 'string' },
  },
});

/**
 * The language every message to the account is written in (RN-ACC-018): the
 * invitation this sends, and every code after it until the person chooses
 * another in the interface. `pt_BR` when none is given, the default of the
 * interface too.
 */
const LOCALES = ['pt_BR', 'en_US'];

function fail(message: string): never {
  console.error(message);
  process.exit(1);
}

const say = (line: string): void => void process.stdout.write(`${line}\n`);

// ---- Asking ------------------------------------------------------------------

const prompts = createInterface({ input: process.stdin, output: process.stdout, terminal: true });

async function ask(question: string, fallback?: string): Promise<string> {
  const suffix = fallback ? ` (${fallback})` : '';
  const answer = (await prompts.question(`  ${question}${suffix}: `)).trim();
  return answer || fallback || '';
}

/**
 * A password, typed without echo.
 *
 * The prompt is written first and the **output stream** is muted for as long
 * as the answer is being typed, which is how a terminal asks for a password
 * without showing it. It used to replace `_writeToOutput` on the interface
 * instead — an internal of the callback `readline`, which the promises API
 * this command uses does not carry, so the line threw `Cannot read properties
 * of undefined` the first time anybody reached it. Everything readline emits
 * while a line is being edited, the echo and the escape codes that redraw it,
 * goes through this one method, so muting it mutes all of them, and the
 * prompt already on the screen stays where it is.
 */
async function askSecret(question: string): Promise<string> {
  const stream = process.stdout;
  const original = stream.write.bind(stream);
  stream.write(`  ${question}: `);
  stream.write = (() => true) as typeof stream.write;
  try {
    return await prompts.question('');
  } finally {
    stream.write = original;
    stream.write('\n');
  }
}

async function choose(question: string, options: readonly string[], fallback: string) {
  const answer = await ask(`${question} [${options.join(', ')}]`, fallback);
  if (!options.includes(answer)) fail(`"${answer}" is not one of ${options.join(', ')}.`);
  return answer;
}

// ---- What is being created ---------------------------------------------------

const environment = values.environment;
const declared =
  declaredEnvironment(environment) ?? fail(`There is no environment "${environment}".`);

const email = (values.email ?? (await ask('e-mail of the account'))).toLowerCase();
if (!email) fail('No account to onboard: pass --email.');
if (values.federated && values['set-password']) {
  fail('--federated prepares an account nobody holds a password of: drop --set-password.');
}
/**
 * An open installation holds no password but the platform administrator's
 * (#705): every account it prepares is one a provider signs in, so `onboard`
 * prepares it as `--federated` does and invites it.
 */
const open = editionOf(environment) === 'open';
if (values.quota && !QUOTAS.includes(values.quota)) fail(`Unknown quota "${values.quota}".`);
if (values.status && !STATUSES.includes(values.status)) fail(`Unknown status "${values.status}".`);
const locale = values.locale ?? 'pt_BR';
if (!LOCALES.includes(locale)) fail(`"${locale}" is not one of ${LOCALES.join(', ')}.`);

// ---- The environment ---------------------------------------------------------

const stackName = stackIdOf(environment, 'Identity');
const cloudFormation = new CloudFormationClient({});
const described = await cloudFormation.send(new DescribeStacksCommand({ StackName: stackName }));
const outputs = Object.fromEntries(
  (described.Stacks?.[0]?.Outputs ?? []).map((output) => [output.OutputKey, output.OutputValue]),
);
const userPoolId = outputs['UserPoolId'] ?? fail(`${stackName} has no UserPoolId output.`);
const clientId = outputs['WebClientId'] ?? fail(`${stackName} has no WebClientId output.`);
/** What a stack answers, for the hosts of an installation on the default endpoints of AWS. */
const outputOf = async (stack: string, key: string): Promise<string> => {
  const found = await cloudFormation.send(
    new DescribeStacksCommand({ StackName: stackIdOf(environment, stack) }),
  );
  return (
    found.Stacks?.[0]?.Outputs?.find((output) => output.OutputKey === key)?.OutputValue ??
    fail(`${stack} has no ${key} output.`)
  );
};
const zone = declared.hostedZoneName;
const apiOrigin = `https://${zone ? `api.${zone}` : await outputOf('Api', 'ApiHost')}`;
const siteOrigin = `https://${zone ?? (await outputOf('Frontend', 'SiteHost'))}`;
const api = new ProductApi(apiOrigin);
const cognito = new CognitoIdentityProviderClient({});

/**
 * The first account of an empty pool is the platform administrator, the one
 * account of an open installation that keeps a password, and it is made as
 * everywhere else. Every other account of an open installation is prepared
 * for a provider and invited.
 */
const poolHasAdmin =
  (
    await cognito.send(
      new ListUsersInGroupCommand({
        UserPoolId: userPoolId,
        GroupName: 'platform-admin',
        Limit: 1,
      }),
    )
  ).Users?.length !== 0;
const invites = open && poolHasAdmin;
if (invites && values['set-password']) {
  fail(
    `${environment} is the open edition, where nobody but the platform administrator has a password: drop --set-password.`,
  );
}
const federated = values.federated || invites;

say(`\nEnvironment ${environment}: ${apiOrigin}, user pool ${userPoolId}`);

async function signIn(username: string, password: string): Promise<string> {
  const auth = await cognito.send(
    new AdminInitiateAuthCommand({
      UserPoolId: userPoolId,
      ClientId: clientId,
      AuthFlow: 'ADMIN_USER_PASSWORD_AUTH',
      AuthParameters: { USERNAME: username, PASSWORD: password },
    }),
  );
  if (auth.ChallengeName) {
    fail(
      `Cognito answered the challenge ${auth.ChallengeName}. Finish it at ${siteOrigin} and run this again.`,
    );
  }
  return auth.AuthenticationResult?.AccessToken ?? fail('Signing in returned no access token.');
}

// ---- The account in Cognito --------------------------------------------------

const existing: AdminGetUserCommandOutput | null = await cognito
  .send(new AdminGetUserCommand({ UserPoolId: userPoolId, Username: email }))
  .catch((error: { name?: string }) => {
    if (error.name === 'UserNotFoundException') return null;
    throw error;
  });

/**
 * An account that never set a password is one nobody holds: it came out of an
 * invitation and stopped there. Taking it over is how a run finishes what an
 * invitation started. An account in any other state belongs to a person, and
 * the only way in is the password that person has.
 *
 * **A run interrupted between here and the hand-over is not one of the two.**
 * It leaves the account signed in on a working password this command generated
 * and then forgot, and Cognito calls that `CONFIRMED`, which is what it calls
 * a person too. There is no state to read them apart by, so the way back is to
 * put the account where the invitation would have: a temporary password set
 * from outside, `aws cognito-idp admin-set-user-password --no-permanent`, and
 * then run this again.
 */
const unclaimed = ['FORCE_CHANGE_PASSWORD', 'RESET_REQUIRED'];
const claimed = existing !== null && !unclaimed.includes(existing.UserStatus ?? '');
// A federated account is handed over by the provider, on its first sign-in.
const handOver = !values['set-password'] && !federated && !claimed;
let password: string;

if (claimed) {
  say(`${email} already exists.`);
  password = await askSecret(`password for ${email}`);
} else {
  if (!existing) {
    const attributes = [
      { Name: 'email', Value: email },
      { Name: 'email_verified', Value: 'true' },
      { Name: 'locale', Value: locale },
      ...(values.name ? [{ Name: 'name', Value: values.name }] : []),
    ];
    await cognito.send(
      new AdminCreateUserCommand({
        UserPoolId: userPoolId,
        Username: email,
        MessageAction: 'SUPPRESS',
        UserAttributes: attributes,
      }),
    );
  }
  password = values['set-password']
    ? await askSecret(`new password for ${email}`)
    : workingPassword();
  await cognito.send(
    new AdminSetUserPasswordCommand({
      UserPoolId: userPoolId,
      Username: email,
      Password: password,
      Permanent: true,
    }),
  );
  say(`${email} is ready.`);
}

// ---- Who authorizes ----------------------------------------------------------

const groups = await cognito.send(
  new AdminListGroupsForUserCommand({ UserPoolId: userPoolId, Username: email }),
);
let isAdmin = (groups.Groups ?? []).some((group) => group.GroupName === 'platform-admin');
if (!isAdmin) {
  const members = await cognito.send(
    new ListUsersInGroupCommand({ UserPoolId: userPoolId, GroupName: 'platform-admin', Limit: 1 }),
  );
  if ((members.Users ?? []).length === 0) {
    await cognito.send(
      new AdminAddUserToGroupCommand({
        UserPoolId: userPoolId,
        Username: email,
        GroupName: 'platform-admin',
      }),
    );
    isAdmin = true;
    say(`${email} is the first account of this pool, so it operates the platform.`);
  }
}

// ---- The subscription --------------------------------------------------------

// A platform admin holds no subscription (INV-12), so the section is skipped
// for the first account of a pool and for any account already in the group.
let status: string | null = null;
let platformToken: string | null = null;
if (!isAdmin) {
  const quota = values.quota ?? (await choose('storage quota', QUOTAS, '1GB'));
  status = values.status ?? (await choose('subscription status', STATUSES, 'active'));

  interface Session {
    user: { isPlatformAdmin: boolean };
    subscriptions: Array<{ subscriptionId: string; isOwner: boolean }>;
  }

  const token = await signIn(email, password);
  const session = await api.call<Session>('GET', '/access/session', token);

  // The account is not an admin, so somebody who is approves its subscription.
  const adminEmail = await ask('e-mail of a platform admin');
  const adminToken = await signIn(adminEmail, await askSecret(`password for ${adminEmail}`));
  const adminSession = await api.call<Session>('GET', '/access/session', adminToken);
  if (!adminSession.user.isPlatformAdmin) fail(`${adminEmail} is not a platform admin.`);
  platformToken = adminToken;

  // A subscription this account already holds is reused: asking twice would
  // leave two in the queue, and only one would ever be entered.
  const owned = session.subscriptions.find((link) => link.isOwner);
  const subscriptionId =
    owned?.subscriptionId ??
    (
      await api.call<{ subscriptionId: string }>('POST', '/access/subscriptions', token, {
        type: 'individual',
        quota,
      })
    ).subscriptionId;

  // The status is set through the administrative override (RN-SUB-018), which is
  // what lets it be any of the six, a status the transition machine would refuse
  // included; setting the status it already has, as a storage of the
  // enterprise subscription is born active, changes nothing.
  await api.call('PUT', `/access/platform/subscriptions/${subscriptionId}/status`, adminToken, {
    status,
  });
  // The quota alone: the type is the one asked for, or `enterprise` for a
  // storage, which no plan moves a subscription out of (#707, RN-SUB-032).
  await api.call('PATCH', `/access/platform/subscriptions/${subscriptionId}/plan`, adminToken, {
    quota,
  });
  say(`Subscription ${subscriptionId}: ${status}, ${quota}.`);
}

// ---- Handing the account over ------------------------------------------------

if (handOver) {
  /**
   * An invitation goes only to an account that never set a password, so a
   * temporary one moves it into that state, and the send mints another for the
   * message itself. The one set here dies the moment the message leaves.
   */
  const temporary = workingPassword();
  await cognito.send(
    new AdminSetUserPasswordCommand({
      UserPoolId: userPoolId,
      Username: email,
      Password: temporary,
      Permanent: false,
    }),
  );
  const sent = await cognito
    .send(
      new AdminCreateUserCommand({
        UserPoolId: userPoolId,
        Username: email,
        MessageAction: 'RESEND',
      }),
    )
    .then(() => true)
    .catch(() => false);
  say(
    sent
      ? `An invitation with a provisional password was sent to ${email}.`
      : `The pool did not send the invitation. Hand this provisional password over by another route: ${temporary}`,
  );
}

if (invites && platformToken !== null) {
  // The core writes and sends it, in the person's language, and records it,
  // so `pnpm tools accounts` finds an invitation nobody accepted (#705).
  await api.call('POST', '/access/platform/invitations', platformToken, { email, locale });
  say(
    `An invitation was sent to ${email}: a subscription waits, and they sign in with the Google or Microsoft account of that address.\n` +
      'It holds for 7 days, the window of `pnpm tools accounts`, which removes an invitation nobody accepted.',
  );
} else if (federated) {
  say(
    `No invitation was sent: ${email} signs in through the organization's identity provider, and its first sign-in links that identity to this account.`,
  );
}
say(`\n${email}${isAdmin ? ' (platform admin)' : ''} can sign in at ${siteOrigin}.`);
if (status !== null && !OPERATIONAL.includes(status)) {
  say(`Its subscription is ${status}, which grants no operational access to anyone.`);
}
prompts.close();
