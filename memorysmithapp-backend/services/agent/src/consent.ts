/**
 * The page where a person allows or denies a connector (RN-AGT-088).
 *
 * The proxy accepts any client that publishes a Client ID Metadata Document,
 * so `/callback` stops here, and the code travels on only once the person
 * allows the client.
 *
 * What the page puts first is what the person can trust: the host the client
 * is published at and the host the access is sent to, with its scheme whenever
 * it is not https. The name is the client's own claim, shown as such and
 * escaped like everything it says.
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
 */
export function consentPageHeaders(nonce: string): Record<string, string> {
  return {
    'content-type': 'text/html; charset=utf-8',
    'content-security-policy': `default-src 'none'; script-src 'nonce-${nonce}'; style-src 'unsafe-inline'; frame-ancestors 'none'; base-uri 'none'`,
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
    unnamed: 'An application',
    asks: 'asks for access to your MemorySmith account.',
    claimed: 'This name is chosen by the application itself. What you can trust is where it is:',
    publishedAt: 'Application published at',
    sentTo: 'Access will be sent to',
    loopback: '(this computer)',
    warning:
      'If you allow it, this application will be able to read and write your notebooks on your behalf: read, create, change and delete their content. Allow only if you started this connection yourself, from an application you know at these addresses.',
    allow: 'Allow',
    deny: 'Deny',
    waiting: 'Allow turns on a moment after you move the pointer over this page.',
    again: 'Allow was not on yet when you clicked it: click it again.',
  },
  pt_BR: {
    lang: 'pt-BR',
    title: 'Permitir o acesso ao MemorySmith?',
    unnamed: 'Um aplicativo',
    asks: 'pede acesso à sua conta do MemorySmith.',
    claimed:
      'Esse nome é escolhido pelo próprio aplicativo. O que dá para confiar é onde ele está:',
    publishedAt: 'Aplicativo publicado em',
    sentTo: 'O acesso será enviado para',
    loopback: '(este computador)',
    warning:
      'Se você permitir, este aplicativo poderá ler e escrever nos seus cadernos em seu nome: ler, criar, alterar e excluir o conteúdo deles. Permita apenas se foi você quem iniciou esta conexão, a partir de um aplicativo que você conhece nesses endereços.',
    allow: 'Permitir',
    deny: 'Negar',
    waiting: 'O Permitir é liberado um instante depois que você move o ponteiro sobre esta página.',
    again: 'O Permitir ainda não estava liberado quando você clicou: clique de novo.',
  },
} as const satisfies Record<ConsentLocale, Record<string, string>>;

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
 */
export const ARMING_DELAY_MS = 600;

/** A string as a literal of the page's script, unable to close its element. */
const scriptString = (text: string): string => JSON.stringify(text).replace(/</g, '\\u003c');

function armingScript(waiting: string, again: string): string {
  return `(function(){var b=document.querySelector('button.allow');var h=document.querySelector('[data-consent="hint"]');var t=0;var m=false;
function say(x){h.textContent=x}
function off(){clearTimeout(t);t=0;b.disabled=true;say(m?${scriptString(again)}:${scriptString(waiting)})}
function arm(){if(t||!document.hasFocus())return;t=setTimeout(function(){b.disabled=false;if(!m)say('')},${ARMING_DELAY_MS})}
function missed(e){if(!b.disabled)return;var r=b.getBoundingClientRect();if(e.clientX>=r.left&&e.clientX<=r.right&&e.clientY>=r.top&&e.clientY<=r.bottom){m=true;say(${scriptString(again)})}}
document.addEventListener('pointerdown',missed,true);
['pointermove','pointerdown','keydown','touchstart'].forEach(function(e){document.addEventListener(e,arm,true)});
window.addEventListener('blur',off);document.addEventListener('visibilitychange',function(){if(document.hidden)off()});})();`;
}

/** The page itself, every value from the client escaped. */
export function renderConsentPage(page: ConsentPage): string {
  const t = TEXTS[page.locale];
  const name = claimedName(page.clientName);
  const clientHost = shownAddress(page.clientId);
  const redirectHost = shownAddress(page.redirectUri);
  const loopback = isLoopback(page.redirectUri) ? ` ${escapeHtml(t.loopback)}` : '';
  return `<!doctype html>
<html lang="${t.lang}">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="robots" content="noindex">
<title>${escapeHtml(t.title)}</title>
<style>
body{margin:0;font-family:system-ui,-apple-system,"Segoe UI",Roboto,sans-serif;background:#f6f5f2;color:#1d1d1f;line-height:1.5}
main{max-width:30rem;margin:3rem auto;padding:2rem;background:#fff;border:1px solid #ddd;border-radius:12px}
h1{font-size:1.35rem;margin:0 0 1rem}
.name{font-weight:600;overflow-wrap:anywhere}
.claimed{color:#555;font-size:.9rem}
dl{margin:1rem 0;padding:1rem;background:#f6f5f2;border-radius:8px}
dt{font-size:.85rem;color:#555}
dd{margin:0 0 .75rem;font-size:1.15rem;font-weight:700;font-family:ui-monospace,Menlo,Consolas,monospace;overflow-wrap:anywhere}
dd:last-child{margin-bottom:0}
.warning{border-left:4px solid #b54708;padding:.5rem .75rem;background:#fffaeb}
form{display:flex;gap:.75rem;justify-content:flex-end;margin-top:1.5rem}
button{font:inherit;padding:.6rem 1.4rem;border-radius:8px;cursor:pointer;border:1px solid #1d1d1f}
.deny{background:#fff;color:#1d1d1f}
.allow{background:#1d1d1f;color:#fff}
.allow:disabled{opacity:.45;cursor:default}
.hint{margin:.75rem 0 0;min-height:1.5em;text-align:right;color:#555;font-size:.9rem}
</style>
</head>
<body>
<main>
<h1>${escapeHtml(t.title)}</h1>
<p><bdi class="name">${escapeHtml(name || t.unnamed)}</bdi> ${escapeHtml(t.asks)}</p>
<p class="claimed">${escapeHtml(t.claimed)}</p>
<dl>
<dt>${escapeHtml(t.publishedAt)}</dt>
<dd data-consent="client-host">${escapeHtml(clientHost)}</dd>
<dt>${escapeHtml(t.sentTo)}</dt>
<dd data-consent="redirect-host">${escapeHtml(redirectHost)}${loopback}</dd>
</dl>
<p class="warning">${escapeHtml(t.warning)}</p>
<form method="post" action="/callback">
<input type="hidden" name="state" value="${escapeHtml(page.state)}">
<input type="hidden" name="consent" value="${escapeHtml(page.consent)}">
<button type="submit" name="decision" value="deny" class="deny">${escapeHtml(t.deny)}</button>
<button type="submit" name="decision" value="allow" class="allow" disabled>${escapeHtml(t.allow)}</button>
</form>
<p class="hint" data-consent="hint" aria-live="polite">${escapeHtml(t.waiting)}</p>
<script nonce="${escapeHtml(page.nonce)}">${armingScript(t.waiting, t.again)}</script>
</main>
</body>
</html>
`;
}
