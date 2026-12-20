/**
 * The enterprise subscription of an organization's installation and its
 * members (#707), as the command `enterprise` reads them. Nothing here
 * reaches an environment: the command does, and hands these functions what
 * it read.
 */

/**
 * The enterprise subscription's identifier, fixed in every installation. A
 * tool never imports the product, so it repeats the literal of
 * `@memorysmithapp/contracts`, and a test pins the two to the same value.
 */
export const ENTERPRISE_SUBSCRIPTION_ID = '00000000000000000000000ENT';

/** The quotas a member's storage may hold, as the Access service names them. */
export const QUOTAS = ['500MB', '1GB', '2GB'] as const;

/** What `GET /access/platform/enterprise` answers. */
export interface EnterpriseView {
  readonly subscriptionId: string;
  readonly status: string;
  readonly members: number;
}

/** A member and their storage, as `GET /access/platform/enterprise/members` lists them. */
export interface EnterpriseMember {
  readonly userId: string;
  readonly email: string;
  readonly name: string | null;
  readonly storageId: string;
  readonly status: string;
  readonly quota: string;
  readonly joinedAt: string;
  readonly removedAt: string | null;
}

/** What `POST /access/platform/enterprise/migrate` answers. */
export interface EnterpriseMigration {
  readonly linked: ReadonlyArray<{ readonly storageId: string; readonly ownerEmail: string }>;
  readonly platformAdministrators: ReadonlyArray<{
    readonly subscriptionId: string;
    readonly ownerEmail: string;
  }>;
}

/** What one member's storage is changed by. */
export type MemberChange =
  | { readonly kind: 'suspend' }
  | { readonly kind: 'reactivate' }
  | { readonly kind: 'quota'; readonly quota: string };

/** What a run of `enterprise` does, read from its flags. */
export type EnterpriseAction =
  | { readonly kind: 'show' }
  | { readonly kind: 'open' }
  | { readonly kind: 'members' }
  | { readonly kind: 'migrate'; readonly apply: boolean }
  | { readonly kind: 'suspend' }
  | { readonly kind: 'reactivate' }
  | { readonly kind: 'member'; readonly email: string; readonly change: MemberChange }
  | { readonly kind: 'remove'; readonly email: string };

export interface EnterpriseFlags {
  readonly open?: boolean;
  readonly members?: boolean;
  readonly migrate?: boolean;
  readonly apply?: boolean;
  readonly suspend?: boolean;
  readonly reactivate?: boolean;
  readonly member?: string;
  readonly quota?: string;
  readonly remove?: string;
}

type Read<T> = { ok: true; value: T } | { ok: false; error: string };

/**
 * The one thing a run does: the flags name at most one act, and a flag that
 * only qualifies another (`--apply`, `--quota`) is refused without it.
 */
export function enterpriseAction(flags: EnterpriseFlags): Read<EnterpriseAction> {
  const member = flags.member?.trim();
  const removed = flags.remove?.trim();
  if (flags.member !== undefined && !member) return refuse('--member takes an e-mail.');
  if (flags.remove !== undefined && !removed) return refuse('--remove takes an e-mail.');
  if (flags.apply && !flags.migrate) return refuse('--apply goes with --migrate.');
  if (flags.quota !== undefined && !member) return refuse('--quota goes with --member <e-mail>.');
  if (flags.suspend && flags.reactivate) return refuse('--suspend or --reactivate, not both.');

  const whole = flags.suspend || flags.reactivate;
  const acts = [
    flags.open && '--open',
    flags.members && '--members',
    flags.migrate && '--migrate',
    whole && !member && (flags.suspend ? '--suspend' : '--reactivate'),
    member && '--member',
    removed && '--remove',
  ].filter((act): act is string => typeof act === 'string');
  if (acts.length > 1) return refuse(`${acts.join(' and ')}: one at a time.`);

  if (flags.open) return { ok: true, value: { kind: 'open' } };
  if (flags.members) return { ok: true, value: { kind: 'members' } };
  if (flags.migrate) return { ok: true, value: { kind: 'migrate', apply: flags.apply === true } };
  if (removed) return { ok: true, value: { kind: 'remove', email: removed.toLowerCase() } };
  if (member) {
    const email = member.toLowerCase();
    const changes = [flags.suspend, flags.reactivate, flags.quota !== undefined].filter(Boolean);
    if (changes.length !== 1) {
      return refuse('--member <e-mail> takes one of --suspend, --reactivate or --quota <quota>.');
    }
    if (flags.quota !== undefined) {
      const quota = flags.quota.trim().toUpperCase();
      if (!(QUOTAS as readonly string[]).includes(quota)) {
        return refuse(`--quota is one of ${QUOTAS.join(', ')}.`);
      }
      return { ok: true, value: { kind: 'member', email, change: { kind: 'quota', quota } } };
    }
    const kind = flags.suspend ? 'suspend' : 'reactivate';
    return { ok: true, value: { kind: 'member', email, change: { kind } } };
  }
  if (flags.suspend) return { ok: true, value: { kind: 'suspend' } };
  if (flags.reactivate) return { ok: true, value: { kind: 'reactivate' } };
  return { ok: true, value: { kind: 'show' } };
}

function refuse(error: string): { ok: false; error: string } {
  return { ok: false, error };
}

/**
 * The request a change of a member's storage is, through the routes of the
 * platform. A quota is a plan with no type: the type of a storage is
 * `enterprise`, and no plan moves a subscription out of it (RN-SUB-032).
 */
export function memberChangeRequest(
  storageId: string,
  change: MemberChange,
): { method: string; path: string; body?: unknown } {
  const base = `/access/platform/subscriptions/${storageId}`;
  switch (change.kind) {
    case 'suspend':
      return { method: 'POST', path: `${base}/suspend` };
    case 'reactivate':
      return { method: 'POST', path: `${base}/reactivate`, body: { status: 'active' } };
    case 'quota':
      return { method: 'PATCH', path: `${base}/plan`, body: { quota: change.quota } };
  }
}

/**
 * The member an e-mail names, case aside. A person taken away and back holds
 * one item, so an e-mail names one member at most; one still a member is
 * preferred all the same.
 */
export function memberNamed(
  members: readonly EnterpriseMember[],
  email: string,
): Read<EnterpriseMember> {
  const wanted = email.trim().toLowerCase();
  const found = members.filter((member) => member.email.toLowerCase() === wanted);
  const chosen = found.find((member) => member.removedAt === null) ?? found[0];
  return chosen
    ? { ok: true, value: chosen }
    : refuse(`No member of the enterprise subscription is ${wanted}.`);
}

/**
 * Whether the installation signs in through the organization's provider, read
 * from the variables of its delivery: with one, leaving is the provider's act,
 * and `tools` removes no account.
 */
export function signsInThroughProvider(
  variables: Readonly<Record<string, string | undefined>>,
): boolean {
  return ['IDP_NAME', 'IDP_ISSUER', 'IDP_CLIENT_ID'].some((key) => Boolean(variables[key]?.trim()));
}

/** What the enterprise subscription is, as a person reads it; null when it is not open. */
export function enterpriseLines(view: EnterpriseView | null): string[] {
  if (view === null) {
    return [
      'This installation has no enterprise subscription open yet.',
      'The first sign-in through the provider opens it, and so does --open.',
    ];
  }
  return [
    `Enterprise subscription ${view.subscriptionId}`,
    `  status: ${view.status}`,
    `  members: ${view.members}`,
  ];
}

/** The members and their storages, one line each, those taken away last. */
export function memberLines(members: readonly EnterpriseMember[]): string[] {
  if (members.length === 0) return ['Nobody has joined the enterprise subscription yet.'];
  const ordered = [...members].sort(
    (a, b) =>
      Number(a.removedAt !== null) - Number(b.removedAt !== null) || a.email.localeCompare(b.email),
  );
  const current = members.filter((member) => member.removedAt === null).length;
  return [
    `${current} member(s)${current === members.length ? '' : `, ${members.length - current} taken away`}:`,
    ...ordered.map(
      (member) =>
        `  ${member.email}  ${member.name ?? '(no name)'}  storage ${member.storageId}  ${member.status}  ${member.quota}  joined ${member.joinedAt.slice(0, 10)}` +
        (member.removedAt ? `  removed ${member.removedAt.slice(0, 10)}` : ''),
    ),
  ];
}

/** What the migration did, or would do with `apply: false`. */
export function migrationLines(migration: EnterpriseMigration, applied: boolean): string[] {
  const lines = [
    applied
      ? `${migration.linked.length} subscription(s) linked as their owner's storage:`
      : `A dry run, which wrote nothing: ${migration.linked.length} subscription(s) would be linked as their owner's storage:`,
    ...migration.linked.map((each) => `  ${each.storageId}  ${each.ownerEmail}`),
  ];
  if (migration.linked.length === 0) lines.push('  none');
  if (migration.platformAdministrators.length > 0) {
    lines.push(
      `${migration.platformAdministrators.length} subscription(s) of a platform administrator left out, never linked (INV-12).`,
      'Cancel each by hand, with PUT /access/platform/subscriptions/<id>/status {"status":"canceled"}; cancelling deletes nothing (INV-11):',
      ...migration.platformAdministrators.map(
        (each) => `  ${each.subscriptionId}  ${each.ownerEmail}`,
      ),
    );
  }
  if (!applied && migration.linked.length > 0)
    lines.push('Run it again with --apply to link them.');
  return lines;
}
