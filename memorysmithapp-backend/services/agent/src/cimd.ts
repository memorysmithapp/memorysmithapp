/**
 * Client ID Metadata Documents (CIMD) support for the authorization proxy.
 *
 * Under CIMD the OAuth client_id IS an HTTPS URL that serves a JSON document
 * describing the client. Before any redirect, the proxy fetches and validates
 * that document (ADR-009):
 *   - the client_id must be an HTTPS URL;
 *   - the URL must not resolve to a private or otherwise non-public address (anti-SSRF);
 *   - the document is capped in size and fetch time;
 *   - the client_id inside the document must be byte-identical to the URL;
 *   - the requested redirect_uri must be listed in the document, where loopback
 *     redirect URIs (RFC 8252) match with the port ignored;
 *   - a redirect_uri over plain http is accepted only on a loopback address
 *     (OAuth 2.1); https and the private-use schemes of native apps stay.
 */

import { lookup as dnsLookup } from 'node:dns/promises';
import { isIP } from 'node:net';

export const MAX_DOCUMENT_BYTES = 64 * 1024;
export const FETCH_TIMEOUT_MS = 5_000;

export interface ClientMetadataDocument {
  client_id: string;
  client_name?: string;
  client_uri?: string;
  redirect_uris: string[];
  logo_uri?: string;
}

export type CimdError =
  | { code: 'INVALID_CLIENT_ID_URL'; detail: string }
  | { code: 'PRIVATE_ADDRESS'; detail: string }
  | { code: 'FETCH_FAILED'; detail: string }
  | { code: 'DOCUMENT_TOO_LARGE'; detail: string }
  | { code: 'MALFORMED_DOCUMENT'; detail: string }
  | { code: 'CLIENT_ID_MISMATCH'; detail: string }
  | { code: 'REDIRECT_URI_NOT_REGISTERED'; detail: string };

export type CimdResult =
  { ok: true; document: ClientMetadataDocument } | { ok: false; error: CimdError };

/** Validates the shape of a CIMD client_id: an absolute HTTPS URL. */
export function parseClientIdUrl(clientId: string): URL | null {
  let url: URL;
  try {
    url = new URL(clientId);
  } catch {
    return null;
  }
  if (url.protocol !== 'https:') return null;
  if (url.username !== '' || url.password !== '') return null;
  return url;
}

/** True when the literal IP is private, loopback, link-local or otherwise non-public. */
export function isPrivateIp(address: string): boolean {
  const version = isIP(address);
  if (version === 4) {
    const octets = address.split('.').map(Number);
    const [a = -1, b = -1] = octets;
    if (octets.length !== 4 || octets.some((o) => Number.isNaN(o) || o < 0 || o > 255)) return true;
    if (a === 0 || a === 10 || a === 127) return true; // this-network, private, loopback
    if (a === 169 && b === 254) return true; // link-local / IMDS
    if (a === 172 && b >= 16 && b <= 31) return true; // private
    if (a === 192 && b === 168) return true; // private
    if (a === 100 && b >= 64 && b <= 127) return true; // CGNAT
    if (a >= 224) return true; // multicast + reserved
    return false;
  }
  if (version === 6) {
    const lower = address.toLowerCase();
    if (lower === '::' || lower === '::1') return true; // unspecified, loopback
    if (
      lower.startsWith('fe8') ||
      lower.startsWith('fe9') ||
      lower.startsWith('fea') ||
      lower.startsWith('feb')
    ) {
      return true; // link-local
    }
    if (lower.startsWith('fc') || lower.startsWith('fd')) return true; // unique-local
    if (lower.startsWith('::ffff:')) return isPrivateIp(lower.slice('::ffff:'.length)); // v4-mapped
    return false;
  }
  return true; // not an IP literal at all: caller resolves via DNS first
}

/** Resolves the host and rejects anything that lands on a non-public address. */
async function assertPublicHost(url: URL): Promise<CimdError | null> {
  const host = url.hostname.replace(/^\[|\]$/g, '');
  if (
    host === 'localhost' ||
    host.endsWith('.localhost') ||
    host.endsWith('.local') ||
    host.endsWith('.internal')
  ) {
    return { code: 'PRIVATE_ADDRESS', detail: `Host ${host} is not public` };
  }
  if (isIP(host)) {
    return isPrivateIp(host)
      ? { code: 'PRIVATE_ADDRESS', detail: `IP ${host} is not public` }
      : null;
  }
  try {
    const results = await dnsLookup(host, { all: true });
    for (const { address } of results) {
      if (isPrivateIp(address)) {
        return {
          code: 'PRIVATE_ADDRESS',
          detail: `Host ${host} resolves to non-public address ${address}`,
        };
      }
    }
  } catch (error) {
    return { code: 'FETCH_FAILED', detail: `DNS resolution failed for ${host}: ${String(error)}` };
  }
  return null;
}

const isLoopbackHost = (h: string): boolean =>
  h === 'localhost' || h === '127.0.0.1' || h === '[::1]' || h === '::1';

/**
 * OAuth 2.1, and the MCP authorization that follows it: a redirect URI is an
 * absolute URI, and one over plain http only on a loopback address. https and
 * the private-use schemes of native apps (RFC 8252) are accepted as they are.
 */
export function isAcceptableRedirectUri(uri: string): boolean {
  let url: URL;
  try {
    url = new URL(uri);
  } catch {
    return false;
  }
  if (url.protocol === 'http:') return isLoopbackHost(url.hostname);
  return true;
}

/**
 * RFC 8252: loopback redirect URIs match regardless of port. Everything else
 * matches exactly. A URI over plain http outside loopback matches nothing.
 */
export function redirectUriMatches(requested: string, registered: string): boolean {
  if (!isAcceptableRedirectUri(requested) || !isAcceptableRedirectUri(registered)) return false;
  if (requested === registered) return true;
  const requestedUrl = new URL(requested);
  const registeredUrl = new URL(registered);
  if (!isLoopbackHost(requestedUrl.hostname) || !isLoopbackHost(registeredUrl.hostname)) {
    return false;
  }
  return (
    requestedUrl.protocol === registeredUrl.protocol &&
    requestedUrl.hostname === registeredUrl.hostname &&
    requestedUrl.pathname === registeredUrl.pathname &&
    requestedUrl.search === registeredUrl.search
  );
}

function parseDocument(raw: string, clientId: string): CimdResult {
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return {
      ok: false,
      error: { code: 'MALFORMED_DOCUMENT', detail: 'Document is not valid JSON' },
    };
  }
  if (typeof parsed !== 'object' || parsed === null) {
    return {
      ok: false,
      error: { code: 'MALFORMED_DOCUMENT', detail: 'Document is not a JSON object' },
    };
  }
  const doc = parsed as Record<string, unknown>;
  if (typeof doc['client_id'] !== 'string') {
    return {
      ok: false,
      error: { code: 'MALFORMED_DOCUMENT', detail: 'Document is missing client_id' },
    };
  }
  if (doc['client_id'] !== clientId) {
    return {
      ok: false,
      error: {
        code: 'CLIENT_ID_MISMATCH',
        detail: 'client_id inside the document differs from the document URL',
      },
    };
  }
  if (
    !Array.isArray(doc['redirect_uris']) ||
    doc['redirect_uris'].some((u) => typeof u !== 'string')
  ) {
    return {
      ok: false,
      error: { code: 'MALFORMED_DOCUMENT', detail: 'redirect_uris must be an array of strings' },
    };
  }
  return {
    ok: true,
    document: {
      client_id: doc['client_id'],
      client_name: typeof doc['client_name'] === 'string' ? doc['client_name'] : undefined,
      client_uri: typeof doc['client_uri'] === 'string' ? doc['client_uri'] : undefined,
      redirect_uris: doc['redirect_uris'] as string[],
      logo_uri: typeof doc['logo_uri'] === 'string' ? doc['logo_uri'] : undefined,
    },
  };
}

export interface FetchClientMetadataOptions {
  fetchImpl?: typeof fetch;
  timeoutMs?: number;
  maxBytes?: number;
  /** Skip DNS resolution (used by unit tests that stub fetch). */
  skipDnsCheck?: boolean;
  /**
   * Documents this host publishes itself, by their client_id (#665): one of
   * them is validated as it is, without fetching it back through the network.
   */
  hosted?: ReadonlyMap<string, ClientMetadataDocument>;
}

/** The document itself, when it lists the redirect_uri requested; the refusal otherwise. */
function withRegisteredRedirect(
  document: ClientMetadataDocument,
  requestedRedirectUri: string,
): CimdResult {
  const registered = document.redirect_uris.some((candidate) =>
    redirectUriMatches(requestedRedirectUri, candidate),
  );
  if (!registered) {
    return {
      ok: false,
      error: {
        code: 'REDIRECT_URI_NOT_REGISTERED',
        detail: 'redirect_uri is not listed in the client metadata document',
      },
    };
  }
  return { ok: true, document };
}

/**
 * The body as text, read chunk by chunk and given up as soon as it passes
 * `maxBytes`, whatever Content-Length said or did not say: null when it is too
 * large, the error when the stream fails.
 */
async function readCapped(response: Response, maxBytes: number): Promise<string | null | Error> {
  if (!response.body) return '';
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let received = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      received += value.byteLength;
      if (received > maxBytes) {
        await reader.cancel().catch(() => undefined);
        return null;
      }
      chunks.push(value);
    }
  } catch (error) {
    await reader.cancel().catch(() => undefined);
    return error instanceof Error ? error : new Error(String(error));
  }
  return Buffer.concat(chunks).toString('utf8');
}

/**
 * Fetches and validates the client metadata document for a CIMD client_id,
 * then checks that the requested redirect_uri is registered in it.
 */
export async function resolveClientMetadata(
  clientId: string,
  requestedRedirectUri: string,
  options: FetchClientMetadataOptions = {},
): Promise<CimdResult> {
  const {
    fetchImpl = fetch,
    timeoutMs = FETCH_TIMEOUT_MS,
    maxBytes = MAX_DOCUMENT_BYTES,
  } = options;

  // Refused before anything is fetched: no document could make it acceptable.
  if (!isAcceptableRedirectUri(requestedRedirectUri)) {
    return {
      ok: false,
      error: {
        code: 'REDIRECT_URI_NOT_REGISTERED',
        detail: 'redirect_uri must be https, or http on a loopback address',
      },
    };
  }

  const hosted = options.hosted?.get(clientId);
  if (hosted) return withRegisteredRedirect(hosted, requestedRedirectUri);

  const url = parseClientIdUrl(clientId);
  if (!url) {
    return {
      ok: false,
      error: { code: 'INVALID_CLIENT_ID_URL', detail: 'client_id must be an absolute HTTPS URL' },
    };
  }
  if (!options.skipDnsCheck) {
    const addressError = await assertPublicHost(url);
    if (addressError) return { ok: false, error: addressError };
  }

  let response: Response;
  try {
    response = await fetchImpl(url, {
      redirect: 'error',
      signal: AbortSignal.timeout(timeoutMs),
      headers: { accept: 'application/json' },
    });
  } catch (error) {
    return {
      ok: false,
      error: { code: 'FETCH_FAILED', detail: `Failed to fetch client metadata: ${String(error)}` },
    };
  }
  if (!response.ok) {
    return {
      ok: false,
      error: {
        code: 'FETCH_FAILED',
        detail: `Client metadata endpoint answered ${response.status}`,
      },
    };
  }

  const declaredLength = Number(response.headers.get('content-length') ?? '0');
  if (declaredLength > maxBytes) {
    return {
      ok: false,
      error: { code: 'DOCUMENT_TOO_LARGE', detail: `Document exceeds ${maxBytes} bytes` },
    };
  }
  const raw = await readCapped(response, maxBytes);
  if (raw === null) {
    return {
      ok: false,
      error: { code: 'DOCUMENT_TOO_LARGE', detail: `Document exceeds ${maxBytes} bytes` },
    };
  }
  if (raw instanceof Error) {
    return {
      ok: false,
      error: { code: 'FETCH_FAILED', detail: `Failed to read client metadata: ${String(raw)}` },
    };
  }

  const result = parseDocument(raw, clientId);
  if (!result.ok) return result;
  return withRegisteredRedirect(result.document, requestedRedirectUri);
}
