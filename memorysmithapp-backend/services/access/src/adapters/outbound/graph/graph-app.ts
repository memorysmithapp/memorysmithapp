/**
 * The app of the organization's provider, as Microsoft Graph knows it: the
 * client the installation signs in with, asking as itself through client
 * credentials with the secret `deliver` keeps for the provider.
 */

export interface GraphApp {
  readonly tenant: string;
  readonly clientId: string;
  /** The client secret, read when first needed. */
  readonly secret: () => Promise<string>;
}

interface Kept {
  readonly token: string;
  readonly until: number;
}

/** The tokens of each fetch, by app, kept until a minute before they expire. */
const kept = new WeakMap<typeof fetch, Map<string, Kept>>();

/** A token of the app for Graph, or null when the provider gives none. */
export async function graphTokenOf(
  app: GraphApp,
  signal: AbortSignal,
  fetchFn: typeof fetch,
  now: () => number = Date.now,
): Promise<string | null> {
  const key = `${app.tenant}/${app.clientId}`;
  const tokens = kept.get(fetchFn) ?? new Map<string, Kept>();
  kept.set(fetchFn, tokens);
  const held = tokens.get(key);
  if (held && held.until > now()) return held.token;

  const response = await fetchFn(
    `https://login.microsoftonline.com/${encodeURIComponent(app.tenant)}/oauth2/v2.0/token`,
    {
      method: 'POST',
      signal,
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        grant_type: 'client_credentials',
        client_id: app.clientId,
        client_secret: await app.secret(),
        scope: 'https://graph.microsoft.com/.default',
      }),
    },
  );
  if (!response.ok) return null;
  const body = (await response.json()) as { access_token?: unknown; expires_in?: unknown };
  if (typeof body.access_token !== 'string') return null;
  const seconds = typeof body.expires_in === 'number' ? body.expires_in : 0;
  if (seconds > 120) {
    tokens.set(key, { token: body.access_token, until: now() + (seconds - 60) * 1000 });
  }
  return body.access_token;
}
