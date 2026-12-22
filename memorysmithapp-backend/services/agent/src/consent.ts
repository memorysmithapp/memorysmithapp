/**
 * The page where a person allows or denies a connector (RN-AGT-088).
 *
 * The proxy accepts any client that publishes a Client ID Metadata Document,
 * so `/callback` stops here, and the code travels on only once the person
 * allows the client.
 *
 * What the page puts first is what the person can trust: the host the client
 * is published at and the host the access is sent to, with its scheme whenever
 * it is not https, and whether those are the addresses of an assistant
 * MemorySmith knows (#708). A known one is named by MemorySmith's list, never
 * by the name it gives itself; for anything else the name is the client's own
 * claim, shown as such and escaped like everything it says, and Allow waits
 * for the person to type a word (RN-AGT-090), which the answer checks again.
 *
 * It wears the sign-in it follows, the managed login (#708): its lockup, its
 * face, its card and its buttons, carried inside the page from
 * `consent-brand.ts`. The managed login is always light, and so is this page.
 *
 * It asks every time, and remembers no approval: a remembered one would let the
 * same link through again with a client the person once allowed, and
 * connecting is rare. It cannot name the account being connected, since the
 * proxy never holds the PKCE verifier and sees nobody before /token.
 *
 * The page loads nothing, runs only its own script, cannot be framed, is never cached,
 * and posts only to /callback, with the state of its flow. The decision travels
 * in the signed consent of `state.ts`, bound to that state, which is also what
 * makes the form impossible to forge from another page.
 */

import type { KnownAssistant } from '@memorysmithapp/contracts';
import { LOCKUP_SVG, OPEN_SANS_WOFF2 } from './consent-brand.js';

export type ConsentLocale = 'en_US' | 'pt_BR';

/**
 * The headers of the page. Its one script runs only under the nonce of the
 * response that served it. The referrer is kept to this host, `same-origin`
 * rather than `no-referrer`: under `no-referrer` a browser sends the POST of
 * the form with `Origin: null`, and the check of the origin of the answer would
 * then refuse the person's own answer. Across hosts it sends nothing, so the
 * code in the address of the page never reaches the client's.
 *
 * It declares no `form-action` (#686). A browser holds every redirect that
 * follows a form to that directive, not only the first, so naming the host of
 * the redirect URI let the 303 through and stranded a client whose callback
 * goes on to another host of its own, as Google's account linking does for
 * Gemini. The page's one form posts to this host by its markup, and nothing on
 * the page is the client's but escaped text, so no other form can appear.
 *
 * Its face travels inside it as a `data:` font, which is all `font-src`
 * admits (#708); the lockup is inline SVG, so no image is admitted at all.
 */
export function consentPageHeaders(nonce: string): Record<string, string> {
  return {
    'content-type': 'text/html; charset=utf-8',
    'content-security-policy': `default-src 'none'; script-src 'nonce-${nonce}'; style-src 'unsafe-inline'; font-src data:; frame-ancestors 'none'; base-uri 'none'`,
    'x-frame-options': 'DENY',
    'x-content-type-options': 'nosniff',
    'cache-control': 'no-store',
    'referrer-policy': 'same-origin',
  };
}

/** The language the person's browser prefers of the two the interface speaks. */
export function consentLocaleOf(acceptLanguage: string | undefined): ConsentLocale {
  let best: { locale: ConsentLocale; quality: number } | null = null;
  for (const entry of (acceptLanguage ?? '').split(',')) {
    const [tag = '', ...parameters] = entry.trim().split(';');
    const language = tag.trim().toLowerCase();
    const q = parameters.map((p) => p.trim()).find((p) => p.startsWith('q='));
    const quality = q ? Number(q.slice(2)) : 1;
    if (!Number.isFinite(quality) || quality <= 0) continue;
    const locale: ConsentLocale | null =
      language === 'pt' || language.startsWith('pt-')
        ? 'pt_BR'
        : language === 'en' || language.startsWith('en-')
          ? 'en_US'
          : null;
    if (locale && (!best || quality > best.quality)) best = { locale, quality };
  }
  return best?.locale ?? 'en_US';
}

const TEXTS = {
  en_US: {
    lang: 'en',
    title: 'Allow access to MemorySmith?',
    brand: 'MemorySmith.app',
    unnamed: 'An application',
    asks: 'asks for access to your MemorySmith account.',
    known: 'An assistant MemorySmith knows, at the addresses expected for it.',
    unexpected: 'These addresses match no assistant MemorySmith knows.',
    claimed: 'This name is chosen by the application itself. What you can trust is where it is:',
    publishedAt: 'Application published at',
    sentTo: 'Access will be sent to',
    loopback: '(this computer)',
    warning:
      'If you allow it, this application will be able to read and write your notebooks on your behalf: read, create, change and delete their content. Allow only if you started this connection yourself, from an application you know at these addresses.',
    agreement: 'To allow it anyway, type {word}',
    allow: 'Allow',
    deny: 'Deny',
    waiting: 'Allow turns on a moment after you move the pointer over this page.',
    again: 'Allow was not on yet when you clicked it: click it again.',
    typeWord: 'Type {word} in the field above to turn Allow on.',
  },
  pt_BR: {
    lang: 'pt-BR',
    title: 'Permitir o acesso ao MemorySmith?',
    brand: 'MemorySmith.app',
    unnamed: 'Um aplicativo',
    asks: 'pede acesso à sua conta do MemorySmith.',
    known: 'Um assistente que o MemorySmith conhece, nos endereços esperados para ele.',
    unexpected: 'Esses endereços não correspondem a nenhum assistente que o MemorySmith conhece.',
    claimed:
      'Esse nome é escolhido pelo próprio aplicativo. O que dá para confiar é onde ele está:',
    publishedAt: 'Aplicativo publicado em',
    sentTo: 'O acesso será enviado para',
    loopback: '(este computador)',
    warning:
      'Se você permitir, este aplicativo poderá ler e escrever nos seus cadernos em seu nome: ler, criar, alterar e excluir o conteúdo deles. Permita apenas se foi você quem iniciou esta conexão, a partir de um aplicativo que você conhece nesses endereços.',
    agreement: 'Para permitir mesmo assim, digite {word}',
    allow: 'Permitir',
    deny: 'Negar',
    waiting: 'O Permitir é liberado um instante depois que você move o ponteiro sobre esta página.',
    again: 'O Permitir ainda não estava liberado quando você clicou: clique de novo.',
    typeWord: 'Digite {word} no campo acima para liberar o Permitir.',
  },
} as const satisfies Record<ConsentLocale, Record<string, string>>;

/**
 * The word a person types to allow a client MemorySmith does not know
 * (RN-AGT-090), in the language of the page. The answer accepts either, its
 * case ignored: the page and its answer need not agree on a language.
 */
export const AGREEMENT_WORDS: Readonly<Record<ConsentLocale, string>> = {
  en_US: 'AGREE',
  pt_BR: 'CONCORDO',
};

/** Whether what the person typed is the word, in either language, its case ignored. */
export function isAgreement(typed: unknown): boolean {
  if (typeof typed !== 'string') return false;
  const word = typed.trim().toUpperCase();
  return Object.values(AGREEMENT_WORDS).includes(word);
}

/** Text made inert inside HTML, in an element or a quoted attribute alike. */
export function escapeHtml(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

/**
 * Where an address points, as a person reads it: its host, with its port, and
 * its scheme in front whenever it is not https, so `http://` or an
 * application's own scheme is never mistaken for a secure site. No path.
 */
export function shownAddress(url: string): string {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return url;
  }
  if (parsed.protocol === 'https:') return parsed.host;
  return parsed.host ? `${parsed.protocol}//${parsed.host}` : parsed.protocol;
}

const isLoopback = (redirectUri: string): boolean => {
  try {
    const url = new URL(redirectUri);
    return url.protocol === 'http:' && ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname);
  } catch {
    return false;
  }
};

/**
 * A control character, or a control of the direction of text, which would let
 * a name draw itself as another, or over the text around it.
 */
const isControl = (character: string): boolean => /[\p{Cc}\p{Cf}\u2028\u2029]/u.test(character);

/** The name a client claims, as the page shows it: no control, at most 100 characters. */
function claimedName(clientName: string | undefined): string {
  const shown = [...(clientName ?? '')]
    .filter((character) => !isControl(character))
    .join('')
    .trim();
  // Cut by code point, never through a surrogate pair.
  return [...shown].slice(0, 100).join('');
}

export interface ConsentPage {
  readonly locale: ConsentLocale;
  readonly clientId: string;
  readonly clientName?: string | undefined;
  readonly redirectUri: string;
  /**
   * The assistant MemorySmith knows at these addresses, or null when they
   * match none (#708), and the page then asks for the word.
   */
  readonly known: KnownAssistant | null;
  /** The state of the flow, which the answer carries back. */
  readonly state: string;
  /** The signed consent the form posts back. */
  readonly consent: string;
  /** The nonce of the response, the only one its script runs under. */
  readonly nonce: string;
}

/**
 * *Allow* starts disabled and is enabled only once the person has acted on this
 * page, and some time after: a click meant for another page, the second of a
 * double click that opened this one under the pointer, never lands on it. It
 * is disabled again whenever the page loses the focus.
 *
 * The page says so (#687): a line under the buttons tells that *Allow* is
 * waiting for the pointer, and a click that falls on it while it is still off,
 * which also starts the wait, is answered with "click it again" rather than
 * lost without a word. The wait itself is not shortened, nor started by the
 * focus alone, which a page opened under the pointer would get with no gesture.
 *
 * For a client MemorySmith does not know it also waits for the word typed in
 * its field (RN-AGT-090), and the line under the buttons asks for it.
 */
export const ARMING_DELAY_MS = 600;

/** A string as a literal of the page's script, unable to close its element. */
const scriptString = (text: string): string => JSON.stringify(text).replace(/</g, '\\u003c');

function armingScript(texts: {
  waiting: string;
  again: string;
  typeWord: string;
  words: readonly string[];
}): string {
  return `(function(){var b=document.querySelector('button.allow');var h=document.querySelector('[data-consent="hint"]');var f=document.querySelector('[data-consent="agreement"]');var w=${JSON.stringify(texts.words)};var t=0;var a=false;var m=false;
function ok(){return !f||w.indexOf(f.value.trim().toUpperCase())>=0}
function sync(){b.disabled=!(a&&ok());h.textContent=!b.disabled?(m?${scriptString(texts.again)}:''):!ok()?${scriptString(texts.typeWord)}:m?${scriptString(texts.again)}:${scriptString(texts.waiting)}}
function off(){clearTimeout(t);t=0;a=false;sync()}
function arm(){if(t||a||!document.hasFocus())return;t=setTimeout(function(){t=0;a=true;sync()},${ARMING_DELAY_MS})}
function missed(e){if(!b.disabled)return;var r=b.getBoundingClientRect();if(e.clientX>=r.left&&e.clientX<=r.right&&e.clientY>=r.top&&e.clientY<=r.bottom){m=true;sync()}}
document.addEventListener('pointerdown',missed,true);
['pointermove','pointerdown','keydown','touchstart'].forEach(function(e){document.addEventListener(e,arm,true)});
if(f)f.addEventListener('input',sync);
window.addEventListener('blur',off);document.addEventListener('visibilitychange',function(){if(document.hidden)off()});})();`;
}

/** The sentence with the word in its place, the word set apart. */
const withWord = (sentence: string, word: string): string =>
  escapeHtml(sentence).replace('{word}', `<strong class="word">${escapeHtml(word)}</strong>`);

/** A tick in a circle, the mark of a known assistant. */
const KNOWN_MARK =
  '<svg class="mark-icon" viewBox="0 0 20 20" aria-hidden="true"><circle cx="10" cy="10" r="10" fill="#16A34A"/><path d="M5.6 10.4l2.9 2.9 5.9-6.2" fill="none" stroke="#FFFFFF" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"/></svg>';

/** An exclamation in a circle, the mark of addresses no known assistant has. */
const ALERT_MARK =
  '<svg class="mark-icon" viewBox="0 0 20 20" aria-hidden="true"><circle cx="10" cy="10" r="10" fill="#FF8A2B"/><path d="M10 5v6.2" fill="none" stroke="#0E1526" stroke-width="2.2" stroke-linecap="round"/><circle cx="10" cy="14.6" r="1.3" fill="#0E1526"/></svg>';

/**
 * The look of the managed login, copied from
 * `memorysmithapp-infra/branding/managed-login.json` and from what the managed
 * login renders with it, as the password screen of the interface is (#214):
 * Papel behind a white card of 400 px with a radius of 12, the lockup at the
 * top, Tinta for headings and its soft tone for text, Azul cofre for the
 * primary button and the outline of the secondary, both 8 px round. On a
 * phone the card gives way to the white of the screen, as the managed login
 * does. The marks wear the brand's green and orange (#708).
 */
const STYLE = `@font-face{font-family:"Open Sans";font-style:normal;font-weight:400 700;font-display:swap;src:url(data:font/woff2;base64,${OPEN_SANS_WOFF2}) format("woff2")}
:root{color-scheme:light}
body{margin:0;background:#EDEFEC;color:#545D73;font-family:"Open Sans","Helvetica Neue",Roboto,Arial,sans-serif;font-size:14px;line-height:20px}
main{box-sizing:border-box;max-width:400px;margin:48px auto;padding:24px;background:#FFFFFF;border:1px solid #DCE0DA;border-radius:12px}
.logo{display:flex;justify-content:center;align-items:center;height:60px;margin:0 0 24px}
.logo svg{width:240px;height:auto;max-width:100%}
h1{margin:0;padding:5px 0;font-size:24px;line-height:30px;font-weight:700;color:#0E1526}
.asks{margin:4px 0 16px}
.name{font-weight:700;color:#0E1526;overflow-wrap:anywhere}
.mark{display:flex;gap:10px;align-items:flex-start;margin:0 0 16px;padding:10px 12px;border:2px solid;border-radius:12px;color:#0E1526}
.mark-icon{flex:none;width:20px;height:20px}
.mark p{margin:0}
.mark.known{border-color:#16A34A;background:#EEF8F1}
.mark.unexpected{border-color:#FF8A2B;background:#FFF4EA}
.claimed{margin:0 0 8px}
dl{margin:0 0 16px;padding:12px;background:#EDEFEC;border-radius:8px}
dt{font-size:12px;line-height:16px}
dd{margin:0 0 10px;font-size:16px;line-height:22px;font-weight:700;color:#0E1526;font-family:ui-monospace,Menlo,Consolas,monospace;overflow-wrap:anywhere}
dd:last-child{margin-bottom:0}
.warning{margin:0 0 20px}
form{display:flex;flex-direction:column;gap:12px}
label{display:flex;flex-direction:column;gap:4px;font-weight:700;color:#0E1526}
.word{letter-spacing:.04em}
input[type=text]{box-sizing:border-box;height:32px;padding:5px 12px;border:1px solid #DCE0DA;border-radius:8px;background:#FFFFFF;font:inherit;font-weight:400;color:#0E1526}
input[type=text]:focus{outline:none;border:2px solid #0F56D7;padding:4px 11px}
button{width:100%;min-height:32px;padding:4px 20px;border:2px solid #0F56D7;border-radius:8px;font:inherit;font-weight:700;cursor:pointer}
.allow{background:#0F56D7;color:#FFFFFF}
.allow:hover:enabled{background:#0C46AF;border-color:#0C46AF}
.allow:disabled{background:#DCE0DA;border-color:#DCE0DA;color:#545D73;cursor:default}
.deny{background:#FFFFFF;color:#0F56D7}
.deny:hover{background:#F2F8FD;color:#033160;border-color:#033160}
button:focus-visible{outline:2px solid #0F56D7;outline-offset:2px}
.hint{margin:12px 0 0;min-height:20px;font-size:12px;line-height:16px;text-align:center}
@media (max-width:40rem){body{background:#FFFFFF}main{max-width:none;margin:0;border:0;border-radius:0}input[type=text]{font-size:16px}}`;

/** The page itself, every value from the client escaped. */
export function renderConsentPage(page: ConsentPage): string {
  const t = TEXTS[page.locale];
  const word = AGREEMENT_WORDS[page.locale];
  const name = page.known ? page.known.name : claimedName(page.clientName) || t.unnamed;
  const clientHost = shownAddress(page.clientId);
  const redirectHost = shownAddress(page.redirectUri);
  const loopback = isLoopback(page.redirectUri) ? ` ${escapeHtml(t.loopback)}` : '';
  const mark = page.known
    ? `<div class="mark known" data-consent="known">${KNOWN_MARK}<p><strong>${escapeHtml(page.known.name)}</strong>: ${escapeHtml(t.known)}</p></div>`
    : `<div class="mark unexpected" data-consent="unexpected" role="alert">${ALERT_MARK}<p>${escapeHtml(t.unexpected)}</p></div>`;
  const agreement = page.known
    ? ''
    : `<label>${withWord(t.agreement, word)}<input type="text" name="agreement" data-consent="agreement" autocomplete="off" autocapitalize="characters" spellcheck="false"></label>
`;
  return `<!doctype html>
<html lang="${t.lang}">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="robots" content="noindex">
<title>${escapeHtml(t.title)}</title>
<style>
${STYLE}
</style>
</head>
<body>
<main>
<div class="logo" role="img" aria-label="${escapeHtml(t.brand)}">${LOCKUP_SVG}</div>
<h1>${escapeHtml(t.title)}</h1>
<p class="asks"><bdi class="name" data-consent="name">${escapeHtml(name)}</bdi> ${escapeHtml(t.asks)}</p>
${mark}
${page.known ? '' : `<p class="claimed">${escapeHtml(t.claimed)}</p>\n`}<dl>
<dt>${escapeHtml(t.publishedAt)}</dt>
<dd data-consent="client-host">${escapeHtml(clientHost)}</dd>
<dt>${escapeHtml(t.sentTo)}</dt>
<dd data-consent="redirect-host">${escapeHtml(redirectHost)}${loopback}</dd>
</dl>
<p class="warning">${escapeHtml(t.warning)}</p>
<form method="post" action="/callback">
<input type="hidden" name="state" value="${escapeHtml(page.state)}">
<input type="hidden" name="consent" value="${escapeHtml(page.consent)}">
${agreement}<button type="submit" name="decision" value="allow" class="allow" disabled>${escapeHtml(t.allow)}</button>
<button type="submit" name="decision" value="deny" class="deny">${escapeHtml(t.deny)}</button>
</form>
<p class="hint" data-consent="hint" aria-live="polite">${page.known ? escapeHtml(t.waiting) : withWord(t.typeWord, word)}</p>
<script nonce="${escapeHtml(page.nonce)}">${armingScript({
    waiting: t.waiting,
    again: t.again,
    typeWord: t.typeWord.replace('{word}', word),
    words: Object.values(AGREEMENT_WORDS),
  })}</script>
</main>
</body>
</html>
`;
}
