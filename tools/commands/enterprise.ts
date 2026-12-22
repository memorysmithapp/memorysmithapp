/**
 * The enterprise subscription of an organization's installation (#707): what
 * it is, its members and their storages, and what the platform administrator
 * does to them.
 *
 *   pnpm tools enterprise --environment acme
 *   pnpm tools enterprise --environment acme --open
 *   pnpm tools enterprise --environment acme --members
 *   pnpm tools enterprise --environment acme --migrate [--apply]
 *   pnpm tools enterprise --environment acme --suspend | --reactivate
 *   pnpm tools enterprise --environment acme --member ana@example.com --suspend | --reactivate | --quota 2GB
 *   pnpm tools enterprise --environment acme --remove ana@example.com
 *
 * With no flag it shows the enterprise subscription, or says it is not open.
 * `--migrate` lists what it would link, writing nothing, and the subscriptions
 * of platform administrators it leaves out, to cancel by hand; `--apply` links
 * them. `--suspend` and `--reactivate` act on the whole organization, and with
 * `--member` on that member's storage alone, as `--quota` does.
 *
 * `--remove` is for an installation whose accounts are its own, with a
 * password (`SIGN_IN=password`): it takes the member away, which keeps their
 * storage (INV-11), and deletes their account. Through the organization's
 * provider leaving is the provider's act, and it is refused.
 *
 * It signs in as the platform administrator and goes through the routes of the
 * platform, so every change is the domain's and its trail's, never a write
 * into a table. An installation of the open edition has no enterprise
 * subscription and refuses it.
 */

import {
  AdminDeleteUserCommand,
  AdminGetUserCommand,
} from '@aws-sdk/client-cognito-identity-provider';
import { parseArgs } from 'node:util';
import { editionOf } from './lib/environments.js';
import {
  ENTERPRISE_SUBSCRIPTION_ID,
  enterpriseAction,
  enterpriseLines,
  memberChangeRequest,
  memberLines,
  memberNamed,
  migrationLines,
  signsInThroughProvider,
  type EnterpriseMember,
  type EnterpriseMigration,
  type EnterpriseView,
} from './lib/enterprise.js';
import { adminSession, fail, platformEnvironment, Prompts, say } from './lib/platform.js';
import { isNotFound } from './lib/product-api.js';

const { values } = parseArgs({
  options: {
    environment: { type: 'string', default: 'staging' },
    open: { type: 'boolean' },
    members: { type: 'boolean' },
    migrate: { type: 'boolean' },
    apply: { type: 'boolean' },
    suspend: { type: 'boolean' },
    reactivate: { type: 'boolean' },
    member: { type: 'string' },
    quota: { type: 'string' },
    remove: { type: 'string' },
  },
});

const read = enterpriseAction(values);
if (!read.ok) fail(read.error);
const action = read.value;

// Read before anything reaches AWS: the variables of the delivery say both.
if (editionOf(values.environment) === 'open') {
  fail(`${values.environment} is of the open edition, which keeps no enterprise subscription.`);
}
if (action.kind === 'remove' && signsInThroughProvider(process.env)) {
  fail(
    `${values.environment} signs in through the organization's provider: a person leaves by being removed there, and loses MemorySmith with it. Nothing was done.`,
  );
}

const environment = await platformEnvironment(values.environment);
say(`\nEnvironment ${environment.name}: ${environment.apiOrigin}`);
const prompts = new Prompts();
const token = await adminSession(environment, prompts);
prompts.close();

const api = <T = unknown>(method: string, path: string, body?: unknown): Promise<T> =>
  environment.api.call<T>(method, path, token, body);

async function describe(): Promise<EnterpriseView | null> {
  return api<EnterpriseView>('GET', '/access/platform/enterprise').catch((error: unknown) => {
    if (isNotFound(error)) return null;
    throw error;
  });
}

async function members(): Promise<EnterpriseMember[]> {
  return (await api<{ members: EnterpriseMember[] }>('GET', '/access/platform/enterprise/members'))
    .members;
}

async function memberOf(email: string): Promise<EnterpriseMember> {
  const found = memberNamed(await members(), email);
  if (!found.ok) fail(found.error);
  return found.value;
}

switch (action.kind) {
  case 'show':
    say(enterpriseLines(await describe()).join('\n'));
    break;

  case 'open':
    say(
      enterpriseLines(await api<EnterpriseView>('PUT', '/access/platform/enterprise')).join('\n'),
    );
    break;

  case 'members':
    say(memberLines(await members()).join('\n'));
    break;

  case 'migrate': {
    const migration = await api<EnterpriseMigration>(
      'POST',
      '/access/platform/enterprise/migrate',
      {
        apply: action.apply,
      },
    );
    say(migrationLines(migration, action.apply).join('\n'));
    break;
  }

  case 'suspend':
  case 'reactivate': {
    if ((await describe()) === null) fail(enterpriseLines(null).join('\n'));
    await api(
      'POST',
      `/access/platform/subscriptions/${ENTERPRISE_SUBSCRIPTION_ID}/${action.kind}`,
      action.kind === 'reactivate' ? { status: 'active' } : undefined,
    );
    say(
      action.kind === 'suspend'
        ? 'The enterprise subscription was suspended: no member reaches their storage, in MemorySmith or through an assistant, until it is reactivated.'
        : 'The enterprise subscription was reactivated: every member reaches their storage again.',
    );
    say(enterpriseLines(await describe()).join('\n'));
    break;
  }

  case 'member': {
    const member = await memberOf(action.email);
    const request = memberChangeRequest(member.storageId, action.change);
    await api(request.method, request.path, request.body);
    say(`The storage of ${member.email} was changed.`);
    say(
      memberLines([await memberOf(action.email)])
        .slice(1)
        .join('\n'),
    );
    break;
  }

  case 'remove': {
    const member = await memberOf(action.email);
    // Taken away first, so a run cut short leaves no account that still
    // reaches its storage; a member already taken away is not asked again.
    if (member.removedAt === null) {
      await api(
        'DELETE',
        `/access/platform/enterprise/members/${encodeURIComponent(member.userId)}`,
      );
    }
    const account = await environment.cognito
      .send(new AdminGetUserCommand({ UserPoolId: environment.userPoolId, Username: member.email }))
      .catch((error: { name?: string }) => {
        if (error.name === 'UserNotFoundException') return null;
        throw error;
      });
    if (account) {
      await environment.cognito.send(
        new AdminDeleteUserCommand({
          UserPoolId: environment.userPoolId,
          Username: account.Username ?? member.email,
        }),
      );
    }
    say(
      `${member.email} was taken away and their account deleted; their storage ${member.storageId} is kept, and the shares it gave reach nothing while it grants no access.`,
    );
    break;
  }
}
