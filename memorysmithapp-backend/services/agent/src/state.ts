/**
 * HMAC-signed values the proxy hands to a client and reads back (ADR-009).
 *
 * The proxy is stateless: everything needed to finish a leg travels inside what
 * the client carries, signed so it cannot be forged, and stamped so it expires.
 * There are three of them, told apart by a kind inside the signature, so none
 * can be presented as another:
 *
 *  - the STATE correlates the client leg and the Cognito leg of the
 *    authorization, and carries the connector validated at /authorize;
 *  - the CONSENT is what the page /callback shows posts back to /callback:
 *    Cognito's code and where it goes, held until the person allows or denies
 *    that connector, and bound to the state of its flow (RN-AGT-088). Only the
 *    page that showed this flow to this person holds it, which is what keeps
 *    another page from posting the answer;
 *  - the CODE the client receives on its redirect is not Cognito's but a sealed
 *    one, holding Cognito's code together with the connector it was validated
 *    for. It is what keeps a client from validating one identity at /authorize
 *    and claiming another at /token.
 *
 * Signed, not encrypted. Whoever reads a sealed code learns a Cognito code that
 * is useless without the PKCE verifier, and a token obtained from Cognito
 * directly, around the proxy, was bound to no connector and cannot write.
 */

import { createHmac, timingSafeEqual } from 'node:crypto';

export interface ProxyState {
  /** CIMD client_id (the HTTPS URL identifying the connector). */
  clientId: string;
  /** The client_name of its metadata document, when the document declares one. */
  clientName?: string;
  /** The redirect_uri requested by the client, already validated against its CIMD document. */
  redirectUri: string;
  /** The state value the client originally sent, echoed back on the final redirect. */
  clientState?: string;
  /** Unix epoch milliseconds when this state was minted. */
  issuedAt: number;
}

export interface SealedCode {
  /** The authorization code Cognito issued to the proxy. */
  code: string;
  /** The CIMD client_id validated at /authorize, the only client that may redeem it. */
  clientId: string;
  clientName?: string;
  /**
   * Where the person allowed the client, when those addresses matched no
   * assistant MemorySmith knows (#708, RN-AGT-090): the connection says so.
   */
  unexpectedAddresses?: { publishedAt: string; sentTo: string };
  /** Unix epoch milliseconds when this code was sealed. */
  issuedAt: number;
}

/**
 * What /callback holds while the person decides: the connector the state
 * carries, the code Cognito issued, and the signature of the state of the flow
 * it was issued in, which the answer has to bring back with it.
 */
export interface ConsentGrant {
  /** The authorization code Cognito issued to the proxy. */
  code: string;
  clientId: string;
  clientName?: string;
  redirectUri: string;
  clientState?: string;
  /** The signature of the state this consent was issued for. */
  flow: string;
  /** Unix epoch milliseconds when the page asking for consent was served. */
  issuedAt: number;
}

const STATE_TTL_MS = 10 * 60 * 1000;
/** Cognito's authorization code lives five minutes, and the sealed one no longer. */
const CODE_TTL_MS = 5 * 60 * 1000;
/** The consent holds Cognito's code, so it lives no longer than that code either. */
const CONSENT_TTL_MS = 5 * 60 * 1000;

type Kind = 'state' | 'code' | 'consent';

const base64url = (buffer: Buffer): string => buffer.toString('base64url');

function sign(payload: string, secret: string): string {
  return base64url(createHmac('sha256', secret).update(payload).digest());
}

function seal(kind: Kind, value: object, secret: string): string {
  const payload = base64url(Buffer.from(JSON.stringify({ ...value, kind }), 'utf8'));
  return `${payload}.${sign(payload, secret)}`;
}

/** The signed fields, when the signature holds and the kind is the one expected. */
function open(kind: Kind, encoded: string, secret: string): Record<string, unknown> | null {
  const separator = encoded.lastIndexOf('.');
  if (separator <= 0) return null;
  const payload = encoded.slice(0, separator);
  const signature = encoded.slice(separator + 1);
  const expected = sign(payload, secret);
  const signatureBuffer = Buffer.from(signature);
  const expectedBuffer = Buffer.from(expected);
  if (
    signatureBuffer.length !== expectedBuffer.length ||
    !timingSafeEqual(signatureBuffer, expectedBuffer)
  ) {
    return null;
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8'));
  } catch {
    return null;
  }
  if (typeof parsed !== 'object' || parsed === null) return null;
  const fields = parsed as Record<string, unknown>;
  return fields['kind'] === kind ? fields : null;
}

const optionalText = (value: unknown): string | undefined =>
  typeof value === 'string' ? value : undefined;

export function encodeState(state: ProxyState, secret: string): string {
  return seal('state', state, secret);
}

export function decodeState(
  encoded: string,
  secret: string,
  now: number = Date.now(),
): ProxyState | null {
  const state = open('state', encoded, secret);
  if (!state) return null;
  if (typeof state['clientId'] !== 'string' || typeof state['redirectUri'] !== 'string')
    return null;
  if (typeof state['issuedAt'] !== 'number') return null;
  if (now - state['issuedAt'] > STATE_TTL_MS) return null;
  const clientName = optionalText(state['clientName']);
  const clientState = optionalText(state['clientState']);
  return {
    clientId: state['clientId'],
    ...(clientName === undefined ? {} : { clientName }),
    redirectUri: state['redirectUri'],
    clientState,
    issuedAt: state['issuedAt'],
  };
}

export function sealCode(code: SealedCode, secret: string): string {
  return seal('code', code, secret);
}

export function unsealCode(
  encoded: string,
  secret: string,
  now: number = Date.now(),
): SealedCode | null {
  const code = open('code', encoded, secret);
  if (!code) return null;
  if (typeof code['code'] !== 'string' || typeof code['clientId'] !== 'string') return null;
  if (typeof code['issuedAt'] !== 'number') return null;
  if (now - code['issuedAt'] > CODE_TTL_MS) return null;
  const clientName = optionalText(code['clientName']);
  const unexpected = code['unexpectedAddresses'] as Record<string, unknown> | undefined;
  const publishedAt = optionalText(unexpected?.['publishedAt']);
  const sentTo = optionalText(unexpected?.['sentTo']);
  return {
    code: code['code'],
    clientId: code['clientId'],
    ...(clientName === undefined ? {} : { clientName }),
    ...(publishedAt !== undefined && sentTo !== undefined
      ? { unexpectedAddresses: { publishedAt, sentTo } }
      : {}),
    issuedAt: code['issuedAt'],
  };
}

/** The part of a signed value that names its flow: its signature. */
export function flowOf(encodedState: string): string {
  return encodedState.slice(encodedState.lastIndexOf('.') + 1);
}

export function sealConsent(consent: ConsentGrant, secret: string): string {
  return seal('consent', consent, secret);
}

export function openConsent(
  encoded: string,
  secret: string,
  now: number = Date.now(),
): ConsentGrant | null {
  const consent = open('consent', encoded, secret);
  if (!consent) return null;
  if (
    typeof consent['code'] !== 'string' ||
    typeof consent['clientId'] !== 'string' ||
    typeof consent['redirectUri'] !== 'string' ||
    typeof consent['flow'] !== 'string' ||
    consent['flow'] === ''
  ) {
    return null;
  }
  if (typeof consent['issuedAt'] !== 'number') return null;
  if (now - consent['issuedAt'] > CONSENT_TTL_MS) return null;
  const clientName = optionalText(consent['clientName']);
  const clientState = optionalText(consent['clientState']);
  return {
    code: consent['code'],
    clientId: consent['clientId'],
    ...(clientName === undefined ? {} : { clientName }),
    redirectUri: consent['redirectUri'],
    ...(clientState === undefined ? {} : { clientState }),
    flow: consent['flow'],
    issuedAt: consent['issuedAt'],
  };
}
