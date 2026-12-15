import { describe, expect, it } from 'vitest';
import { consentLocaleOf, escapeHtml, formActionOf, shownAddress } from '../src/consent.js';

describe('the language of the page asking for consent', () => {
  it('follows the language the browser prefers of the two the interface speaks', () => {
    expect(consentLocaleOf('pt-BR,pt;q=0.9,en;q=0.8')).toBe('pt_BR');
    expect(consentLocaleOf('en-US,en;q=0.9,pt-BR;q=0.8')).toBe('en_US');
    expect(consentLocaleOf('fr-FR,pt;q=0.5,en;q=0.4')).toBe('pt_BR');
    expect(consentLocaleOf('pt;q=0')).toBe('en_US');
    expect(consentLocaleOf(undefined)).toBe('en_US');
    expect(consentLocaleOf('de')).toBe('en_US');
  });
});

describe('what the page shows of a client', () => {
  it('escapes text for an element and a quoted attribute alike', () => {
    expect(escapeHtml(`<a href="x" title='y'>&</a>`)).toBe(
      '&lt;a href=&quot;x&quot; title=&#39;y&#39;&gt;&amp;&lt;/a&gt;',
    );
  });

  it('names an https address by its host and port, with no path or credentials, an IDN as punycode', () => {
    expect(shownAddress('https://user:pw@Client.Example.com:8443/m.json?x=1')).toBe(
      'client.example.com:8443',
    );
    expect(shownAddress('https://client.example.com/m.json')).toBe('client.example.com');
    expect(shownAddress('https://exаmple.com/c.json')).toBe('xn--exmple-4nf.com');
  });

  it('shows the scheme of any address that is not https', () => {
    expect(shownAddress('http://127.0.0.1:53682/callback')).toBe('http://127.0.0.1:53682');
    expect(shownAddress('http://evil.example/cb')).toBe('http://evil.example');
    expect(shownAddress('cursor://anysphere.cursor-mcp/oauth/callback')).toBe(
      'cursor://anysphere.cursor-mcp',
    );
    expect(shownAddress('com.example.app:/oauth')).toBe('com.example.app:');
  });
});

describe('where the answer to the page may land', () => {
  it('names this host and the redirect URI the 303 sends the browser to, and nothing more', () => {
    expect(formActionOf('https://claude.ai/api/mcp/auth_callback?x=1')).toBe(
      "'self' https://claude.ai",
    );
    expect(formActionOf('http://127.0.0.1:53682/callback')).toBe("'self' http://127.0.0.1:53682");
    expect(formActionOf('cursor://anysphere.cursor-mcp/oauth/callback')).toBe("'self' cursor:");
    expect(formActionOf('not a url')).toBe("'self'");
    expect(formActionOf('http://[::1]:53682/callback')).toBe("'self' http:");
  });
});
