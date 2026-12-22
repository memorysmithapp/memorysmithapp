/**
 * What the callback of the interface tells the core when a sign-in failed at
 * the provider (#735): such a failure happens between the provider and the
 * pool, where nothing of the product runs, and would otherwise leave no trace.
 */

/** The public route it is told on: no session, since the sign-in failed. */
export const SIGN_IN_FAILURES_ROUTE = '/public/sign-in-failures';

/** The largest body the route reads; a larger one is refused. */
export const SIGN_IN_FAILURE_MAX_BYTES = 2048;

/** Which failure the callback named, in the words of the interface (#730, #733). */
export const SIGN_IN_FAILURE_KINDS = [
  'declined',
  'unavailable',
  'notStarted',
  'codeRefused',
  'provider',
] as const;
export type SignInFailureKind = (typeof SIGN_IN_FAILURE_KINDS)[number];

/** The body of the route, as the callback received it from the provider. */
export interface SignInFailureReport {
  readonly failure: SignInFailureKind;
  /** The OAuth `error` of the callback. */
  readonly error: string | null;
  /** Its `error_description`, which the core reads codes from and never writes. */
  readonly description: string | null;
}
