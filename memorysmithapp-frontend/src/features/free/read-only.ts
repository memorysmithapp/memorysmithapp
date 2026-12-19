import { useLiveSession } from '../../shared/auth/session';

/**
 * Whether the session reads the free subscription, which keeps nothing (#705):
 * the interface does not offer what would write in it. The API refuses those
 * writes anyway, saying why; hiding them spares the person the refusal.
 */
export function useInFree(): boolean {
  return useLiveSession((s) => s.session?.inFree ?? false);
}
