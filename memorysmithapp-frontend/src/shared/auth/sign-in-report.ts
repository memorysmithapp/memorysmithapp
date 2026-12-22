/**
 * Tells the core that a sign-in failed at the provider (#735). Such a failure
 * happens between the provider and the pool, where nothing of the product
 * runs, so without this it would leave no trace. It never waits, never fails
 * and never changes what the person sees: a report that does not arrive is
 * only a line missing from the log.
 */

import {
  SIGN_IN_FAILURES_ROUTE,
  type SignInFailureKind,
  type SignInFailureReport,
} from '@memorysmithapp/contracts';

/** What of the description is sent: the core reads codes from it, and needs no more. */
const DESCRIPTION_SENT = 1000;

export function reportSignInFailure(
  apiOrigin: string | null | undefined,
  failure: SignInFailureKind,
  error: string | null = null,
  description: string | null = null,
): void {
  if (!apiOrigin) return;
  const report: SignInFailureReport = {
    failure,
    error: error?.slice(0, 100) ?? null,
    description: description?.slice(0, DESCRIPTION_SENT) ?? null,
  };
  try {
    void fetch(`${apiOrigin}${SIGN_IN_FAILURES_ROUTE}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(report),
      // It outlives the page, should the person leave it at once.
      keepalive: true,
      credentials: 'omit',
    }).catch(() => undefined);
  } catch {
    // A browser that refuses the request loses the line, not the page.
  }
}
