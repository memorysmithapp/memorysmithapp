/**
 * The daily limit of the free subscription (#705): counted by the UTC day, it
 * lifts at the next midnight UTC, and while it holds nothing on the screen
 * asks again on its own.
 */

import { afterEach, describe, expect, it } from 'vitest';
import {
  ApiError,
  apiErrorFrom,
  isFreeDailyLimit,
  isFreeRefusal,
  messageKeyOf,
} from './error-mapper';
import { freeLimitReached, limitLiftsAt, useFreeLimit, utcDay } from './free-limit';
import { mayRefetch } from './live';

afterEach(() => useFreeLimit.setState({ reachedOn: null }));

describe('the daily limit of the free subscription', () => {
  it('counts the day as the API does, in UTC', () => {
    expect(utcDay(new Date('2026-12-19T23:30:00-03:00'))).toBe('2026-12-20');
  });

  it('lifts at the next midnight, UTC', () => {
    expect(limitLiftsAt(new Date('2026-12-19T10:00:00Z')).toISOString()).toBe(
      '2026-12-20T00:00:00.000Z',
    );
  });

  it('holds only on the day it was reached', () => {
    const at = new Date('2026-12-19T10:00:00Z');
    expect(freeLimitReached('2026-12-19', at)).toBe(true);
    expect(freeLimitReached('2026-12-18', at)).toBe(false);
    expect(freeLimitReached(null, at)).toBe(false);
  });

  it('stops the screen from reading again on its own while it holds', () => {
    expect(mayRefetch()).toBe(true);
    useFreeLimit.getState().mark();
    expect(mayRefetch()).toBe(false);
  });
});

describe('the refusals of the free subscription, as a person reads them', () => {
  it('names the daily limit from the code the API sends with its 429', () => {
    const error = apiErrorFrom(429, { code: 'FREE_DAILY_LIMIT', message: 'limit' });
    expect(isFreeDailyLimit(error)).toBe(true);
    expect(messageKeyOf(error)).toBe('free.errors.dailyLimit');
  });

  it('keeps a 429 with no code a limit like any other', () => {
    const error = apiErrorFrom(429, null);
    expect(isFreeDailyLimit(error)).toBe(false);
    expect(messageKeyOf(error)).toBe('errors.limitExceeded');
  });

  it('says a write was refused because the free subscription keeps nothing', () => {
    const error = apiErrorFrom(403, {
      code: 'FORBIDDEN',
      message: 'free',
      details: { reason: 'free' },
    });
    expect(isFreeRefusal(error)).toBe(true);
    expect(messageKeyOf(error)).toBe('free.errors.readOnly');
  });

  it('says the profile belongs to the provider on the open edition', () => {
    const error = apiErrorFrom(403, {
      code: 'FORBIDDEN',
      message: 'edition',
      details: { reason: 'edition' },
    });
    expect(messageKeyOf(error)).toBe('free.errors.edition');
  });

  it('keeps every other forbidden answer indistinguishable from a missing one', () => {
    expect(messageKeyOf(new ApiError('FORBIDDEN', 'no', 404, { reason: 'free' }))).toBe(
      'errors.notFound',
    );
    expect(messageKeyOf(apiErrorFrom(403, { code: 'FORBIDDEN', message: 'no' }))).toBe(
      'errors.notFound',
    );
  });
});
