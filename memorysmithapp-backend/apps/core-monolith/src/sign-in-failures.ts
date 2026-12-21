/**
 * What the line of a sign-in that failed at the provider says (#735), read
 * from a body anybody may send: only what has a shape the log allows, and
 * never the description itself, which may carry an address.
 */

import { SIGN_IN_FAILURE_KINDS, type SignInFailureKind } from '@memorysmithapp/contracts';
import { webClientOf, type Annotations } from '@memorysmithapp/observability';

/** An OAuth error: lowercase words joined by underscores. */
const OAUTH_ERROR = /^[a-z_]{1,40}$/;
/** The error Cognito appends to the provider's description, `…; error=server_error`. */
const FORWARDED = /(?:^|[;\s])error=([a-z_]{1,40})\s*$/;
/** A code of Microsoft's identity platform inside its description. */
const MICROSOFT_CODE = /\bAADSTS(\d{1,8})\b/;

function text(value: unknown): string | null {
  return typeof value === 'string' && value.trim() !== '' ? value.trim() : null;
}

export function signInFailureFieldsOf(report: unknown, userAgent: string | undefined): Annotations {
  const body =
    report !== null && typeof report === 'object' ? (report as Record<string, unknown>) : {};
  const fields: { -readonly [K in keyof Annotations]: Annotations[K] } = {
    webClient: webClientOf(userAgent),
  };
  const failure = body['failure'];
  if ((SIGN_IN_FAILURE_KINDS as readonly unknown[]).includes(failure)) {
    fields.signInFailure = failure as SignInFailureKind;
  }
  const description = text(body['description']);
  const error = text(body['error']);
  // The provider's own error, when Cognito forwarded it inside the description,
  // says more than the one Cognito put in `error`.
  const forwarded = description ? FORWARDED.exec(description)?.[1] : undefined;
  const named = forwarded ?? (error && OAUTH_ERROR.test(error) ? error : undefined);
  if (named) fields.errorCode = named.toUpperCase();
  const code = description ? MICROSOFT_CODE.exec(description)?.[1] : undefined;
  if (code) fields.providerCode = `AADSTS${code}`;
  return fields;
}
