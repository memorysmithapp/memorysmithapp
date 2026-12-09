/**
 * Client ID Metadata Documents this host publishes for clients that publish
 * none of their own (#665).
 *
 * A client such as Muse registers neither through CIMD nor dynamically: its
 * form asks the person for a Client ID. The agent serves, under its own
 * origin, the document such a client would have published, and the URL of
 * that document is the Client ID the person pastes. CIMD stays the only
 * mechanism (ADR-009): `/authorize` validates these documents as it validates
 * any other, and only skips fetching what it serves itself.
 */

import type { ClientMetadataDocument } from './cimd.js';

/** Where a hosted document is served, under the agent's origin. */
export const HOSTED_CLIENTS_PATH = '/clients';

interface HostedClient {
  readonly clientName: string;
  readonly redirectUris: readonly string[];
}

/** The clients whose document this host publishes, by the name of its file. */
const HOSTED_CLIENTS: Readonly<Record<string, HostedClient>> = {
  'muse-ai': {
    clientName: 'Muse',
    redirectUris: ['https://agent.meta.ai/api/hatch/oauth/callback'],
  },
};

/** The URL a hosted document is served at, which is also its `client_id`. */
export function hostedClientId(publicOrigin: string, name: string): string {
  return `${publicOrigin}${HOSTED_CLIENTS_PATH}/${name}.json`;
}

/** The document published under `name`, or `undefined` when there is none. */
export function hostedClientDocument(
  publicOrigin: string,
  name: string,
): ClientMetadataDocument | undefined {
  const client = Object.hasOwn(HOSTED_CLIENTS, name) ? HOSTED_CLIENTS[name] : undefined;
  if (!client) return undefined;
  return {
    client_id: hostedClientId(publicOrigin, name),
    client_name: client.clientName,
    redirect_uris: [...client.redirectUris],
  };
}

/** Every document this host publishes, by its `client_id`. */
export function hostedClientDocuments(
  publicOrigin: string,
): ReadonlyMap<string, ClientMetadataDocument> {
  const documents = new Map<string, ClientMetadataDocument>();
  for (const name of Object.keys(HOSTED_CLIENTS)) {
    const document = hostedClientDocument(publicOrigin, name);
    if (document) documents.set(document.client_id, document);
  }
  return documents;
}
