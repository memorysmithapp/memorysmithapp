/**
 * How long a page waits for what arrives late (#746): ten seconds, or as long
 * as whoever draws it says, and never forever.
 */

import type { QueryClient } from '@tanstack/react-query';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { whenDrawn } from './drawn';

const fetching = { isFetching: () => 1 } as unknown as QueryClient;
const quiet = { isFetching: () => 0 } as unknown as QueryClient;

beforeEach(() => {
  vi.useFakeTimers();
  vi.stubGlobal('document', { fonts: { ready: Promise.resolve(), status: 'loaded' } });
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

async function track(promise: Promise<void>) {
  const state = { done: false };
  void promise.then(() => (state.done = true));
  return state;
}

describe('whenDrawn', () => {
  it.each([
    ['ten seconds by default', undefined, 10_000],
    ['as long as it is told', 30_000, 30_000],
  ])('gives up on what never arrives after %s', async (_case, wait, millis) => {
    const state = await track(whenDrawn(null, fetching, wait));
    await vi.advanceTimersByTimeAsync(millis - 250);
    expect(state.done).toBe(false);
    await vi.advanceTimersByTimeAsync(500);
    expect(state.done).toBe(true);
  });

  it('does not wait the whole time when everything is in', async () => {
    const state = await track(whenDrawn(null, quiet, 30_000));
    await vi.advanceTimersByTimeAsync(500);
    expect(state.done).toBe(true);
  });
});
