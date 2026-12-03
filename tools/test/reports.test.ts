/**
 * The reports of `pnpm tools report` (#580): what the account costs, and who
 * uses an environment, read from plain records and writing nothing.
 */

import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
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
      notebooks: 3,
      active7: 1,
      active30: 2,
      writes: 3,
    });
    const text = peopleLines({ environment: 'production', rows, totals }).join('\n');
    expect(text).toContain('Ana <ana@example.com>');
    expect(text).toContain('active 1GB');
    expect(text).toContain('reads are not');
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
