/**
 * The free subscription of an open installation, and the accounts the
 * platform administrator looks after (#705), as the commands `free`,
 * `subscriptions` and `accounts` read them. Nothing here reaches an
 * environment: the commands do, and hand these functions what they read.
 */

/**
 * The free subscription's identifier, fixed in every installation. A tool
 * never imports the product, so it repeats the literal of
 * `@memorysmithapp/contracts`, and a test pins the two to the same value.
 */
export const FREE_SUBSCRIPTION_ID = '0000000000000000000000FREE';

/** What `GET /access/platform/free` answers. */
export interface FreeView {
  readonly exists: boolean;
  readonly dailyLimit: number | null;
  readonly seatCeiling: number | null;
  readonly seatsTaken: number;
  readonly waiting: number;
}

/** A person holding a seat, as `GET /access/platform/free/people` lists them. */
export interface FreePerson {
  readonly userId: string;
  readonly joinedAt: string;
  readonly lastActiveOn: string | null;
}

/** A subscription of the platform queue, as `GET /access/platform/subscriptions` lists it. */
export interface QueuedSubscription {
  readonly subscriptionId: string;
  readonly ownerEmail: string;
  readonly status: string;
  readonly type: string;
  readonly quota: string;
  readonly requestedAt: string;
  readonly memberCount: number;
}

/** An account of the pool, as `ListUsers` answers it, reduced to what the job reads. */
export interface PoolUser {
  readonly username: string;
  readonly sub: string;
  readonly email: string;
  readonly status: string;
  readonly createdAt: Date;
}

const DAY = 24 * 60 * 60 * 1000;

/**
 * A limit of the free subscription as typed: a whole number of at least one,
 * or `none`, which clears it, meaning no limit.
 */
export function parseLimit(
  raw: string,
  flag: string,
): { ok: true; value: number | null } | { ok: false; error: string } {
  const text = raw.trim().toLowerCase();
  if (text === 'none') return { ok: true, value: null };
  if (!/^\d+$/.test(text) || Number(text) < 1) {
    return { ok: false, error: `${flag} takes a whole number of at least 1, or none.` };
  }
  return { ok: true, value: Number(text) };
}

/** A window in days, as typed: a whole number of at least one. */
export function parseDays(
  raw: string,
  flag: string,
): { ok: true; value: number } | { ok: false; error: string } {
  if (!/^\d+$/.test(raw.trim()) || Number(raw) < 1) {
    return { ok: false, error: `${flag} takes a whole number of days, at least 1.` };
  }
  return { ok: true, value: Number(raw) };
}

/** What the free subscription is, as a person reads it. */
export function freeLines(view: FreeView): string[] {
  if (!view.exists) {
    return [
      'This installation has no free subscription yet.',
      'Set a limit (--daily-limit, --seats) to create it; none means no limit.',
    ];
  }
  const limit = (value: number | null): string => (value === null ? 'no limit' : String(value));
  return [
    `Free subscription ${FREE_SUBSCRIPTION_ID}`,
    `  daily limit of requests per person: ${limit(view.dailyLimit)}`,
    `  ceiling of seats: ${limit(view.seatCeiling)}`,
    `  seats taken: ${view.seatsTaken}`,
    `  people waiting for a seat: ${view.waiting}`,
  ];
}

/** The requests waiting for the platform administrator, one line each. */
export function queueLines(queue: readonly QueuedSubscription[]): string[] {
  if (queue.length === 0) return ['No request is waiting.'];
  return [
    `${queue.length} request(s) waiting:`,
    ...queue.map(
      (entry) =>
        `  ${entry.subscriptionId}  ${entry.ownerEmail}  ${entry.type} ${entry.quota}  asked ${entry.requestedAt.slice(0, 10)}`,
    ),
  ];
}

/**
 * The request `--approve` names: by its identifier, or by the e-mail of who
 * asked for it, which matches one request at most since a person holds one.
 */
export function requestNamed(
  queue: readonly QueuedSubscription[],
  named: string,
): { ok: true; value: QueuedSubscription } | { ok: false; error: string } {
  const wanted = named.trim();
  const found = queue.filter(
    (entry) =>
      entry.subscriptionId === wanted.toUpperCase() ||
      entry.ownerEmail.toLowerCase() === wanted.toLowerCase(),
  );
  if (found.length === 1 && found[0]) return { ok: true, value: found[0] };
  if (found.length === 0) return { ok: false, error: `No request waiting matches "${wanted}".` };
  return { ok: false, error: `"${wanted}" matches ${found.length} requests: name one by its id.` };
}

/**
 * The accounts that never signed in within the window: created more than
 * `days` ago and still waiting for their first password, which is what an
 * invitation nobody accepted looks like (#705). The platform administrator's
 * accounts are never among them.
 */
export function neverSignedIn(input: {
  readonly users: readonly PoolUser[];
  readonly administrators: ReadonlySet<string>;
  readonly now: Date;
  readonly days: number;
}): PoolUser[] {
  const before = input.now.getTime() - input.days * DAY;
  return input.users.filter(
    (user) =>
      user.status === 'FORCE_CHANGE_PASSWORD' &&
      user.createdAt.getTime() < before &&
      !input.administrators.has(user.username),
  );
}

/**
 * The people of the free subscription with no activity for more than
 * `idleDays`: by the day of their last request, or by the day they took the
 * seat when they made none.
 */
export function idlePeople(input: {
  readonly people: readonly FreePerson[];
  readonly now: Date;
  readonly idleDays: number;
}): FreePerson[] {
  const before = input.now.getTime() - input.idleDays * DAY;
  return input.people.filter((person) => {
    const last = Date.parse(person.lastActiveOn ?? person.joinedAt);
    return Number.isFinite(last) && last < before;
  });
}

/** An invitation the core recorded, as `GET /access/platform/invitations` lists it. */
export interface Invitation {
  readonly email: string;
  readonly userId: string;
  readonly subscriptionId: string;
  readonly invitedAt: string;
}

/** The account of an invitation as the pool holds it, or null when it is gone. */
export interface InvitedAccount {
  readonly username: string;
  /** Whether an identity of a provider is linked to it: the person signed in. */
  readonly linked: boolean;
}

/**
 * What the job does with an invitation:
 * - `accepted`: its person signed in, so only the record goes;
 * - `unaccepted`: nobody signed in within the window, so the account goes,
 *   its subscription cancelled, and then the record;
 * - `gone`: its account no longer exists, so only the record goes;
 * - `waiting`: still within its window, left alone;
 * - `administrator`: an account of the platform administrator, never touched.
 */
export type InvitationVerdict = 'accepted' | 'unaccepted' | 'gone' | 'waiting' | 'administrator';

export function invitationVerdict(input: {
  readonly invitation: Invitation;
  readonly account: InvitedAccount | null;
  readonly administrators: ReadonlySet<string>;
  readonly now: Date;
  readonly days: number;
}): InvitationVerdict {
  const { account } = input;
  if (account === null) return 'gone';
  if (input.administrators.has(account.username)) return 'administrator';
  if (account.linked) return 'accepted';
  const invitedAt = Date.parse(input.invitation.invitedAt);
  const before = input.now.getTime() - input.days * DAY;
  return Number.isFinite(invitedAt) && invitedAt < before ? 'unaccepted' : 'waiting';
}

/** Whether the `identities` attribute of an account names a linked identity. */
export function hasLinkedIdentity(identities: string | undefined): boolean {
  try {
    const parsed: unknown = JSON.parse(identities ?? '[]');
    return Array.isArray(parsed) && parsed.length > 0;
  } catch {
    return false;
  }
}
