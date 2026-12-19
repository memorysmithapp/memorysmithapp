/**
 * What the session says about the free subscription of an open installation
 * (#705): whether it is the one being read, whether a subscription of the
 * person's own was asked for, and whether the free places were taken.
 */

import { describe, expect, it } from 'vitest';
import type { SessionDto } from '@memorysmithapp/contracts';
import { freeStandingOf } from './free';

type Link = SessionDto['subscriptions'][number];

const link = (over: Partial<Link>): Link => ({
  subscriptionId: '01M3283D53SGAK8QT7W6J0PC6R',
  status: 'active',
  type: 'individual',
  quota: '1GB',
  quotaBytes: 1_073_741_824,
  isOwner: true,
  isDefault: true,
  joinedAt: '2026-12-19T10:00:00.000Z',
  ...over,
});

const FREE = link({
  subscriptionId: '0000000000000000000000FREE',
  type: 'free',
  quota: '2GB',
  quotaBytes: 2_147_483_648,
  isOwner: false,
});

describe('the free subscription, as the session tells it', () => {
  it('reads a session acting for the free subscription as in it, with nothing asked yet', () => {
    const standing = freeStandingOf({ edition: 'open', subscriptions: [FREE] }, FREE);
    expect(standing).toEqual({
      edition: 'open',
      inFree: true,
      requested: false,
      placesTaken: false,
    });
  });

  it('reads a request waiting beside the free link as asked, never as a subscription to use', () => {
    const pending = link({ status: 'pending_approval', isDefault: false });
    const standing = freeStandingOf({ edition: 'open', subscriptions: [FREE, pending] }, FREE);
    expect(standing.inFree).toBe(true);
    expect(standing.requested).toBe(true);
  });

  it('says the free places are taken only on the open edition', () => {
    expect(
      freeStandingOf({ edition: 'open', freePlacesTaken: true, subscriptions: [] }, null)
        .placesTaken,
    ).toBe(true);
    expect(
      freeStandingOf({ edition: 'enterprise', freePlacesTaken: true, subscriptions: [] }, null)
        .placesTaken,
    ).toBe(false);
  });

  it('reads an API that predates the editions as the enterprise edition, outside the free subscription', () => {
    const own = link({});
    expect(freeStandingOf({ subscriptions: [own] }, own)).toEqual({
      edition: 'enterprise',
      inFree: false,
      requested: false,
      placesTaken: false,
    });
  });
});
