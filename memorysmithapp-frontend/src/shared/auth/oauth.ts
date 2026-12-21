// The ONE module that knows the identity provider.
//
// It speaks OAuth 2.1 with PKCE directly against the Cognito hosted UI, with
// no SDK: the flow is three fetches and a redirect, and keeping it explicit is
// what makes the token lifecycle readable.
//
// The subscription_id and subscription_status claims arrive already signed,
// injected by the pre-token-generation trigger (INV-02). The SPA never sends a
// subscription anywhere; it only ever reads what the token says.

export interface AuthConfig {
  readonly domain: string;
  readonly clientId: string;
  readonly redirectUri: string;
  readonly scopes: string;
  /**
   * The language the sign-in page opens in, as the provider spells it. The
   * person already chose a language in the product, and being handed to a
   * page in another one is the seam showing (RN of no rule, just courtesy).
   */
  readonly lang: string;
  /**
   * The organization's provider to go straight to, as `identity_provider`,
   * when it is the only way in (#395); null opens the pool's own page.
   */
  readonly identityProvider: string | null;
}

export interface Tokens {
  readonly accessToken: string;
  readonly idToken: string;
  readonly refreshToken: string | null;
  readonly expiresAt: number;
}

export interface TokenClaims {
  readonly sub: string;
  readonly email?: string;
  readonly name?: string;
  readonly subscriptionId?: string;
  readonly subscriptionStatus?: string;
  readonly groups: string[];
  /**
   * Whether the account is held through the organization's identity provider
   * (#395): the ID token names the identities linked to it. Such an account
   * has no password of MemorySmith to change.
   */
  readonly federated: boolean;
}

const VERIFIER_KEY = 'memorysmith.pkce';
const TOKENS_KEY = 'memorysmith.tokens';

function base64Url(bytes: Uint8Array): string {
  return btoa(String.fromCharCode(...bytes))
    .replace(/\+/g, '-')
    .replace(/\//g, '_')
    .replace(/=+$/, '');
}

async function challengeFor(verifier: string): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(verifier));
  return base64Url(new Uint8Array(digest));
}

/**
 * Sends the browser to the hosted UI, remembering the PKCE verifier.
 *
 * `chooseAccount` asks the provider the person picks to let them choose the
 * account, `prompt=select_account`, which the pool forwards to Google and
 * Microsoft (#705). It is sent when the person signed out or asked to sign in
 * again, never on a first arrival: a provider that remembers an account
 * otherwise signs the same one straight back in, and nothing on the way lets
 * the person take another.
 */
export async function beginSignIn(
  config: AuthConfig,
  options: { readonly chooseAccount?: boolean } = {},
): Promise<void> {
  // A sign-in started while the page leaves for the logout would replace it.
  if (leaving) return;
  const verifier = base64Url(crypto.getRandomValues(new Uint8Array(32)));
  sessionStorage.setItem(VERIFIER_KEY, verifier);

  const url = new URL(`${config.domain}/oauth2/authorize`);
  url.searchParams.set('response_type', 'code');
  url.searchParams.set('client_id', config.clientId);
  url.searchParams.set('redirect_uri', config.redirectUri);
  url.searchParams.set('scope', config.scopes);
  url.searchParams.set('code_challenge', await challengeFor(verifier));
  url.searchParams.set('code_challenge_method', 'S256');
  url.searchParams.set('lang', config.lang);
  if (config.identityProvider) url.searchParams.set('identity_provider', config.identityProvider);
  if (options.chooseAccount) url.searchParams.set('prompt', 'select_account');
  window.location.assign(url.toString());
}

/**
 * What the identity provider said, in the words a person reads. A refusal of
 * the first federated sign-in comes back wrapped by Cognito as
 * `PreSignUp failed with error <message>.` (#395): the wrapping is the
 * provider's, the message is ours, and only the message is shown.
 */
export function readableFailure(raw: string): string {
  const wrapped = /^PreSignUp failed with error (.*?)\.?\s*$/s.exec(raw.trim());
  return wrapped?.[1] ? `${wrapped[1]}.` : raw;
}

/**
 * Why a sign-in did not complete. The failures the product knows are named,
 * so the page says them in the person's language (#730); any other keeps the
 * provider's own text.
 */
export type SignInFailure =
  | { readonly kind: 'declined' }
  | { readonly kind: 'notStarted' }
  | { readonly kind: 'codeRefused' }
  | { readonly kind: 'unavailable' }
  | { readonly kind: 'provider'; readonly message: string };

/** A failure of the exchange of the code, carrying which one it was. */
export class SignInFailed extends Error {
  constructor(readonly failure: SignInFailure) {
    super(failure.kind === 'provider' ? failure.message : failure.kind);
    this.name = 'SignInFailed';
  }
}

/**
 * The errors of OAuth that say the provider could not answer now, rather than
 * that anybody refused anything: a new attempt may well pass (#733).
 */
const UNAVAILABLE = ['server_error', 'temporarily_unavailable'];

/**
 * The failure the provider sent back to the callback. A person who declines
 * the provider's consent screen comes back as `access_denied`: bare from a
 * provider that sends no description, and from Microsoft through Cognito as
 * `<description>; error=access_denied` (#730). A provider that failed comes
 * back the same two ways as `server_error` or `temporarily_unavailable`, which
 * Cognito forwards as `Error response from Identity Provider; error=server_error`
 * (#733).
 */
export function callbackFailure(
  error: string | null,
  description: string | null,
): SignInFailure | null {
  if (description !== null && description.trim() !== '') {
    const text = description.trim();
    const forwarded = /(?:^|[;\s])error=([a-z_]+)$/.exec(text)?.[1];
    const named = forwarded ?? text;
    if (named === 'access_denied') return { kind: 'declined' };
    if (UNAVAILABLE.includes(named)) return { kind: 'unavailable' };
    return { kind: 'provider', message: readableFailure(text) };
  }
  if (error === null || error.trim() === '') return null;
  const named = error.trim();
  if (named === 'access_denied') return { kind: 'declined' };
  if (UNAVAILABLE.includes(named)) return { kind: 'unavailable' };
  return { kind: 'provider', message: error };
}

/**
 * Marks that this attempt already started the sign-in again after the
 * provider failed (#733), so a provider that keeps failing reaches the person
 * as a message instead of a loop. It lives in sessionStorage, as the loop
 * guard of the sign-in screen does, because it is about this visit.
 */
const RETRIED_KEY = 'memorysmith.signin.retried';

/**
 * Whether a sign-in the provider failed may start again on its own: once, and
 * then not until a sign-in completes. Without storage it never retries, since
 * nothing could stop the second one.
 */
export function takeRetry(): boolean {
  try {
    if (sessionStorage.getItem(RETRIED_KEY) === 'yes') return false;
    sessionStorage.setItem(RETRIED_KEY, 'yes');
    return true;
  } catch {
    return false;
  }
}

/** Forgets the retry, once a sign-in completed. */
export function clearRetry(): void {
  try {
    sessionStorage.removeItem(RETRIED_KEY);
  } catch {
    // Nothing was kept, so there is nothing to forget.
  }
}

/** Exchanges the code for tokens. Called once, on the callback route. */
export async function completeSignIn(config: AuthConfig, code: string): Promise<Tokens> {
  const verifier = sessionStorage.getItem(VERIFIER_KEY);
  if (!verifier) throw new SignInFailed({ kind: 'notStarted' });

  const response = await fetch(`${config.domain}/oauth2/token`, {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      grant_type: 'authorization_code',
      client_id: config.clientId,
      redirect_uri: config.redirectUri,
      code,
      code_verifier: verifier,
    }),
  });
  sessionStorage.removeItem(VERIFIER_KEY);
  if (!response.ok) throw new SignInFailed({ kind: 'codeRefused' });

  return store(await response.json());
}

/**
 * A refresh the provider could not answer now (#525): the network, a 5xx, a
 * 429, a trigger that failed. The session is not gone, and nothing may end it
 * for this.
 */
export class RefreshUnavailable extends Error {
  constructor(reason: string) {
    super(`The session could not be renewed just now: ${reason}`);
    this.name = 'RefreshUnavailable';
  }
}

/**
 * Refreshes silently. Rotation is handled by the provider, not by us.
 *
 * It answers `null` only when the session is really gone: no refresh token
 * held, or the provider saying `invalid_grant` — revoked, expired, or a user
 * disabled. Anything else throws `RefreshUnavailable` (#525): every non-OK
 * answer used to read as a dead session, so one 5xx in a burst of refreshes
 * sent a person who was using the product back to sign in.
 */
export async function refresh(config: AuthConfig): Promise<Tokens | null> {
  const current = readTokens();
  if (!current?.refreshToken) return null;

  let response: Response;
  try {
    response = await fetch(`${config.domain}/oauth2/token`, {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        grant_type: 'refresh_token',
        client_id: config.clientId,
        refresh_token: current.refreshToken,
      }),
    });
  } catch {
    throw new RefreshUnavailable('the provider could not be reached');
  }
  if (response.ok) return store(await response.json());

  const answer = (await response.json().catch(() => null)) as { error?: unknown } | null;
  if (response.status === 400 && answer?.error === 'invalid_grant') return null;
  throw new RefreshUnavailable(`the provider answered ${response.status}`);
}

export function readTokens(): Tokens | null {
  const raw = localStorage.getItem(TOKENS_KEY);
  if (!raw) return null;
  try {
    return JSON.parse(raw) as Tokens;
  } catch {
    return null;
  }
}

export function clearTokens(): void {
  localStorage.removeItem(TOKENS_KEY);
}

/**
 * Persists what the token endpoint answered, KEEPING the refresh token when
 * the answer carries none.
 *
 * Cognito returns `refresh_token` on the authorization-code exchange and never
 * on a refresh, so a missing field means "the one you hold is still yours",
 * not "your credential was revoked". Writing `null` over it turned the first
 * silent refresh into the last one: the access token lives an hour, the
 * refresh token thirty days, and the second hour found nothing to refresh
 * with.
 */
function store(payload: unknown): Tokens {
  const body = payload as {
    access_token: string;
    id_token: string;
    refresh_token?: string;
    expires_in: number;
  };
  const tokens: Tokens = {
    accessToken: body.access_token,
    idToken: body.id_token,
    refreshToken: body.refresh_token ?? readTokens()?.refreshToken ?? null,
    expiresAt: Date.now() + body.expires_in * 1000,
  };
  localStorage.setItem(TOKENS_KEY, JSON.stringify(tokens));
  return tokens;
}

/**
 * Keeps the session a password change handed back (#331): ending every other
 * session revoked the refresh token of this one too, so the API signed it in
 * again and answered its tokens, which take the place of the ones held.
 */
export function adoptSession(session: {
  readonly accessToken: string;
  readonly idToken: string;
  readonly refreshToken: string;
  readonly expiresIn: number;
}): Tokens {
  return store({
    access_token: session.accessToken,
    id_token: session.idToken,
    refresh_token: session.refreshToken,
    expires_in: session.expiresIn,
  });
}

/**
 * Reads the claims WITHOUT verifying the signature, which is correct here and
 * would not be on the server: the browser is showing them to their own owner,
 * and every decision that matters is taken by the backend against the signed
 * token it receives.
 */
export function claimsOf(token: string): TokenClaims | null {
  const [, payload] = token.split('.');
  if (!payload) return null;
  try {
    const decoded = JSON.parse(atob(payload.replace(/-/g, '+').replace(/_/g, '/'))) as Record<
      string,
      unknown
    >;
    return {
      sub: String(decoded['sub'] ?? ''),
      email: typeof decoded['email'] === 'string' ? decoded['email'] : undefined,
      name: typeof decoded['name'] === 'string' ? decoded['name'] : undefined,
      subscriptionId:
        typeof decoded['subscription_id'] === 'string' ? decoded['subscription_id'] : undefined,
      subscriptionStatus:
        typeof decoded['subscription_status'] === 'string'
          ? decoded['subscription_status']
          : undefined,
      groups: Array.isArray(decoded['cognito:groups'])
        ? (decoded['cognito:groups'] as unknown[]).map(String)
        : [],
      federated: Array.isArray(decoded['identities']) && decoded['identities'].length > 0,
    };
  } catch {
    return null;
  }
}

/**
 * Whether this page is on its way to the logout of the pool.
 *
 * Between `signOut()` and the page going away, the screens are still alive:
 * a poll or a query leaves, finds no token, and the session that "expired"
 * sent the browser to the sign-in, replacing the navigation to `/logout`.
 * The pool's session was never ended, so the sign-in that followed took the
 * same account straight back, and signing out took two tries. Nothing may
 * navigate once this is raised; it is never lowered, because the page is
 * leaving.
 */
let leaving = false;

export function signingOut(): boolean {
  return leaving;
}

export function signOut(config: AuthConfig): void {
  leaving = true;
  clearTokens();
  const url = new URL(`${config.domain}/logout`);
  url.searchParams.set('client_id', config.clientId);
  url.searchParams.set('lang', config.lang);
  url.searchParams.set('logout_uri', new URL('/', config.redirectUri).toString());
  window.location.assign(url.toString());
}
