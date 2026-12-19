import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { KNOWN_ASSISTANTS } from '@memorysmithapp/contracts';
import { LOCKUP_SVG } from '../src/consent-brand.js';
import {
  AGREEMENT_WORDS,
  ARMING_DELAY_MS,
  consentLocaleOf,
  escapeHtml,
  isAgreement,
  renderConsentPage,
  shownAddress,
} from '../src/consent.js';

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

describe('Allow, while it waits for the person (#687)', () => {
  const claude = KNOWN_ASSISTANTS.find((assistant) => assistant.key === 'claude') ?? null;
  const page = (locale: 'en_US' | 'pt_BR', known = claude) =>
    renderConsentPage({
      locale,
      clientId: 'https://claude.ai/oauth/mcp-oauth-client-metadata',
      clientName: 'Claude',
      redirectUri: 'https://claude.ai/api/mcp/auth_callback',
      known,
      state: 'state',
      consent: 'consent',
      nonce: 'n0nce',
    });

  it('starts disabled, with a line saying what turns it on', () => {
    expect(page('en_US')).toContain('value="allow" class="allow" disabled');
    expect(page('en_US')).toContain(
      '<p class="hint" data-consent="hint" aria-live="polite">Allow turns on a moment after you move the pointer over this page.</p>',
    );
    expect(page('pt_BR')).toContain('O Permitir é liberado um instante depois');
  });

  it('waits for the word too when the client is none MemorySmith knows (RN-AGT-090)', () => {
    const unknown = page('en_US', null);
    expect(unknown).toContain('Type <strong class="word">AGREE</strong> in the field above');
    const script = unknown.split('<script nonce="n0nce">')[1] ?? '';
    expect(script).toContain('["AGREE","CONCORDO"]');
    expect(script).toContain("addEventListener('input',sync)");
    expect(page('pt_BR', null)).toContain(
      'Digite <strong class="word">CONCORDO</strong> no campo acima',
    );
  });

  it('answers a click that fell on it too early, in the language of the page', () => {
    expect(page('en_US')).toContain('click it again');
    expect(page('pt_BR')).toContain('clique de novo');
  });

  it('keeps the wait, started only by a gesture on the page while it has the focus', () => {
    const script = page('en_US').split('<script nonce="n0nce">')[1] ?? '';
    expect(script).toContain(`},${ARMING_DELAY_MS})`);
    expect(script).toContain('document.hasFocus()');
    expect(script).not.toMatch(/addEventListener\('(focus|pageshow)'/);
  });
});

describe('the word that allows a client MemorySmith does not know (RN-AGT-090)', () => {
  it('is AGREE or CONCORDO, in either language, its case and the spaces around it ignored', () => {
    expect(AGREEMENT_WORDS).toEqual({ en_US: 'AGREE', pt_BR: 'CONCORDO' });
    for (const typed of ['AGREE', 'agree', ' Agree ', 'concordo', 'CONCORDO']) {
      expect(isAgreement(typed)).toBe(true);
    }
    for (const typed of ['', 'agreed', 'concordo!', 'yes', undefined, 42]) {
      expect(isAgreement(typed)).toBe(false);
    }
  });
});

describe('what the page wears of the sign-in (#708)', () => {
  it('carries the lockup the managed login shows, byte for byte', () => {
    const branding = readFileSync(
      new URL('../../../../memorysmithapp-infra/branding/lockup-light.svg', import.meta.url),
      'utf8',
    );
    expect(LOCKUP_SVG).toBe(branding);
  });
});
