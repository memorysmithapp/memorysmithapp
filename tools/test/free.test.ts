/**
 * The free subscription and the accounts of an open installation (#705), as
 * the commands `free`, `subscriptions` and `accounts` read them.
 */

import { describe, expect, it } from 'vitest';
import {
  FREE_SUBSCRIPTION_ID,
  freeLines,
  hasLinkedIdentity,
  idlePeople,
  invitationVerdict,
  neverSignedIn,
  parseDays,
  parseLimit,
  queueLines,
  requestNamed,
  type PoolUser,
  type QueuedSubscription,
} from '../commands/lib/free.js';
import { readText } from '../commands/lib/repository.js';

const NOW = new Date('2026-12-19T12:00:00Z');
const daysAgo = (days: number): Date => new Date(NOW.getTime() - days * 24 * 60 * 60 * 1000);

describe('the free subscription', () => {
  it('has the identifier the product gives it, repeated because a tool imports no product', () => {
    expect(FREE_SUBSCRIPTION_ID).toBe('0000000000000000000000FREE');
    expect(readText('memorysmithapp-backend/apps/core-monolith/src/import-free.ts')).toContain(
      `'${FREE_SUBSCRIPTION_ID}'`,
    );
  });

  it('takes a limit as a whole number of at least one, or none for no limit', () => {
    expect(parseLimit('1000', '--daily-limit')).toEqual({ ok: true, value: 1000 });
    expect(parseLimit('None', '--seats')).toEqual({ ok: true, value: null });
    for (const wrong of ['0', '-3', '1.5', 'ten', '']) {
      expect(parseLimit(wrong, '--seats').ok).toBe(false);
    }
  });

  it('takes a window as a whole number of days', () => {
    expect(parseDays('7', '--days')).toEqual({ ok: true, value: 7 });
    expect(parseDays('0', '--days').ok).toBe(false);
    expect(parseDays('a week', '--days').ok).toBe(false);
  });

  it('says what it allows and how full it is, and that none exists yet', () => {
    expect(
      freeLines({ exists: true, dailyLimit: 1000, seatCeiling: null, seatsTaken: 12, waiting: 0 }),
    ).toEqual(
      expect.arrayContaining([
        expect.stringContaining('1000'),
        expect.stringContaining('no limit'),
      ]),
    );
    expect(
      freeLines({
        exists: false,
        dailyLimit: null,
        seatCeiling: null,
        seatsTaken: 0,
        waiting: 0,
      })[0],
    ).toContain('no free subscription');
  });
});

describe('the requests waiting', () => {
  const queue: QueuedSubscription[] = [
    {
      subscriptionId: '01M5MJR1WA8GKEY5CD2HTF8652',
      ownerEmail: 'Ana@example.com',
      status: 'pending_approval',
      type: 'individual',
      quota: '1GB',
      requestedAt: '2026-12-18T10:00:00Z',
      memberCount: 0,
    },
  ];

  it('finds one by its identifier or by the e-mail of who asked, in any case', () => {
    expect(requestNamed(queue, '01m5mjr1wa8gkey5cd2htf8652').ok).toBe(true);
    expect(requestNamed(queue, 'ana@EXAMPLE.com').ok).toBe(true);
    expect(requestNamed(queue, 'bia@example.com')).toEqual({
      ok: false,
      error: 'No request waiting matches "bia@example.com".',
    });
  });

  it('lists each one, and says when none waits', () => {
    expect(queueLines(queue).join('\n')).toContain('Ana@example.com');
    expect(queueLines([])).toEqual(['No request is waiting.']);
  });
});

describe('the maintenance job of the accounts', () => {
  const user = (username: string, status: string, createdAt: Date): PoolUser => ({
    username,
    sub: `${username}-sub`,
    email: `${username}@example.com`,
    status,
    createdAt,
  });

  it('finds the accounts that never signed in within the window, never an administrator', () => {
    const found = neverSignedIn({
      users: [
        user('stale', 'FORCE_CHANGE_PASSWORD', daysAgo(8)),
        user('recent', 'FORCE_CHANGE_PASSWORD', daysAgo(6)),
        user('signed-in', 'CONFIRMED', daysAgo(90)),
        user('admin', 'FORCE_CHANGE_PASSWORD', daysAgo(30)),
      ],
      administrators: new Set(['admin']),
      now: NOW,
      days: 7,
    });
    expect(found.map((account) => account.username)).toEqual(['stale']);
  });

  it('finds the people of the free subscription idle past the window, by their last day or their seat', () => {
    const day = (days: number): string => daysAgo(days).toISOString().slice(0, 10);
    const found = idlePeople({
      people: [
        { userId: 'idle', joinedAt: daysAgo(90).toISOString(), lastActiveOn: day(31) },
        { userId: 'active', joinedAt: daysAgo(90).toISOString(), lastActiveOn: day(2) },
        { userId: 'never-used', joinedAt: daysAgo(40).toISOString(), lastActiveOn: null },
        { userId: 'new', joinedAt: daysAgo(3).toISOString(), lastActiveOn: null },
      ],
      now: NOW,
      idleDays: 30,
    });
    expect(found.map((person) => person.userId)).toEqual(['idle', 'never-used']);
  });

  it('reads whether an invitation was accepted off the identity linked to its account', () => {
    const invitation = {
      email: 'ana@example.com',
      userId: 'ana-sub',
      subscriptionId: '01M5MJR1WA8GKEY5CD2HTF8652',
      invitedAt: daysAgo(8).toISOString(),
    };
    const verdict = (
      account: { username: string; linked: boolean } | null,
      invitedAt = invitation.invitedAt,
    ) =>
      invitationVerdict({
        invitation: { ...invitation, invitedAt },
        account,
        administrators: new Set(['admin@example.com']),
        now: NOW,
        days: 7,
      });
    expect(verdict({ username: 'ana@example.com', linked: false })).toBe('unaccepted');
    expect(verdict({ username: 'ana@example.com', linked: false }, daysAgo(2).toISOString())).toBe(
      'waiting',
    );
    expect(verdict({ username: 'ana@example.com', linked: true })).toBe('accepted');
    expect(verdict(null)).toBe('gone');
    expect(verdict({ username: 'admin@example.com', linked: false })).toBe('administrator');
  });

  it('knows a linked identity from the identities attribute of the pool', () => {
    expect(hasLinkedIdentity('[{"providerName":"Google","userId":"1"}]')).toBe(true);
    expect(hasLinkedIdentity('[]')).toBe(false);
    expect(hasLinkedIdentity(undefined)).toBe(false);
    expect(hasLinkedIdentity('not json')).toBe(false);
  });
});
