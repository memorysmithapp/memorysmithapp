/**
 * How the core and the connector tell a request that came through their
 * CloudFront distribution from one sent straight to the address API Gateway
 * gave them (#709, ADR-040).
 *
 * Where a delivery puts AWS WAF in front of the product, each HTTP API is
 * served through a distribution of its own, which adds `EDGE_HEADER` with the
 * value of the installation's edge secret to every request it forwards; the
 * function, given the same value as `EDGE_SECRET_VARIABLE`, refuses whatever
 * arrives without it, before anything else runs. Without the variable, which
 * is every delivery that leaves the WAF out, nothing is checked.
 *
 * CloudFront overwrites a header a viewer sends under the same name, so the
 * value cannot be supplied from outside, and the connector, which calls the
 * core at its own address, sends it too. No dependency of a runtime is used
 * here, so the infrastructure and the functions read the same names.
 */

/** The header CloudFront adds to every request it forwards to an HTTP API. */
export const EDGE_HEADER = 'x-memorysmith-edge';

/** The variable a function is given the value of that header in. */
export const EDGE_SECRET_VARIABLE = 'EDGE_SECRET';

/** What a request refused for not coming through the edge is answered: no detail. */
export const EDGE_REFUSAL = {
  statusCode: 403,
  headers: { 'content-type': 'text/plain; charset=utf-8', 'cache-control': 'no-store' },
  body: 'Forbidden',
} as const;

/** Compares in a time that does not depend on where the two differ. */
function sameValue(given: string, expected: string): boolean {
  let difference = given.length ^ expected.length;
  for (let index = 0; index < expected.length; index += 1) {
    difference |= (given.charCodeAt(index) || 0) ^ expected.charCodeAt(index);
  }
  return difference === 0;
}

/**
 * Whether a request may go on: always, where no secret is expected; and where
 * one is, only when its headers carry it. HTTP APIs hand a function the names
 * of the headers in lowercase.
 */
export function cameThroughEdge(
  headers: Readonly<Record<string, string | undefined>> | null | undefined,
  secret: string | undefined,
): boolean {
  if (!secret) return true;
  const given = headers?.[EDGE_HEADER];
  return typeof given === 'string' && sameValue(given, secret);
}

/**
 * A Lambda handler of an HTTP API that refuses, before it runs, every request
 * that did not come through the edge, when `secret` names one. The refusal is
 * a result an HTTP API reads as it reads the handler's own, so the type of the
 * handler is kept.
 */
export function guardedByEdge<Handler extends (event: never, ...rest: never[]) => Promise<unknown>>(
  handler: Handler,
  secret: string | undefined,
): Handler {
  if (!secret) return handler;
  const guarded = async (
    event: { readonly headers?: Readonly<Record<string, string | undefined>> | null },
    ...rest: unknown[]
  ): Promise<unknown> =>
    cameThroughEdge(event.headers, secret)
      ? handler(event as never, ...(rest as never[]))
      : EDGE_REFUSAL;
  return guarded as unknown as Handler;
}

/** The headers a caller inside the product adds to reach an HTTP API at its own address. */
export function edgeHeaders(secret: string | undefined): Record<string, string> {
  return secret ? { [EDGE_HEADER]: secret } : {};
}
