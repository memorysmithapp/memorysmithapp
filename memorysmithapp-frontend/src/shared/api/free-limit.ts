// The daily limit of requests of the free subscription (#705), once the API
// said it was reached: the shell says so, and nothing asks again on its own
// until the day turns, since every request past the limit is refused anyway.

import { create } from 'zustand';

/** The day as the API counts it: UTC. */
export function utcDay(at: Date = new Date()): string {
  return at.toISOString().slice(0, 10);
}

/** When the limit lifts: the next midnight, UTC. */
export function limitLiftsAt(at: Date = new Date()): Date {
  return new Date(Date.UTC(at.getUTCFullYear(), at.getUTCMonth(), at.getUTCDate() + 1));
}

interface FreeLimitStore {
  /** The UTC day the limit was reached on, or null. */
  readonly reachedOn: string | null;
  readonly mark: () => void;
}

export const useFreeLimit = create<FreeLimitStore>((set) => ({
  reachedOn: null,
  mark: () => set({ reachedOn: utcDay() }),
}));

/** Whether the limit was reached today, so nothing refetches on its own. */
export function freeLimitReached(reachedOn: string | null, at: Date = new Date()): boolean {
  return reachedOn !== null && reachedOn === utcDay(at);
}

export function freeLimitActive(): boolean {
  return freeLimitReached(useFreeLimit.getState().reachedOn);
}
