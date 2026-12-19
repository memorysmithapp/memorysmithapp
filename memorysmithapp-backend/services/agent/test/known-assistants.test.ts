/**
 * The assistants MemorySmith knows, and how a client is matched with one
 * (#708, RN-AGT-088): by the host its document is published at and the host
 * its access is sent to, both over https.
 */

import { describe, expect, it } from 'vitest';
import { KNOWN_ASSISTANTS, knownAssistantOf, publishedHostOf } from '@memorysmithapp/contracts';

const CONNECTOR = 'mcp.memorysmith.app';
const match = (clientId: string, redirectUri: string) =>
  knownAssistantOf(clientId, redirectUri, CONNECTOR)?.name ?? null;

describe('a known assistant', () => {
  it('is matched by each entry of the list, at every host its access may go to', () => {
    for (const assistant of KNOWN_ASSISTANTS) {
      for (const host of assistant.sentTo) {
        expect(
          match(
            `https://${publishedHostOf(assistant, CONNECTOR)}/some/document.json`,
            `https://${host}/callback/abc123`,
          ),
        ).toBe(assistant.name);
      }
    }
  });

  it('is matched by the addresses the assistants were seen connecting with', () => {
    expect(
      match(
        'https://claude.ai/oauth/mcp-oauth-client-metadata',
        'https://claude.ai/api/mcp/auth_callback',
      ),
    ).toBe('Claude');
    expect(
      match(
        'https://accountlinking.google.com/clientidmetadata/user_bound_provider/user_bound_custom-mcp-1',
        'https://oauth-redirect.googleusercontent.com/r/project-1',
      ),
    ).toBe('Gemini');
    expect(
      match(
        'https://mcp.memorysmith.app/clients/muse-ai.json',
        'https://agent.meta.ai/api/hatch/oauth/callback',
      ),
    ).toBe('Muse');
  });

  it('is named by the list, whatever the client calls itself', () => {
    // The match takes no name at all: the name shown is the list's.
    expect(knownAssistantOf('https://grok.com/c.json', 'https://console.x.ai/cb', CONNECTOR)).toBe(
      KNOWN_ASSISTANTS.find((assistant) => assistant.key === 'grok'),
    );
  });
});

describe('a client that is not one', () => {
  it('sends its access to a host its assistant does not have', () => {
    expect(match('https://claude.ai/c.json', 'https://chatgpt.com/cb')).toBeNull();
    expect(match('https://claude.ai/c.json', 'https://evil.example/cb')).toBeNull();
    expect(match('https://claude.ai/c.json', 'https://claude.ai.evil.example/cb')).toBeNull();
    expect(match('https://claude.ai/c.json', 'https://sub.claude.ai/cb')).toBeNull();
  });

  it('is published at another host, or at the connector of another installation', () => {
    expect(match('https://claude.ai.example/c.json', 'https://claude.ai/cb')).toBeNull();
    expect(
      match('https://mcp.other.example/clients/muse-ai.json', 'https://agent.meta.ai/cb'),
    ).toBeNull();
  });

  it('uses http, another port or credentials anywhere, as Grok declares http://localhost:8787', () => {
    expect(match('https://grok.com/c.json', 'http://localhost:8787/callback')).toBeNull();
    expect(match('http://claude.ai/c.json', 'https://claude.ai/cb')).toBeNull();
    expect(match('https://claude.ai/c.json', 'http://claude.ai/cb')).toBeNull();
    expect(match('https://claude.ai:8443/c.json', 'https://claude.ai/cb')).toBeNull();
    expect(match('https://claude.ai/c.json', 'https://user@claude.ai/cb')).toBeNull();
    expect(match('not an address', 'https://claude.ai/cb')).toBeNull();
  });

  it('is matched with a host in any case, as an address names it', () => {
    expect(match('https://CLAUDE.AI/c.json', 'https://Claude.ai/cb')).toBe('Claude');
  });
});
