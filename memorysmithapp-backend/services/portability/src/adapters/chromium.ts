/**
 * The renderer of a print (#263): a Chromium of the server opens the page the
 * print tab previews, as the person who asked, and saves its pages as a PDF.
 *
 * It draws nothing of its own. The page is the application's — the reading
 * surface, the A4 pages laid by the tab as the notebook's style says — so the
 * file and the preview are one drawing, and a change to how a note is printed
 * reaches the PDF with no change here.
 *
 * The same browser draws a preview for an agent (#260): the application's
 * preview page, at the reading width, captured as a PNG instead of printed.
 *
 * **It reaches the product and nothing else.** A note may point a picture at
 * any address, and a browser on the server that fetched any address a note
 * names would be a door into the network it runs in. Every request outside the
 * application, its API, its files host and the fonts the application loads is
 * refused before it leaves: such a picture is drawn by the print of the
 * browser, and left out of a PDF made here.
 */

import chromium from '@sparticuz/chromium';
import puppeteer, { type Browser, type Page } from 'puppeteer-core';
import type { PrintJob } from '../application/Prints.js';
import { clipOf, type PreviewJob } from '../application/Previews.js';

export interface RendererConfig {
  /** The origin the application is served from, the only one the page is opened on. */
  readonly siteOrigin: string;
  /** Every other origin the page may reach: the API, the files host, the fonts. */
  readonly allowedOrigins: readonly string[];
  /** Where the compressed browser lies: the layer of the function. */
  readonly chromiumDirectory: string;
}

export type Rendered =
  | { readonly ok: true; readonly pdf: Uint8Array; readonly name: string }
  | {
      readonly ok: false;
      readonly failure: string;
      /** What the page said on the way, for the log of the function: never shown. */
      readonly diagnostics: readonly string[];
    };

/** How long the page has to draw what it prints and lay its pages: a whole notebook too (#746). */
const DRAWING_MILLIS = 180_000;

/** How long a preview has to be drawn: one note or a part of it. */
const PREVIEW_DRAWING_MILLIS = 75_000;

/** How long the laid pages have to be saved, past the 30 s of the browser library (#746). */
const PDF_MILLIS = 60_000;

/** How long a page has to close. */
const CLOSING_MILLIS = 5_000;

const LOCALES = new Set(['en_US', 'pt_BR']);

/** When the token stops being accepted, read from its own claims. */
function expiryOf(token: string): number {
  try {
    const payload = JSON.parse(
      Buffer.from(token.split('.')[1] ?? '', 'base64url').toString('utf8'),
    ) as { exp?: number };
    return typeof payload.exp === 'number' ? payload.exp * 1000 : Date.now() + 5 * 60 * 1000;
  } catch {
    return Date.now() + 5 * 60 * 1000;
  }
}

/** The session of the person who asked, as the application keeps its own. */
function sessionOf(job: { accessToken: string; locale: string }): Record<string, string> {
  return {
    'memorysmith.tokens': JSON.stringify({
      accessToken: job.accessToken,
      idToken: job.accessToken,
      refreshToken: null,
      expiresAt: expiryOf(job.accessToken),
    }),
    'memorysmith.locale': LOCALES.has(job.locale) ? job.locale : 'en_US',
  };
}

let browser: Browser | null = null;

/** One browser per warm function: starting it is most of what a cold print costs. */
async function browserOf(config: RendererConfig): Promise<Browser> {
  if (browser?.connected) return browser;
  browser = await puppeteer.launch({
    args: chromium.args,
    executablePath: await chromium.executablePath(config.chromiumDirectory),
    headless: true,
    defaultViewport: { width: 1400, height: 1000 },
  });
  return browser;
}

/** What a promise answers, or null once that many milliseconds went by. */
async function within<T>(promise: Promise<T>, millis: number): Promise<T | null> {
  let timer: NodeJS.Timeout | undefined;
  const late = new Promise<null>((resolve) => (timer = setTimeout(() => resolve(null), millis)));
  try {
    return await Promise.race([promise, late]);
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Closes a page, and the browser with it when the page does not let go: the
 * next one to draw may not find a process that is stuck.
 */
async function letGo(page: Page): Promise<void> {
  const closed = page.close().then(
    () => true,
    () => false,
  );
  if (await within(closed, CLOSING_MILLIS)) return;
  browser?.process()?.kill('SIGKILL');
  browser = null;
}

/**
 * How the page ended: its pages laid, or why not. A note the person may not
 * read answers not found; a session the API refused sends the page to sign in,
 * which is another origin and is refused, so the page leaves the application —
 * either way the person has no session here.
 */
export async function outcomeOf(
  page: Page,
  siteOrigin: string,
  drawn: string,
  millis: number,
): Promise<string> {
  const deadline = Date.now() + millis;
  while (Date.now() < deadline) {
    if (!page.url().startsWith(siteOrigin)) return 'SESSION';
    const asked = page
      .evaluate((ready: string) => {
        const scope = globalThis as unknown as {
          document: {
            querySelector(selector: string): { getAttribute(name: string): string | null } | null;
          };
          location: { pathname: string };
        };
        if (scope.document.querySelector(ready)) return 'ready';
        // A page that knows why it draws nothing says so on its own element.
        const refused = scope.document
          .querySelector('[data-failure]')
          ?.getAttribute('data-failure');
        if (refused) return refused;
        if (scope.document.querySelector('p.status')) return 'NOT_FOUND';
        if (scope.location.pathname.startsWith('/login')) return 'SESSION';
        return null;
      }, drawn)
      // A page in the middle of navigating answers nothing for a moment.
      .catch(() => null);
    // A page too busy to answer is not waited for past its time.
    const seen = await within(asked, deadline - Date.now());
    if (seen) return seen;
    await new Promise((resolve) => setTimeout(resolve, 250));
  }
  return 'TIMED_OUT';
}

/**
 * A page of the application, opened as the person who asked with what it is
 * handed in its storage, which may reach the product and nothing else.
 */
async function openAs(
  config: RendererConfig,
  storage: Record<string, string>,
  viewport: { width: number; height: number } | null,
): Promise<{ page: Page; diagnostics: string[] }> {
  const allowed = new Set([config.siteOrigin, ...config.allowedOrigins]);
  const diagnostics: string[] = [];
  const page = await (await browserOf(config)).newPage();
  if (viewport) await page.setViewport({ ...viewport, deviceScaleFactor: 1 });
  page.on('pageerror', (error) => diagnostics.push(`page error: ${String(error)}`.slice(0, 300)));
  page.on('console', (message) => {
    if (message.type() === 'error') diagnostics.push(`console: ${message.text()}`.slice(0, 300));
  });
  await page.setRequestInterception(true);
  page.on('request', (request) => {
    const url = request.url();
    if (url.startsWith('data:') || url.startsWith('blob:')) return void request.continue();
    let origin = '';
    try {
      origin = new URL(url).origin;
    } catch {
      // Not an address at all: refused below.
    }
    if (allowed.has(origin)) return void request.continue();
    diagnostics.push(`refused: ${origin || url.slice(0, 80)}`);
    void request.abort('blockedbyclient');
  });
  await page.evaluateOnNewDocument(
    (site: string, entries: Record<string, string>) => {
      const scope = globalThis as unknown as {
        location: { origin: string };
        localStorage: { clear(): void; setItem(key: string, value: string): void };
      };
      if (scope.location.origin !== site) return;
      // One browser draws for whoever asks next: nothing of the last person,
      // or of what they asked for, is left for the page to find.
      scope.localStorage.clear();
      for (const [key, value] of Object.entries(entries)) scope.localStorage.setItem(key, value);
    },
    config.siteOrigin,
    storage,
  );
  return { page, diagnostics };
}

/** The page of the application that previews what a print is of (#746). */
export function printAddressOf(
  siteOrigin: string,
  job: Pick<PrintJob, 'notebookId' | 'noteId' | 'folderId'>,
): string {
  const notebook = `${siteOrigin}/notebooks/${job.notebookId.toLowerCase()}`;
  if (job.noteId) return `${notebook}/notes/${job.noteId.toLowerCase()}/print`;
  if (job.folderId) return `${notebook}/folders/${job.folderId.toLowerCase()}/print`;
  return `${notebook}/print`;
}

export async function renderPrint(job: PrintJob, config: RendererConfig): Promise<Rendered> {
  const { page, diagnostics } = await openAs(config, sessionOf(job), null);
  try {
    const address = printAddressOf(config.siteOrigin, job);
    await page.goto(address, { waitUntil: 'domcontentloaded', timeout: 30_000 });
    const outcome = await outcomeOf(
      page,
      config.siteOrigin,
      '.print-preview[data-ready="true"]',
      DRAWING_MILLIS,
    );
    if (outcome !== 'ready') return { ok: false, failure: outcome, diagnostics };

    const name = (await page.title()).trim() || 'note';
    const pdf = await page.pdf({
      preferCSSPageSize: true,
      printBackground: true,
      timeout: PDF_MILLIS,
    });
    return { ok: true, pdf, name };
  } finally {
    await letGo(page);
  }
}

/**
 * Where the preview page reads what it draws (#260): a note by its
 * identifier, or the draft the renderer read where the API kept it, the folder
 * a draft would be written in, and the part — beside the session.
 */
export const PREVIEW_STORAGE_KEY = 'memorysmith.preview';

export function previewStorageOf(job: PreviewJob, draft: string | null): Record<string, string> {
  return {
    ...sessionOf(job),
    [PREVIEW_STORAGE_KEY]: JSON.stringify({
      noteId: job.noteId,
      content: draft,
      folderId: job.folderId,
      part: job.part,
      dashboard: job.dashboard ?? null,
      filters: job.filters ?? null,
      cross: job.cross ?? null,
    }),
  };
}

export type Previewed =
  | {
      readonly ok: true;
      readonly png: Uint8Array;
      readonly width: number;
      readonly height: number;
      readonly drawnHeight: number;
    }
  | { readonly ok: false; readonly failure: string; readonly diagnostics: readonly string[] };

/**
 * Wider than the widest phone layout of the application, 860 pixels, so the
 * preview is laid by the rules of a computer, where a person reads a note at
 * this width.
 */
const PREVIEW_VIEWPORT_WIDTH = 1280;

/** The element the preview page draws into, marked once what arrives late has arrived. */
const PREVIEW_READY = '.note-preview[data-ready="true"]';

/** The element a dashboard is drawn into for its image, marked once every component is drawn (#368). */
const DASHBOARD_READY = '.dashboard-print[data-ready="true"]';

/** A dashboard is as wide as it was laid, and as tall, up to the tallest image a preview answers twice over. */
function dashboardClipOf(width: number, height: number): { width: number; height: number } {
  return { width: Math.ceil(width), height: Math.min(Math.max(1, Math.ceil(height)), 3200) };
}

/**
 * A note, a draft or a part of either, drawn by the application's preview page
 * at the reading width and in the light theme, and captured as a PNG (#260,
 * RN-PRT-032): as wide as the page reads, as tall as it drew, up to the
 * tallest image a preview answers, a taller drawing cut there.
 */
export async function renderPreview(
  job: PreviewJob,
  draft: string | null,
  config: RendererConfig,
): Promise<Previewed> {
  // The window is a computer's, so the page is laid as a computer reads it;
  // what is captured is the element, as wide as the reading.
  const { page, diagnostics } = await openAs(config, previewStorageOf(job, draft), {
    width: PREVIEW_VIEWPORT_WIDTH,
    height: 1000,
  });
  try {
    // A dashboard is drawn by a page of its own, as wide as a computer shows it (#368).
    const ready = job.dashboard ? DASHBOARD_READY : PREVIEW_READY;
    const address = job.dashboard
      ? `${config.siteOrigin}/notebooks/${job.notebookId.toLowerCase()}/dashboards/print`
      : `${config.siteOrigin}/notebooks/${job.notebookId.toLowerCase()}/preview`;
    await page.goto(address, { waitUntil: 'domcontentloaded', timeout: 30_000 });
    const outcome = await outcomeOf(page, config.siteOrigin, ready, PREVIEW_DRAWING_MILLIS);
    if (outcome !== 'ready') return { ok: false, failure: outcome, diagnostics };

    const box = await (await page.$(ready))?.boundingBox();
    if (!box) return { ok: false, failure: 'FAILED', diagnostics };
    const clip = job.dashboard ? dashboardClipOf(box.width, box.height) : clipOf(box.height);
    const png = await page.screenshot({
      type: 'png',
      clip: { x: box.x, y: box.y, width: clip.width, height: clip.height },
      captureBeyondViewport: true,
    });
    return {
      ok: true,
      png,
      width: clip.width,
      height: clip.height,
      drawnHeight: Math.max(clip.height, Math.ceil(box.height)),
    };
  } finally {
    await letGo(page);
  }
}
