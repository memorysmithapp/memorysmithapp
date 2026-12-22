/// <reference types="node" />
/**
 * The sort marker of a `table` block, ▲ or ▼, has a face to be drawn in
 * (#722). None of the faces of the interface holds the two glyphs, and the
 * Chromium that draws a preview or a PDF on the server has no face of its own
 * that does, so it drew a missing-glyph box. The page asks for a face for
 * those two glyphs alone, and every face of the interface falls back on it.
 */

import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { describe, expect, it } from 'vitest';

const page = readFileSync(new URL('../../../index.html', import.meta.url), 'utf8');
const styles = readFileSync(new URL('../../styles.css', import.meta.url), 'utf8');
const renderer = dirname(
  createRequire(import.meta.url).resolve('@memorysmithapp/markdown-renderer'),
);
const dataTable = readFileSync(join(renderer, 'DataTable.js'), 'utf8');

const FACE = 'Noto Sans Symbols 2';
const MARKERS = ['▲', '▼'];

describe('the face of the sort marker of a table block (#722)', () => {
  it('is the face of the two glyphs the renderer writes', () => {
    for (const marker of MARKERS) expect(dataTable).toContain(marker);
  });

  it('is asked of the fonts the page loads, for those two glyphs alone', () => {
    const asked = [...page.matchAll(/href="(https:\/\/fonts\.googleapis\.com\/css2\?[^"]+)"/g)]
      .map((match) => new URL((match[1] ?? '').replaceAll('&amp;', '&')))
      .find((url) => url.searchParams.get('family') === FACE);
    expect(asked?.searchParams.get('text')).toBe(MARKERS.join(''));
  });

  it('follows every face the interface draws text in', () => {
    for (const face of ['--sans', '--serif', '--display']) {
      const stack = new RegExp(`${face}:\\s*([^;]+);`).exec(styles)?.[1] ?? '';
      const faces = stack.split(',').map((each) => each.trim().replace(/^'|'$/g, ''));
      // Right after the face itself, before anything the machine may or may not have.
      expect(faces[1], face).toBe(FACE);
    }
  });

  it('is the one a note draws in, not the sans stack of the renderer (#732)', () => {
    // A note takes its sans face from --markdown-font-sans; left unset, the
    // renderer falls back on a stack of its own with no face for the marker.
    expect(styles).toMatch(/\.markdown\s*\{[^}]*--markdown-font-sans:\s*var\(--sans\);/);
  });
});
