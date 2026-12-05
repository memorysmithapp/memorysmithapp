/**
 * A note printed by the browser from its own page (#595) is a document: the
 * controls of the application stay on the screen, and the note prints in the
 * light colours whatever theme was chosen.
 */

import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

const css = readFileSync(new URL('../../styles.css', import.meta.url), 'utf8');

/** The body of the one `@media print` block of the stylesheet. */
function printBlock(): string {
  const at = css.indexOf('@media print {');
  expect(at, 'no @media print block').toBeGreaterThanOrEqual(0);
  let depth = 0;
  for (let i = css.indexOf('{', at); i < css.length; i += 1) {
    if (css[i] === '{') depth += 1;
    if (css[i] === '}' && --depth === 0) return css.slice(at, i);
  }
  throw new Error('unclosed @media print block');
}

describe('printing the note page', () => {
  const print = printBlock();

  it('leaves the controls of the application off the paper', () => {
    for (const control of [
      '.app-header',
      '.app-menu-row',
      '.notebook-sidebar',
      '.notebook-bar',
      '.note-corner',
      '.copy-action',
    ]) {
      expect(print).toContain(control);
    }
    expect(print).toMatch(/display:\s*none\s*!important/);
  });

  it('lets the panes that scroll in the window run from sheet to sheet', () => {
    expect(print).toMatch(
      /\.app-shell,\s*\.app-main,\s*\.notebook-layout,\s*\.notebook-content\s*\)\s*\{[^}]*overflow:\s*visible/,
    );
  });

  it('keeps the dark theme on the screen only', () => {
    const dark = [...css.matchAll(/:root\[data-theme='dark'\] \{/g)];
    expect(dark.length).toBeGreaterThan(0);
    for (const match of dark) {
      const before = css.slice(Math.max(0, match.index - 40), match.index);
      expect(before).toMatch(/@media screen \{\s*$/);
    }
  });

  it('gives the note the light values of the renderer, and turns a dark diagram over', () => {
    expect(print).toMatch(/--markdown-text:\s*var\(--text\)/);
    expect(print).toMatch(/--markdown-bg:\s*var\(--paper\)/);
    expect(print).toMatch(
      /\.markdown\[data-theme='dark'\] \.mermaid-diagram svg \{\s*filter: invert\(1\) hue-rotate\(180deg\)/,
    );
  });
});
