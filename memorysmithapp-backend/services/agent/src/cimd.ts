/**
 * Client ID Metadata Documents (CIMD) support for the authorization proxy.
 *
 * Under CIMD the OAuth client_id IS an HTTPS URL that serves a JSON document
 * describing the client. Before any redirect, the proxy fetches and validates
 * that document (ADR-009):
 *   - the client_id must be an HTTPS URL;
 *   - the URL must not resolve to a private or otherwise non-public address
 *     (anti-SSRF), checked inside the one resolution the connection uses, so
 *     the address checked is the address connected to;
 *   - the document is capped in size and fetch time;
 *   - the client_id inside the document must be byte-identical to the URL;
 *   - the requested redirect_uri must be listed in the document, where loopback
 *     redirect URIs (RFC 8252) match with the port ignored;
 *   - a redirect_uri over plain http is accepted only on a loopback address
 *     (OAuth 2.1); https and the private-use schemes of native apps stay.
 */

import { lookup as dnsLookup } from 'node:dns/promises';
import type { LookupAddress, LookupOptions } from 'node:dns';
import { isIP } from 'node:net';
import { Agent, fetch as undiciFetch } from 'undici';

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

/**
 * Rejects a host that names a non-public place by itself: a local name or a
 * non-public IP literal. A name is resolved only once, by the connection, in
 * `pinnedLookup`.
 */
function assertPublicHost(url: URL): CimdError | null {
  const host = url.hostname.replace(/^\[|\]$/g, '');
  if (
    host === 'localhost' ||
    host.endsWith('.localhost') ||
    host.endsWith('.local') ||
    host.endsWith('.internal')
  ) {
    return { code: 'PRIVATE_ADDRESS', detail: `Host ${host} is not public` };
  }
  if (isIP(host) && isPrivateIp(host)) {
    return { code: 'PRIVATE_ADDRESS', detail: `IP ${host} is not public` };
  }
  return null;
}

/** Resolves a host name to every address it has. */
export type HostResolver = (hostname: string) => Promise<readonly LookupAddress[]>;

const resolveHost: HostResolver = (hostname) => dnsLookup(hostname, { all: true });

/** The code of the error the lookup fails with when a name lands on a non-public address. */
const PRIVATE_ADDRESS_CODE = 'ERR_CIMD_PRIVATE_ADDRESS';

type LookupCallback = (
  error: NodeJS.ErrnoException | null,
  address: string | LookupAddress[],
  family?: number,
) => void;

/**
 * The `lookup` of the socket that fetches a document: it resolves the name once,
 * refuses it when any of its addresses is not public, and hands the socket the
 * very addresses it checked, so nothing resolves the name again between the
 * check and the connection. TLS still verifies the certificate against the
 * name, which stays the SNI and the Host.
 */
export function pinnedLookup(
  resolve: HostResolver = resolveHost,
  isRefused: (address: string) => boolean = isPrivateIp,
) {
  return (hostname: string, options: LookupOptions, callback: LookupCallback): void => {
    resolve(hostname).then(
      (resolved) => {
        const wanted = resolved.filter(
          (entry) => !options.family || options.family === entry.family,
        );
        const refused = resolved.find((entry) => isRefused(entry.address));
        if (refused) {
          const error: NodeJS.ErrnoException = new Error(
            `Host ${hostname} resolves to non-public address ${refused.address}`,
          );
          error.code = PRIVATE_ADDRESS_CODE;
          callback(error, '');
          return;
        }
        const [first] = wanted;
        if (!first) {
          const error: NodeJS.ErrnoException = new Error(`Host ${hostname} has no address`);
          error.code = 'ENOTFOUND';
          callback(error, '');
          return;
        }
        if (options.all)
          callback(
            null,
            wanted.map((entry) => ({ ...entry })),
          );
        else callback(null, first.address, first.family);
      },
      (error: unknown) => {
        callback(error instanceof Error ? error : new Error(String(error)), '');
      },
    );
  };
}

/** The refusal of `pinnedLookup`, wherever fetch wrapped it in the error it threw. */
function privateAddressIn(error: unknown): string | null {
  for (let current = error, depth = 0; current && depth < 5; depth++) {
    if (typeof current !== 'object') return null;
    const { code, message, cause } = current as {
      code?: unknown;
      message?: unknown;
      cause?: unknown;
    };
    if (code === PRIVATE_ADDRESS_CODE) return String(message);
    current = cause;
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
  /** Skip the check of the host's name and IP literal (used by unit tests that stub fetch). */
  skipDnsCheck?: boolean;
  /**
   * How the host's name resolves when the document is fetched for real, with
   * no `fetchImpl` (tests point a name at an address of their own).
   */
  resolve?: HostResolver;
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
    const addressError = assertPublicHost(url);
    if (addressError) return { ok: false, error: addressError };
  }

  if (options.fetchImpl) return fetchDocument(url, clientId, requestedRedirectUri, options);
  // One connection, whose socket resolves the name through the check.
  const dispatcher = new Agent({ connect: { lookup: pinnedLookup(options.resolve) } });
  const fetchImpl = ((input: URL, init: RequestInit) =>
    undiciFetch(input, { ...(init as object), dispatcher })) as unknown as typeof fetch;
  try {
    return await fetchDocument(url, clientId, requestedRedirectUri, { ...options, fetchImpl });
  } finally {
    await dispatcher.destroy().catch(() => undefined);
  }
}

/** Fetches the document at `url` and validates it, with the redirect_uri requested. */
async function fetchDocument(
  url: URL,
  clientId: string,
  requestedRedirectUri: string,
  options: FetchClientMetadataOptions,
): Promise<CimdResult> {
  const {
    fetchImpl = fetch,
    timeoutMs = FETCH_TIMEOUT_MS,
    maxBytes = MAX_DOCUMENT_BYTES,
  } = options;
  let response: Response;
  try {
    response = await fetchImpl(url, {
      redirect: 'error',
      signal: AbortSignal.timeout(timeoutMs),
      headers: { accept: 'application/json' },
    });
  } catch (error) {
    const privateAddress = privateAddressIn(error);
    if (privateAddress)
      return { ok: false, error: { code: 'PRIVATE_ADDRESS', detail: privateAddress } };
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
