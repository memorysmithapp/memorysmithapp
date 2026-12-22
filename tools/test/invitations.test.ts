import { describe, expect, it } from 'vitest';
import {
  invitationLines,
  parseDailyEmails,
  type MemberInvitation,
} from '../commands/lib/invitations.js';

const one = (over: Partial<MemberInvitation>): MemberInvitation => ({
  invitationId: 'i',
  inviterUserId: 'ana',
  inviterEmail: 'ana@example.com',
  inviterSubscriptionId: 's',
  email: 'guest@example.com',
  invitedAt: '2026-12-22T10:00:00.000Z',
  expiresAt: '2026-12-29T10:00:00.000Z',
  outcome: 'waiting',
  joinedAt: null,
  joinedUserId: null,
  ...over,
});

describe('the invitations of the people of an installation (#741)', () => {
  it('lists who brought most first, each with what became of theirs', () => {
    const lines = invitationLines({
      dailyEmails: 100,
      invitations: [
        one({}),
        one({
          inviterUserId: 'bia',
          inviterEmail: 'bia@example.com',
          email: null,
          outcome: 'expired',
        }),
        one({
          inviterUserId: 'bia',
          inviterEmail: 'bia@example.com',
          outcome: 'joined',
          joinedAt: '2026-12-23T10:00:00.000Z',
        }),
      ],
    });
    expect(lines).toEqual([
      'A person shares with at most 100 different e-mails a day.',
      '3 invitations, 1 came in.',
      '',
      'bia@example.com  invited 2, brought 1',
      '  2026-12-22  (e-mail erased)  expired',
      '  2026-12-22  guest@example.com  came in 2026-12-23',
      '',
      'ana@example.com  invited 1, brought 0',
      '  2026-12-22  guest@example.com  waiting until 2026-12-29',
    ]);
  });

  it('takes a whole number of e-mails a day, and never none', () => {
    expect(parseDailyEmails('50')).toEqual({ ok: true, value: 50 });
    for (const raw of ['0', 'none', '1.5', '1001', '-2']) {
      expect(parseDailyEmails(raw).ok, raw).toBe(false);
    }
  });
});
