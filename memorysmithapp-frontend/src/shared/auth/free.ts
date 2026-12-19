// What the session says about the free subscription of an open installation
// (#705), read in one place so every screen draws the same answer.

import type { SessionDto } from '@memorysmithapp/contracts';

export type Edition = SessionDto['edition'];

type Link = SessionDto['subscriptions'][number];

export interface FreeStanding {
  /** The edition of the installation; an API that predates it is enterprise. */
  readonly edition: Edition;
  /** Whether the session acts for the free subscription. */
  readonly inFree: boolean;
  /**
   * Whether the person asked for a subscription of their own that waits for
   * the platform administrator: a link they hold, beside the free one.
   */
  readonly requested: boolean;
  /** No link at all, and the ceiling of seats of the free subscription refused them. */
  readonly placesTaken: boolean;
}

export function freeStandingOf(
  dto: Partial<Pick<SessionDto, 'edition' | 'freePlacesTaken'>> & {
    readonly subscriptions: readonly Link[];
  },
  active: Link | null | undefined,
): FreeStanding {
  const edition: Edition = dto.edition === 'open' ? 'open' : 'enterprise';
  return {
    edition,
    inFree: active?.type === 'free',
    requested: dto.subscriptions.some((link) => link.isOwner && link.status === 'pending_approval'),
    placesTaken: edition === 'open' && dto.freePlacesTaken === true,
  };
}
