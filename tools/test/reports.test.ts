/**
 * The reports of `pnpm tools report` (#580, #704): what the accounts cost, and
 * who uses an environment, read from plain records and from a Cost Explorer
 * answered by fixtures, and writing nothing.
 */

import type {
  GetCostAndUsageCommandInput,
  GetCostAndUsageCommandOutput,
} from '@aws-sdk/client-cost-explorer';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  accountName,
  readCosts,
  readsByMemberAccount,
  type CostQuery,
} from '../commands/lib/cost-explorer.js';
import {
  costLines,
  costsByMonth,
  isMonth,
  isReadOnlyCommand,
  lastClosedMonth,
  monthsEndingWith,
  peopleLines,
  peopleOfMonth,
  peopleRows,
  peopleTotals,
  periodOf,
  refreshedAt,
  servesPeople,
  tagValue,
  usd,
  type AccountRecord,
  type CostAmount,
} from '../commands/lib/reports.js';

describe('the months of a report', () => {
  it('takes the last closed month as the one before today', () => {
    expect(lastClosedMonth(new Date('2026-12-03T10:00:00Z'))).toBe('2026-11');
    expect(lastClosedMonth(new Date('2027-01-01T00:00:00Z'))).toBe('2026-12');
  });

  it('counts months back across a year', () => {
    expect(monthsEndingWith('2027-01', 3)).toEqual(['2026-11', '2026-12', '2027-01']);
  });

  it('asks Cost Explorer for the first day of the month after the last', () => {
    expect(periodOf('2026-10', '2026-12')).toEqual({ Start: '2026-10-01', End: '2027-01-01' });
  });

  it('takes only YYYY-MM as a month', () => {
    expect(isMonth('2026-11')).toBe(true);
    expect(isMonth('2026-13')).toBe(false);
    expect(isMonth('2026-11-01')).toBe(false);
  });
});

describe('the costs', () => {
  const services: CostAmount[] = [
    { month: '2026-11', environment: 'staging', key: 'Amazon DynamoDB', amount: 6.5 },
    { month: '2026-11', environment: 'staging', key: 'Amazon S3', amount: 3.04 },
    { month: '2026-11', environment: 'production', key: 'AWS Secrets Manager', amount: 0.4 },
    { month: '2026-11', environment: 'production', key: 'Amazon S3', amount: 0.9308 },
    { month: '2026-11', environment: '', key: 'Tax', amount: 1.88 },
    { month: '2026-11', environment: '', key: 'Amazon Route 53', amount: 2.72 },
  ];
  const projects: CostAmount[] = [
    { month: '2026-11', environment: 'staging', key: 'memorysmith', amount: 9.54 },
    { month: '2026-11', environment: 'production', key: 'memorysmith', amount: 1.33 },
    { month: '2026-11', environment: 'production', key: 'memorysmith-site', amount: 0.0008 },
    { month: '2026-11', environment: '', key: '', amount: 4.6 },
  ];

  it('reads a tag value off the group Cost Explorer names', () => {
    expect(tagValue('app:environment$staging')).toBe('staging');
    expect(tagValue('app:environment$')).toBe('');
    expect(tagValue('Amazon DynamoDB')).toBe('Amazon DynamoDB');
  });

  it('splits a month by environment, staging first and untagged last', () => {
    const [month] = costsByMonth({
      months: ['2026-11'],
      estimated: new Set(),
      services,
      projects,
      people: new Map([['2026-11', { accounts: 26, active: 12 }]]),
    });
    expect(month!.total).toBeCloseTo(15.47, 2);
    expect(month!.environments.map((e) => [e.environment, Number(e.total.toFixed(2))])).toEqual([
      ['staging', 9.54],
      ['production', 1.33],
      ['', 4.6],
    ]);
    expect(month!.serving).toBeCloseTo(5.93, 2);
  });

  it('shows the site on a line of its own, at what it costs', () => {
    const months = costsByMonth({ months: ['2026-11'], estimated: new Set(), services, projects });
    const text = costLines({ account: '123', requests: 2, months }).join('\n');
    expect(text).toMatch(/project memorysmith-site\s+0\.0008/);
    expect(text).toMatch(/untagged\s+4\.60/);
    expect(text).toContain('(closed)');
    expect(text).toContain('2 requests, US$ 0.02');
  });

  it('divides what serves production by its accounts and by those active', () => {
    const months = costsByMonth({
      months: ['2026-11'],
      estimated: new Set(['2026-11']),
      services,
      projects,
      people: new Map([['2026-11', { accounts: 26, active: 12 }]]),
    });
    const text = costLines({ account: '123', requests: 2, months }).join('\n');
    expect(text).toContain('(estimate, still open)');
    expect(text).toContain('over 26 accounts 0.23, over 12 active 0.49');
  });

  it('keeps four decimals only for what rounds to zero', () => {
    expect(usd(0.0008)).toBe('0.0008');
    expect(usd(0)).toBe('0.00');
    expect(usd(15.4712)).toBe('15.47');
  });
});

describe('the costs of an environment that serves no people (#704)', () => {
  const months = costsByMonth({
    months: ['2026-12'],
    estimated: new Set(['2026-12']),
    services: [
      { month: '2026-12', environment: 'staging', key: 'Amazon DynamoDB', amount: 4.2 },
      { month: '2026-12', environment: '', key: 'Tax', amount: 0.8 },
    ],
    projects: [{ month: '2026-12', environment: 'staging', key: 'memorysmith', amount: 4.2 }],
    people: new Map([['2026-12', { accounts: 40, active: 30 }]]),
  });

  it('gives staging no cost per person, and says so', () => {
    expect(servesPeople('staging')).toBe(false);
    expect(servesPeople('production')).toBe(true);
    const text = costLines({ account: '123', requests: 2, months, peopleOf: 'staging' }).join('\n');
    expect(text).not.toContain('Per person');
    expect(text).toContain('staging serves no people of its own');
    expect(text).toMatch(/Amazon DynamoDB\s+4\.20/);
  });

  it('keeps the cost per person of production', () => {
    const text = costLines({ account: '123', requests: 2, months, peopleOf: 'production' }).join(
      '\n',
    );
    expect(text).toContain('Per person of production: production and untagged, 0.80');
    expect(text).not.toContain('serves no people');
  });
});

describe('the notice of inactive tags (#704)', () => {
  it('says the tags are inactive in the paying account when every amount is untagged', () => {
    const months = costsByMonth({
      months: ['2026-12'],
      estimated: new Set(),
      services: [
        { month: '2026-12', environment: '', key: 'Amazon CloudFront', amount: 2.1 },
        { month: '2026-12', environment: '', key: 'Amazon Route 53', amount: 0.5 },
      ],
      projects: [{ month: '2026-12', environment: '', key: '', amount: 2.6 }],
    });
    expect(months[0]!.untaggedOnly).toBe(true);
    const text = costLines({ account: '123', requests: 2, months }).join('\n');
    expect(text).toContain('the tags app:environment and app:project are inactive');
    expect(text).toContain('activate-cost-tags');
  });

  it('says nothing of the tags when some cost carries them, or nothing costs', () => {
    const tagged = costsByMonth({
      months: ['2026-11'],
      estimated: new Set(),
      services: [
        { month: '2026-11', environment: 'production', key: 'Amazon S3', amount: 1 },
        { month: '2026-11', environment: '', key: 'Tax', amount: 1 },
      ],
      projects: [],
    });
    const empty = costsByMonth({
      months: ['2026-11'],
      estimated: new Set(),
      services: [],
      projects: [],
    });
    expect(tagged[0]!.untaggedOnly).toBe(false);
    expect(empty[0]!.untaggedOnly).toBe(false);
  });
});

/**
 * A Cost Explorer that answers `GetCostAndUsage` from fixtures: the amounts of
 * each account, read alone or filtered by `LINKED_ACCOUNT`, and the accounts
 * themselves when grouped by it. The services come in two pages.
 */
function fakeCostExplorer(
  caller: string,
  fixtures: Record<
    string,
    { description?: string; services: CostAmount[]; projects: CostAmount[] }
  >,
): { query: CostQuery; asked: GetCostAndUsageCommandInput[] } {
  const asked: GetCostAndUsageCommandInput[] = [];
  const byMonth = (amounts: CostAmount[], keys: (amount: CostAmount) => string[]) =>
    [...new Set(amounts.map((amount) => amount.month))].map((month) => ({
      TimePeriod: { Start: `${month}-01`, End: '' },
      Estimated: false,
      Groups: amounts
        .filter((amount) => amount.month === month)
        .map((amount) => ({
          Keys: keys(amount),
          Metrics: { UnblendedCost: { Amount: String(amount.amount), Unit: 'USD' } },
        })),
    }));
  const query: CostQuery = async (input) => {
    asked.push(input);
    const answer = (value: object): GetCostAndUsageCommandOutput =>
      ({ $metadata: {}, ...value }) as GetCostAndUsageCommandOutput;
    if (input.GroupBy?.[0]?.Key === 'LINKED_ACCOUNT') {
      const totals = Object.entries(fixtures).flatMap(([account, fixture]) =>
        fixture.services.map((amount) => ({ ...amount, key: account })),
      );
      return answer({
        ResultsByTime: byMonth(totals, (amount) => [amount.key]),
        DimensionValueAttributes: Object.entries(fixtures).map(([account, fixture]) => ({
          Value: account,
          Attributes: fixture.description ? { description: fixture.description } : {},
        })),
      });
    }
    const account = input.Filter?.Dimensions?.Values?.[0] ?? caller;
    const fixture = fixtures[account] ?? { services: [], projects: [] };
    const tag = (amount: CostAmount) => `app:environment$${amount.environment}`;
    if (input.GroupBy?.[1]?.Key === 'SERVICE') {
      const half = Math.ceil(fixture.services.length / 2);
      return input.NextPageToken
        ? answer({ ResultsByTime: byMonth(fixture.services.slice(half), (a) => [tag(a), a.key]) })
        : answer({
            ResultsByTime: byMonth(fixture.services.slice(0, half), (a) => [tag(a), a.key]),
            NextPageToken: 'next',
          });
    }
    return answer({
      ResultsByTime: byMonth(fixture.projects, (a) => [tag(a), `app:project$${a.key}`]),
    });
  };
  return { query, asked };
}

describe('reading Cost Explorer (#704)', () => {
  const production = {
    services: [
      { month: '2026-11', environment: 'staging', key: 'Amazon DynamoDB', amount: 6.5 },
      { month: '2026-11', environment: 'staging', key: 'Amazon S3', amount: 3.04 },
      { month: '2026-11', environment: 'production', key: 'AWS Secrets Manager', amount: 0.4 },
      { month: '2026-11', environment: 'production', key: 'Amazon S3', amount: 0.93 },
      { month: '2026-11', environment: '', key: 'Tax', amount: 1.88 },
      { month: '2026-11', environment: '', key: 'Amazon Route 53', amount: 2.72 },
    ],
    projects: [
      { month: '2026-11', environment: 'staging', key: 'memorysmith', amount: 9.54 },
      { month: '2026-11', environment: 'production', key: 'memorysmith', amount: 1.33 },
      { month: '2026-11', environment: '', key: '', amount: 4.6 },
    ],
  };
  const people = new Map([['2026-11', { accounts: 26, active: 12 }]]);

  it('reads the account of the credentials alone, and keeps the cost per person of production', async () => {
    const { query, asked } = fakeCostExplorer('PROD', { PROD: production });
    const reading = await readCosts({
      query,
      months: ['2026-11'],
      caller: 'PROD',
      byMemberAccount: false,
      declared: new Map([['PROD', 'production']]),
      people,
      peopleAccount: 'PROD',
    });
    expect(reading.requests).toBe(3);
    expect(asked.every((input) => !input.Filter)).toBe(true);
    const [month] = reading.accounts[0]!.months;
    expect(month!.total).toBeCloseTo(15.47, 2);
    expect(month!.environments.map((e) => [e.environment, Number(e.total.toFixed(2))])).toEqual([
      ['staging', 9.54],
      ['production', 1.33],
      ['', 4.6],
    ]);
    const text = costLines({
      account: 'PROD',
      requests: reading.requests,
      months: reading.accounts[0]!.months,
      peopleOf: 'production',
    }).join('\n');
    expect(text).toMatch(/2026-11 \(closed\)\s+15\.47/);
    expect(text).toContain('over 26 accounts 0.23, over 12 active 0.49');
  });

  it('reads by member account from the management account, naming each by its environment or its name', async () => {
    const { query, asked } = fakeCostExplorer('MGMT', {
      STG: {
        description: 'workload-stg',
        services: [
          { month: '2026-12', environment: 'staging', key: 'Amazon DynamoDB', amount: 5 },
          { month: '2026-12', environment: '', key: 'Tax', amount: 1 },
        ],
        projects: [{ month: '2026-12', environment: 'staging', key: 'memorysmith', amount: 5 }],
      },
      SITE: {
        description: 'the-site',
        services: [{ month: '2026-12', environment: '', key: 'Amazon CloudFront', amount: 2 }],
        projects: [{ month: '2026-12', environment: '', key: '', amount: 2 }],
      },
      CHAT: {
        services: [{ month: '2026-12', environment: '', key: 'AWS Lambda', amount: 0.5 }],
        projects: [],
      },
      MGMT: {
        description: 'the-management',
        services: [{ month: '2026-12', environment: '', key: 'Tax', amount: 0 }],
        projects: [],
      },
    });
    const reading = await readCosts({
      query,
      months: ['2026-12'],
      caller: 'MGMT',
      byMemberAccount: true,
      declared: new Map([['STG', 'staging']]),
    });
    expect(reading.byMemberAccount).toBe(true);
    expect(reading.accounts.map((a) => [a.name, Number(a.months[0]!.total.toFixed(2))])).toEqual([
      ['staging', 6],
      ['the-site', 2],
      ['CHAT', 0.5],
      ['the-management', 0],
    ]);
    // One request for the accounts, then three for each that costs something.
    expect(reading.requests).toBe(1 + 3 * 3);
    expect(
      asked.filter((input) => input.Filter).map((input) => input.Filter?.Dimensions?.Values),
    ).toEqual([
      ['STG'],
      ['STG'],
      ['STG'],
      ['SITE'],
      ['SITE'],
      ['SITE'],
      ['CHAT'],
      ['CHAT'],
      ['CHAT'],
    ]);

    const text = costLines({
      account: 'MGMT',
      requests: reading.requests,
      accounts: reading.accounts,
      peopleOf: 'staging',
    }).join('\n');
    expect(text).toContain(
      'Costs of the organization of management account MGMT, by member account',
    );
    expect(text).toMatch(/2026-12 \(closed\)\s+8\.50/);
    expect(text).toMatch(/ {2}staging \(STG\)\s+6\.00\s+71%/);
    expect(text).toMatch(/ {2}the-site \(SITE\)\s+2\.00\s+24%/);
    expect(text).toMatch(/ {4}staging\s+5\.00/);
    expect(text).toMatch(/ {6}Amazon DynamoDB\s+5\.00/);
    expect(text).not.toContain('Per person');
    // The site and the chat report only untagged cost; staging carries its tag.
    expect(text.match(/are inactive in the/g)).toHaveLength(2);
  });

  it('keeps the cost per person under the account of the environment, read by member account', async () => {
    const { query } = fakeCostExplorer('PROD', { PROD: production });
    const reading = await readCosts({
      query,
      months: ['2026-11'],
      caller: 'PROD',
      byMemberAccount: true,
      declared: new Map([['PROD', 'production']]),
      people,
      peopleAccount: 'PROD',
    });
    const text = costLines({
      account: 'PROD',
      requests: reading.requests,
      accounts: reading.accounts,
      peopleOf: 'production',
    }).join('\n');
    expect(text).toMatch(/ {2}production \(PROD\)\s+15\.47/);
    expect(text).toContain('    Per person of production: production and untagged, 5.93');
  });

  it('names an account by its environment, else its name in the organization, else its id', () => {
    const declared = new Map([['A', 'production']]);
    expect(accountName('A', declared, 'whatever')).toBe('production');
    expect(accountName('B', declared, 'the-site')).toBe('the-site');
    expect(accountName('C', declared)).toBe('C');
  });
});

describe('grouping by member account (#704)', () => {
  const refused = (name: string) => async () => {
    throw Object.assign(new Error(name), { name });
  };

  it('groups only from the management account of an organization', async () => {
    expect(await readsByMemberAccount('M', async () => ({ MasterAccountId: 'M' }))).toEqual({
      byMemberAccount: true,
    });
    expect(await readsByMemberAccount('X', async () => ({ MasterAccountId: 'M' }))).toEqual({
      byMemberAccount: false,
    });
    expect(await readsByMemberAccount('', async () => ({}))).toEqual({ byMemberAccount: false });
  });

  it('reads an account in no organization alone, and says so when Organizations refuses', async () => {
    expect(await readsByMemberAccount('X', refused('AWSOrganizationsNotInUseException'))).toEqual({
      byMemberAccount: false,
    });
    const denied = await readsByMemberAccount('X', refused('AccessDeniedException'));
    expect(denied.byMemberAccount).toBe(false);
    expect(denied.notice).toContain('not grouped by member account');
    await expect(readsByMemberAccount('X', refused('ThrottlingException'))).rejects.toThrow(
      'ThrottlingException',
    );
  });
});

describe('the subscriptions', () => {
  const account = (overrides: Partial<AccountRecord> & { userId: string }): AccountRecord => ({
    email: `${overrides.userId}@example.com`,
    created: '2026-10-01T00:00:00.000Z',
    modified: '2026-10-01T00:00:00.000Z',
    status: 'CONFIRMED',
    enabled: true,
    ...overrides,
  });
  const input = {
    accounts: [
      account({ userId: 'ana', name: 'Ana' }),
      account({ userId: 'bia', created: '2026-11-20T00:00:00.000Z' }),
      account({ userId: 'caio', status: 'FORCE_CHANGE_PASSWORD' }),
      account({ userId: 'davi' }),
    ],
    subscriptions: [
      { subscriptionId: 'S1', ownerId: 'ana', status: 'active', quota: '1GB' },
      { subscriptionId: 'S2', ownerId: 'bia', status: 'active', quota: '500MB' },
      { subscriptionId: 'S3', ownerId: 'caio', status: 'active', quota: '500MB' },
      { subscriptionId: 'S4', ownerId: 'davi', status: 'active', quota: '500MB' },
    ],
    notebooks: ['S1', 'S1', 'S2'],
    shares: ['bia'],
    connectors: [
      { subscriptionId: 'S2', expiresAt: '2026-12-20T00:00:00.000Z', clientName: 'Claude' },
    ],
    events: [
      { userId: 'ana', at: '2026-11-10T00:00:00.000Z', type: 'NoteCreated', agent: 'ChatGPT' },
      { userId: 'ana', at: '2026-11-12T00:00:00.000Z', type: 'NoteUpdated' },
      { userId: 'ana', at: '2026-10-01T00:00:00.000Z', type: 'SubscriptionRequested' },
      { userId: 'bia', at: '2026-11-20T00:00:00.000Z', type: 'NoteCreated', agent: 'Claude' },
      { userId: 'caio', at: '2026-10-01T00:00:00.000Z', type: 'SubscriptionRequested' },
      { userId: 'davi', at: '2026-10-02T00:00:00.000Z', type: 'SubscriptionRequested' },
    ],
  };

  it('dates a connector refresh as its expiry less the life of a token', () => {
    expect(refreshedAt('2026-12-20T00:00:00.000Z')).toBe('2026-11-20T00:00:00.000Z');
  });

  it('sorts by writes, then the silent, then who never signed in', () => {
    const rows = peopleRows(input);
    expect(rows.map((row) => [row.email, row.writes])).toEqual([
      ['ana@example.com', 2],
      ['bia@example.com', 1],
      ['davi@example.com', 0],
      ['caio@example.com', 0],
    ]);
  });

  it('counts writes without the request of a subscription, and the clients they came through', () => {
    const [ana, bia] = peopleRows(input);
    expect(ana!.through).toEqual(['ChatGPT', 'web']);
    expect(ana!.lastActivity).toBe('2026-11-12T00:00:00.000Z');
    expect(ana!.notebooks).toBe(2);
    expect(ana!.subscription).toEqual({ status: 'active', quota: '1GB' });
    expect(bia!.through).toEqual(['Claude']);
    expect(bia!.sharedWithThem).toBe(1);
  });

  it('shows no activity for an account that never replaced its temporary password', () => {
    const caio = peopleRows(input).find((row) => row.email.startsWith('caio'))!;
    expect(caio.passwordReplaced).toBe(false);
    expect(caio.lastActivity).toBe('');
  });

  it('counts as signed in a person of the provider, who never replaces a password, once they wrote (#737)', () => {
    const federated = {
      ...input,
      accounts: input.accounts.map((record) =>
        record.userId === 'ana' ? { ...record, status: 'FORCE_CHANGE_PASSWORD' } : record,
      ),
    };
    const ana = peopleRows(federated).find((row) => row.email.startsWith('ana'))!;
    expect(ana.passwordReplaced).toBe(false);
    expect(ana.signedIn).toBe(true);
    expect(ana.lastActivity).toBe('2026-11-12T00:00:00.000Z');
    expect(
      peopleTotals(peopleRows(federated), federated, new Date('2026-11-25T00:00:00Z'))
        .neverSignedIn,
    ).toBe(1);
  });

  it('counts the people of a month: accounts by then, and who wrote or refreshed in it', () => {
    expect(peopleOfMonth('2026-11', input)).toEqual({ accounts: 4, active: 2 });
    expect(peopleOfMonth('2026-10', input)).toEqual({ accounts: 3, active: 0 });
  });

  it('totals what a person reads at the foot of the table, and names no notebook', () => {
    const rows = peopleRows(input);
    const totals = peopleTotals(rows, input, new Date('2026-11-25T00:00:00Z'));
    expect(totals).toEqual({
      accounts: 4,
      neverSignedIn: 1,
      subscriptions: 4,
      storages: 0,
      notebooks: 3,
      active7: 1,
      active30: 2,
      writes: 3,
    });
    const text = peopleLines({ environment: 'production', rows, totals }).join('\n');
    expect(text).toContain('Ana <ana@example.com>');
    expect(text).toContain('active 1GB');
    expect(text).toContain('reads are not');
    expect(text).not.toContain('Enterprise subscription');
  });

  it('shows on the enterprise edition the enterprise subscription, and each member with their storage (#707)', () => {
    const enterprise = {
      ...input,
      subscriptions: [
        {
          subscriptionId: 'ENT',
          ownerId: 'platform',
          status: 'active',
          quota: '1GB',
          type: 'enterprise',
        },
        ...input.subscriptions.map((sub) => ({ ...sub, type: 'enterprise', enterpriseId: 'ENT' })),
      ],
    };
    const rows = peopleRows(enterprise);
    expect(rows[0]!.subscription).toEqual({ status: 'active', quota: '1GB', storage: true });
    const totals = peopleTotals(rows, enterprise, new Date('2026-11-25T00:00:00Z'));
    expect(totals).toMatchObject({
      subscriptions: 1,
      storages: 4,
      enterprise: { subscriptionId: 'ENT', status: 'active', members: 4 },
    });
    const text = peopleLines({ environment: 'production', rows, totals }).join('\n');
    expect(text).toContain('Enterprise subscription ENT: active, 4 member storage(s)');
    expect(text).toContain('storage active 1GB');
    expect(text).toContain('1 subscriptions, 4 storages of members');
  });
});

describe('the names of the resources', () => {
  it('are built by physicalNameOf in every command, so an installation reaches its own (#737)', () => {
    const commands = join(import.meta.dirname, '../commands');
    const sources = [
      ...readdirSync(commands)
        .filter((file) => file.endsWith('.ts'))
        .map((file) => join(commands, file)),
      ...readdirSync(join(commands, 'lib'))
        .filter((file) => file.endsWith('.ts'))
        .map((file) => join(commands, 'lib', file)),
    ];
    const byHand = sources.filter((file) => /[`'"]mv-[a-z]+-\$\{/.test(readFileSync(file, 'utf8')));
    expect(byHand).toEqual([]);
  });
});

describe('reading only', () => {
  it('sends AWS only commands that read', () => {
    const source = readFileSync(join(import.meta.dirname, '../commands/report.ts'), 'utf8');
    const commands = [...source.matchAll(/\b([A-Z][A-Za-z]+Command)\b/g)].map((match) => match[1]!);
    expect(commands.length).toBeGreaterThan(0);
    for (const command of new Set(commands)) expect(isReadOnlyCommand(command)).toBe(true);
    expect(isReadOnlyCommand('PutItemCommand')).toBe(false);
    expect(isReadOnlyCommand('AdminUpdateUserAttributesCommand')).toBe(false);
  });
});
