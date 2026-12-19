/**
 * The assistants MemorySmith knows (#708, RN-AGT-088, RN-AGT-090): each one by
 * the host its Client ID Metadata Document is published at and the hosts its
 * access may be sent to, every entry seen in a real connection.
 *
 * The connector's consent page reads it to tell the person whether the client
 * they are allowing is where MemorySmith expects it, and the About page shows
 * it, so both say the same thing. The match is on hosts over https, never on
 * the whole address: ChatGPT and Gemini carry an identifier of the connection
 * in the path. A client the list does not hold is never refused: the page asks
 * the person for a deliberate consent instead (RN-AGT-090).
 */

export type KnownAssistantKey = 'claude' | 'chatgpt' | 'gemini' | 'grok' | 'muse';

export interface KnownAssistant {
  readonly key: KnownAssistantKey;
  /** The name MemorySmith gives it, which is the one the consent page shows. */
  readonly name: string;
  /**
   * The host its document is published at, or `connector` for the one the
   * connector's own host publishes for it (RN-AGT-087).
   */
  readonly publishedAt: string | 'connector';
  /** The hosts its access may be sent to. */
  readonly sentTo: readonly string[];
}

export const KNOWN_ASSISTANTS: readonly KnownAssistant[] = [
  { key: 'claude', name: 'Claude', publishedAt: 'claude.ai', sentTo: ['claude.ai'] },
  { key: 'chatgpt', name: 'ChatGPT', publishedAt: 'chatgpt.com', sentTo: ['chatgpt.com'] },
  {
    key: 'gemini',
    name: 'Gemini',
    // Google hosts the document of every Gemini connection (#685), and the
    // sandbox and test hosts are the ones that document declares beside the
    // first.
    publishedAt: 'accountlinking.google.com',
    sentTo: [
      'oauth-redirect.googleusercontent.com',
      'oauth-redirect-sandbox.googleusercontent.com',
      'oauth-redirect-test.googleusercontent.com',
    ],
  },
  // Grok's document also declares http://localhost:8787, which is not https
  // and so never matches.
  { key: 'grok', name: 'Grok', publishedAt: 'grok.com', sentTo: ['grok.com', 'console.x.ai'] },
  { key: 'muse', name: 'Muse', publishedAt: 'connector', sentTo: ['agent.meta.ai'] },
];

/** The host an assistant's document is published at, under this connector's host. */
export function publishedHostOf(assistant: KnownAssistant, connectorHost: string): string {
  return assistant.publishedAt === 'connector' ? connectorHost : assistant.publishedAt;
}

/** The host of an https address, its port included when it names one; null for anything else. */
function httpsHost(address: string): string | null {
  try {
    const url = new URL(address);
    return url.protocol === 'https:' && url.username === '' && url.password === ''
      ? url.host
      : null;
  } catch {
    return null;
  }
}

/**
 * The assistant a client is, when its document is published at the host the
 * list holds for it and its access goes to one of that assistant's hosts, both
 * over https; null for anything else. `connectorHost` is the host of this
 * installation's connector, where Muse's document is published.
 */
export function knownAssistantOf(
  clientId: string,
  redirectUri: string,
  connectorHost: string,
): KnownAssistant | null {
  const published = httpsHost(clientId);
  const sent = httpsHost(redirectUri);
  if (!published || !sent) return null;
  return (
    KNOWN_ASSISTANTS.find(
      (assistant) =>
        publishedHostOf(assistant, connectorHost.toLowerCase()) === published &&
        assistant.sentTo.includes(sent),
    ) ?? null
  );
}
