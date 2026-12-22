/**
 * The reports of `pnpm tools report`: what the account costs, and who uses an
 * environment (#580, #704). Everything here is pure: `report.ts` reads AWS,
 * through `cost-explorer.ts` for the costs, and hands these functions plain
 * records, so what a report says is tested without AWS.
 *
 * Neither report reads customer content, which the operator of the platform
 * does not reach: the people report counts notebooks by their keys and never
 * reads a name, a payload or a note.
 */

/** The days a connector's refresh token lasts, as Access declares them. */
export const CONNECTOR_REFRESH_TOKEN_DAYS = 30;

const DAY = 86_400_000;

// ---------------------------------------------------------------- months

/** `YYYY-MM` of a date, in UTC. */
export function monthOf(date: Date): string {
  return date.toISOString().slice(0, 7);
}

/** The month before the one `now` falls in: the last one Cost Explorer closed. */
export function lastClosedMonth(now: Date): string {
  return monthOf(new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - 1, 1)));
}

/** Whether a text is a month, `YYYY-MM`. */
export function isMonth(text: string): boolean {
  return /^\d{4}-(0[1-9]|1[0-2])$/.test(text);
}

/** The `count` months that end with `last`, oldest first. */
export function monthsEndingWith(last: string, count: number): string[] {
  const [year, month] = last.split('-').map(Number) as [number, number];
  return Array.from({ length: count }, (_, index) =>
    monthOf(new Date(Date.UTC(year, month - 1 - (count - 1 - index), 1))),
  );
}

/** The first day of a month and of the month after it, as Cost Explorer takes them. */
export function periodOf(first: string, last: string): { Start: string; End: string } {
  const [year, month] = last.split('-').map(Number) as [number, number];
  return { Start: `${first}-01`, End: `${monthOf(new Date(Date.UTC(year, month, 1)))}-01` };
}

// ---------------------------------------------------------------- costs

/** One amount of Cost Explorer: a month, the environment tag and one more key. */
export interface CostAmount {
  readonly month: string;
  /** The value of `app:environment`, empty when the resource carries none. */
  readonly environment: string;
  /** A service, or the value of `app:project`. */
  readonly key: string;
  readonly amount: number;
}

/** The people of a month, to divide the cost of production by. */
export interface MonthPeople {
  readonly accounts: number;
  readonly active: number;
}

export interface EnvironmentCost {
  readonly environment: string;
  readonly total: number;
  readonly services: readonly { readonly name: string; readonly amount: number }[];
  readonly projects: readonly { readonly name: string; readonly amount: number }[];
}

export interface MonthCost {
  readonly month: string;
  readonly estimated: boolean;
  readonly total: number;
  readonly environments: readonly EnvironmentCost[];
  /** Production and the untagged share, which serve the people of production. */
  readonly serving: number;
  /**
   * Whether the month has a cost and every amount of it is untagged: what Cost
   * Explorer shows while the tags are inactive in the account that pays the bill.
   */
  readonly untaggedOnly: boolean;
  readonly people?: MonthPeople;
}

/** The costs of one member account of an organization, month by month. */
export interface AccountCost {
  readonly account: string;
  /** The environment declared for it, or its name in the organization. */
  readonly name: string;
  readonly months: readonly MonthCost[];
}

/**
 * Whether an environment serves people, so that its cost per person means
 * something (#704): production, or an installation of somebody else. Staging's
 * people are the maintainers and the accounts of the functional suite, and its
 * cost follows the deliveries and the test runs, not them.
 */
export function servesPeople(environment: string): boolean {
  return environment !== 'staging';
}

/** A value of a tag as Cost Explorer groups it, `app:environment$staging`, without its key. */
export function tagValue(group: string): string {
  const at = group.indexOf('$');
  return at === -1 ? group : group.slice(at + 1);
}

const ENVIRONMENT_ORDER = ['staging', 'production', ''];

/** Gathers the amounts of the account into months, environments, services and projects. */
export function costsByMonth(input: {
  readonly months: readonly string[];
  readonly estimated: ReadonlySet<string>;
  readonly services: readonly CostAmount[];
  readonly projects: readonly CostAmount[];
  readonly people?: ReadonlyMap<string, MonthPeople>;
}): MonthCost[] {
  return input.months.map((month) => {
    const services = input.services.filter((amount) => amount.month === month);
    const projects = input.projects.filter((amount) => amount.month === month);
    const names = [...new Set(services.map((amount) => amount.environment))].sort(
      (a, b) => rank(a) - rank(b) || a.localeCompare(b),
    );
    const environments = names.map((environment): EnvironmentCost => {
      const of = (amounts: readonly CostAmount[]) =>
        amounts
          .filter((amount) => amount.environment === environment)
          .map((amount) => ({ name: amount.key, amount: amount.amount }))
          .sort((a, b) => b.amount - a.amount);
      const ofServices = of(services);
      return {
        environment,
        total: sum(ofServices.map((service) => service.amount)),
        services: ofServices,
        projects: of(projects).filter((project) => project.name !== ''),
      };
    });
    const total = sum(environments.map((environment) => environment.total));
    const serving = sum(
      environments
        .filter((environment) => environment.environment !== 'staging')
        .map((environment) => environment.total),
    );
    const people = input.people?.get(month);
    return {
      month,
      estimated: input.estimated.has(month),
      total,
      environments,
      serving,
      untaggedOnly:
        environments.length > 0 &&
        environments.every((environment) => environment.environment === '') &&
        Math.abs(total) >= 0.005,
      ...(people ? { people } : {}),
    };
  });
}

function rank(environment: string): number {
  const at = ENVIRONMENT_ORDER.indexOf(environment);
  return at === -1 ? ENVIRONMENT_ORDER.length - 1 : at;
}

function sum(values: readonly number[]): number {
  return values.reduce((total, value) => total + value, 0);
}

/**
 * An amount in dollars: two decimals, and four for one that is not zero but
 * rounds to it, so the cost of something nearly free still shows.
 */
export function usd(amount: number): string {
  if (amount !== 0 && Math.abs(amount) < 0.005) return amount.toFixed(4);
  return amount.toFixed(2);
}

function percent(part: number, whole: number): string {
  return whole > 0 ? `${Math.round((part / whole) * 100)}%` : '';
}

/**
 * The costs as a person reads them in a terminal: of the account of the
 * credentials, or, given `accounts`, of each member account of the
 * organization whose management account the credentials are of (#704).
 */
export function costLines(input: {
  readonly account: string;
  readonly requests: number;
  readonly months?: readonly MonthCost[];
  readonly accounts?: readonly AccountCost[];
  readonly peopleOf?: string;
}): string[] {
  const cost = `in US$, from Cost Explorer (${input.requests} requests, US$ ${(input.requests * 0.01).toFixed(2)}).`;
  const lines = [
    input.accounts
      ? `Costs of the organization of management account ${input.account}, by member account, ${cost}`
      : `Costs of account ${input.account}, ${cost}`,
  ];
  const peopleOf = input.peopleOf ?? 'production';
  const perPerson = servesPeople(peopleOf);
  if (!perPerson) {
    lines.push(
      `${peopleOf} serves no people of its own: its cost follows the deliveries and the test runs, ` +
        'so there is no cost per person.',
    );
  }
  const heading = (month: { month: string; estimated: boolean }): string =>
    `${month.month}${month.estimated ? ' (estimate, still open)' : ' (closed)'}`;

  if (!input.accounts) {
    for (const month of input.months ?? []) {
      lines.push('', row(heading(month), month.total));
      lines.push(...monthLines(month, '  ', perPerson ? peopleOf : undefined));
    }
    return lines;
  }

  const accounts = input.accounts;
  for (const [at, name] of (accounts[0]?.months ?? []).map(
    (month, at) => [at, month.month] as const,
  )) {
    const ofAccounts = accounts.map((account) => ({ account, month: account.months[at]! }));
    const total = sum(ofAccounts.map(({ month }) => month.total));
    lines.push('');
    lines.push(
      row(
        heading({ month: name, estimated: ofAccounts.some(({ month }) => month.estimated) }),
        total,
      ),
    );
    for (const { account, month } of ofAccounts) {
      lines.push(
        row(
          `  ${account.name === account.account ? account.name : `${account.name} (${account.account})`}`,
          month.total,
          percent(month.total, total),
        ),
      );
      lines.push(...monthLines(month, '    ', perPerson ? peopleOf : undefined));
    }
  }
  return lines;
}

/** The environments of a month, its notice of inactive tags and its cost per person. */
function monthLines(month: MonthCost, indent: string, peopleOf: string | undefined): string[] {
  const lines: string[] = [];
  for (const environment of month.environments) {
    lines.push(
      row(
        `${indent}${environment.environment || 'untagged'}`,
        environment.total,
        percent(environment.total, month.total),
      ),
    );
    if (environment.projects.length > 1) {
      for (const project of environment.projects) {
        lines.push(row(`${indent}  project ${project.name}`, project.amount));
      }
    }
    for (const service of environment.services) {
      if (Math.abs(service.amount) >= 0.005)
        lines.push(row(`${indent}  ${service.name}`, service.amount));
    }
  }
  if (month.untaggedOnly) {
    lines.push(
      `${indent}Every amount is untagged: the tags app:environment and app:project are inactive in the`,
      `${indent}account that pays the bill (pnpm -C memorysmithapp-infra activate-cost-tags, run there).`,
    );
  }
  if (month.people && peopleOf) {
    const { accounts, active } = month.people;
    lines.push(
      `${indent}Per person of ${peopleOf}: production and untagged, ${usd(month.serving)}, ` +
        `over ${accounts} accounts ${accounts ? usd(month.serving / accounts) : '-'}, ` +
        `over ${active} active ${active ? usd(month.serving / active) : '-'}.`,
    );
  }
  return lines;
}

function row(label: string, amount: number, note = ''): string {
  return `${label.padEnd(44)} ${usd(amount).padStart(9)}${note ? `  ${note.padStart(4)}` : ''}`;
}

// ---------------------------------------------------------------- people

export interface AccountRecord {
  readonly userId: string;
  readonly email: string;
  readonly name?: string;
  readonly created: string;
  readonly modified: string;
  /** The status of the pool: FORCE_CHANGE_PASSWORD never replaced its temporary password. */
  readonly status: string;
  readonly enabled: boolean;
}

export interface SubscriptionRecord {
  readonly subscriptionId: string;
  readonly ownerId: string;
  readonly status: string;
  readonly quota: string;
  readonly type?: string;
  /** The enterprise subscription a member's storage belongs to (#707). */
  readonly enterpriseId?: string;
}

export interface ConnectorRecord {
  readonly subscriptionId: string;
  readonly expiresAt: string;
  readonly clientName: string;
}

export interface AuthoredEvent {
  readonly userId: string;
  readonly at: string;
  readonly type: string;
  /** The agent's client name, absent when the person wrote through the web. */
  readonly agent?: string;
}

export interface PersonRow {
  readonly email: string;
  readonly name?: string;
  readonly created: string;
  readonly passwordReplaced: boolean;
  /** Replaced the temporary password, wrote, or connected an assistant (#737). */
  readonly signedIn: boolean;
  readonly modified: string;
  /** The latest authored event or connector refresh, empty when there is none. */
  readonly lastActivity: string;
  readonly writes: number;
  readonly through: readonly string[];
  /** What the account owns: a subscription, or on the enterprise edition the storage of a member (#707). */
  readonly subscription?: {
    readonly status: string;
    readonly quota: string;
    readonly storage?: boolean;
  };
  readonly notebooks: number;
  readonly sharedWithThem: number;
}

export interface PeopleTotals {
  readonly accounts: number;
  readonly neverSignedIn: number;
  /** Subscriptions, the storages of members aside. */
  readonly subscriptions: number;
  /** The storages of the members of the enterprise subscription (#707). */
  readonly storages: number;
  /** The enterprise subscription, which no account owns, and how many storages it holds. */
  readonly enterprise?: {
    readonly subscriptionId: string;
    readonly status: string;
    readonly members: number;
  };
  readonly notebooks: number;
  readonly active7: number;
  readonly active30: number;
  readonly writes: number;
}

/** The event a subscription's request leaves, which is no writing of the person's. */
const REQUEST = 'SubscriptionRequested';

/** When a connector last refreshed its token: its expiry, less the life of a token. */
export function refreshedAt(expiresAt: string): string {
  return new Date(Date.parse(expiresAt) - CONNECTOR_REFRESH_TOKEN_DAYS * DAY).toISOString();
}

/** One row per account of the pool: sorted by writes, then the silent, then who never signed in. */
export function peopleRows(input: {
  readonly accounts: readonly AccountRecord[];
  readonly subscriptions: readonly SubscriptionRecord[];
  /** The subscription of each notebook, one entry per notebook. */
  readonly notebooks: readonly string[];
  /** The account each accepted share reached, one entry per share. */
  readonly shares: readonly string[];
  readonly connectors: readonly ConnectorRecord[];
  readonly events: readonly AuthoredEvent[];
}): PersonRow[] {
  const owned = new Map(input.subscriptions.map((sub) => [sub.ownerId, sub]));
  const notebooks = countOf(input.notebooks);
  const shares = countOf(input.shares);
  const byAuthor = new Map<string, AuthoredEvent[]>();
  for (const event of input.events) {
    byAuthor.set(event.userId, [...(byAuthor.get(event.userId) ?? []), event]);
  }

  const rows = input.accounts.map((account): PersonRow => {
    const subscription = owned.get(account.userId);
    const connectors = subscription
      ? input.connectors.filter(
          (connector) => connector.subscriptionId === subscription.subscriptionId,
        )
      : [];
    const events = byAuthor.get(account.userId) ?? [];
    const writing = events.filter((event) => event.type !== REQUEST);
    const passwordReplaced = account.status !== 'FORCE_CHANGE_PASSWORD';
    // A person who signs in through the organization's provider never replaces
    // the temporary password of the account the provider is linked to (#737):
    // having written, or connected an assistant, says they signed in.
    const signedIn = passwordReplaced || writing.length > 0 || connectors.length > 0;
    const lastActivity = signedIn
      ? latest([
          ...events.map((event) => event.at),
          ...connectors.map((connector) => refreshedAt(connector.expiresAt)),
        ])
      : '';
    const through = [
      ...new Set([
        ...writing.map((event) => event.agent ?? 'web'),
        ...connectors.map((connector) => connector.clientName),
      ]),
    ].sort((a, b) => Number(a === 'web') - Number(b === 'web') || a.localeCompare(b));
    return {
      email: account.email,
      ...(account.name && account.name !== account.email ? { name: account.name } : {}),
      created: account.created,
      passwordReplaced,
      signedIn,
      modified: account.modified,
      lastActivity,
      writes: writing.length,
      through,
      ...(subscription
        ? {
            subscription: {
              status: subscription.status,
              quota: subscription.quota,
              ...(subscription.enterpriseId ? { storage: true } : {}),
            },
          }
        : {}),
      notebooks: subscription ? (notebooks.get(subscription.subscriptionId) ?? 0) : 0,
      sharedWithThem: shares.get(account.userId) ?? 0,
    };
  });

  const group = (row: PersonRow): number => (row.writes > 0 ? 0 : row.signedIn ? 1 : 2);
  return rows.sort(
    (a, b) =>
      group(a) - group(b) ||
      b.writes - a.writes ||
      b.created.localeCompare(a.created) ||
      a.email.localeCompare(b.email),
  );
}

/** Whether an account wrote, or its connector refreshed, from `since` on and before `until`. */
export function activeBetween(
  userId: string,
  input: {
    readonly subscriptions: readonly SubscriptionRecord[];
    readonly connectors: readonly ConnectorRecord[];
    readonly events: readonly AuthoredEvent[];
  },
  since: string,
  until: string,
): boolean {
  const within = (at: string): boolean => at >= since && at < until;
  if (input.events.some((e) => e.userId === userId && e.type !== REQUEST && within(e.at))) {
    return true;
  }
  const owned = input.subscriptions.find((sub) => sub.ownerId === userId);
  return Boolean(
    owned &&
    input.connectors.some(
      (c) => c.subscriptionId === owned.subscriptionId && within(refreshedAt(c.expiresAt)),
    ),
  );
}

/** The totals of the people report, at `now`. */
export function peopleTotals(
  rows: readonly PersonRow[],
  input: Parameters<typeof activeBetween>[1] & {
    readonly accounts: readonly AccountRecord[];
    readonly notebooks: readonly string[];
  },
  now: Date,
): PeopleTotals {
  const until = new Date(now.getTime() + DAY).toISOString();
  const activeSince = (days: number): number =>
    input.accounts.filter((account) =>
      activeBetween(
        account.userId,
        input,
        new Date(now.getTime() - days * DAY).toISOString(),
        until,
      ),
    ).length;
  const storages = input.subscriptions.filter((sub) => sub.enterpriseId);
  const enterprise = input.subscriptions.find(
    (sub) => sub.type === 'enterprise' && !sub.enterpriseId,
  );
  return {
    accounts: rows.length,
    neverSignedIn: rows.filter((row) => !row.signedIn).length,
    subscriptions: input.subscriptions.length - storages.length,
    storages: storages.length,
    ...(enterprise
      ? {
          enterprise: {
            subscriptionId: enterprise.subscriptionId,
            status: enterprise.status,
            members: storages.filter((sub) => sub.enterpriseId === enterprise.subscriptionId)
              .length,
          },
        }
      : {}),
    notebooks: input.notebooks.length,
    active7: activeSince(7),
    active30: activeSince(30),
    writes: sum(rows.map((row) => row.writes)),
  };
}

/** The accounts that existed by the end of a month, and those active in it. */
export function peopleOfMonth(
  month: string,
  input: Parameters<typeof activeBetween>[1] & { readonly accounts: readonly AccountRecord[] },
): MonthPeople {
  const { Start, End } = periodOf(month, month);
  return {
    accounts: input.accounts.filter((account) => account.created < End).length,
    active: input.accounts.filter((account) => activeBetween(account.userId, input, Start, End))
      .length,
  };
}

function countOf(values: readonly string[]): Map<string, number> {
  const counts = new Map<string, number>();
  for (const value of values) counts.set(value, (counts.get(value) ?? 0) + 1);
  return counts;
}

function latest(dates: readonly string[]): string {
  return dates.reduce((last, date) => (date > last ? date : last), '');
}

const day = (iso: string): string => (iso ? iso.slice(0, 10) : '-');

/** The people as a person reads them in a terminal. */
export function peopleLines(input: {
  readonly environment: string;
  readonly rows: readonly PersonRow[];
  readonly totals: PeopleTotals;
}): string[] {
  const header = [
    '#',
    'Account',
    'Created',
    'Password',
    'Changed',
    'Last activity',
    'Writes',
    'Subscription',
    'Notebooks',
    'Shared',
    'Through',
  ];
  const cells = input.rows.map((row, index) => [
    String(index + 1),
    row.name ? `${row.name} <${row.email}>` : row.email,
    day(row.created),
    row.passwordReplaced ? 'replaced' : 'never',
    day(row.modified),
    day(row.lastActivity),
    String(row.writes),
    row.subscription
      ? `${row.subscription.storage ? 'storage ' : ''}${row.subscription.status} ${row.subscription.quota}`
      : '-',
    String(row.notebooks),
    String(row.sharedWithThem),
    row.through.join(', ') || '-',
  ]);
  const widths = header.map((title, column) =>
    Math.max(title.length, ...cells.map((cell) => cell[column]!.length)),
  );
  const numeric = new Set([0, 6, 8, 9]);
  const line = (cell: readonly string[]): string =>
    cell
      .map((text, column) =>
        column === cell.length - 1
          ? text
          : numeric.has(column)
            ? text.padStart(widths[column]!)
            : text.padEnd(widths[column]!),
      )
      .join('  ');
  const { totals } = input;
  const enterprise = totals.enterprise
    ? [
        `Enterprise subscription ${totals.enterprise.subscriptionId}: ${totals.enterprise.status}, ` +
          `${totals.enterprise.members} member storage(s); a member's row shows their storage.`,
        '',
      ]
    : [];
  return [
    `Accounts of ${input.environment} and their subscriptions, sorted by writes; dates in UTC.`,
    '',
    ...enterprise,
    line(header),
    ...cells.map(line),
    '',
    `${totals.accounts} accounts, ${totals.neverSignedIn} never signed in; ` +
      `${totals.subscriptions} subscriptions${totals.storages > 0 ? `, ${totals.storages} storages of members` : ''}, ` +
      `${totals.notebooks} notebooks, ${totals.writes} writes; ` +
      `active in 7 days ${totals.active7}, in 30 days ${totals.active30}.`,
    '',
    'Writes are the events of the audit trail a person authored, the request of a subscription aside.',
    'Last activity is the latest of those and of a connector refreshing its token: reads are not',
    'recorded, so a person who only reads shows an older date. "Changed" is the last change to the',
    'account in the pool, a new password included; the pool keeps no date of the password alone.',
    'Who signs in through the provider never replaces a password: having written or connected an',
    'assistant counts as signing in, so a person of the provider who only reads counts as never.',
  ];
}

// ---------------------------------------------------------------- reading only

/**
 * Whether an AWS SDK command only reads. Both reports send only these, and a
 * test pins every command `report.ts` imports to this rule.
 */
export function isReadOnlyCommand(name: string): boolean {
  return /^(Get|List|Describe|Scan|Query)[A-Za-z]*Command$/.test(name);
}
