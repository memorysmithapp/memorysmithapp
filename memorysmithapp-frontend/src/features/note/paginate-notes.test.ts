// @vitest-environment happy-dom
/**
 * The ids of a file of several notes (#746): two notes may have a footnote, a
 * heading or a diagram of the same id, and each link and colour stays in its
 * own note.
 */

import { describe, expect, it } from 'vitest';
import { pageRules, renamedIds, separateIds, separateNotes } from './paginate';

const noteMarkup = (prefix: string) => `
  <article data-ids="${prefix}">
    <h2 id="summary">Summary</h2>
    <a class="own" href="#summary">see</a>
    <a class="ref" id="fnref-1" href="#fn-1" aria-describedby="label">1</a>
    <h2 id="label">Footnotes</h2>
    <ol><li id="fn-1">Note <a class="back" href="#fnref-1">back</a></li></ol>
    <svg id="mermaid-1">
      <marker id="arrow"></marker>
      <path marker-end="url(#arrow)"></path>
    </svg>
  </article>`;

function contentOf(html: string): HTMLDivElement {
  const content = document.createElement('div');
  content.innerHTML = html;
  // Added through the DOM: the parser of happy-dom mangles a style inside an SVG.
  for (const svg of content.querySelectorAll('svg')) {
    const style = document.createElement('style');
    style.textContent = '#mermaid-1 .node { fill: red; }';
    svg.prepend(style);
  }
  return content;
}

describe('separateNotes (#746)', () => {
  it('gives two notes of equal ids ids of their own, each link staying in its note', () => {
    const content = contentOf(noteMarkup('note-a-') + noteMarkup('note-b-'));
    separateNotes(content);
    separateIds(content);

    const ids = [...content.querySelectorAll('[id]')].map((each) => each.id);
    expect(new Set(ids).size).toBe(ids.length);

    for (const [at, prefix] of ['printed-note-a-', 'printed-note-b-'].entries()) {
      const article = content.querySelectorAll('article')[at]!;
      const href = (selector: string) => article.querySelector(selector)!.getAttribute('href');
      expect(href('.own')).toBe(`#${prefix}summary`);
      expect(href('.ref')).toBe(`#${prefix}fn-1`);
      expect(href('.back')).toBe(`#${prefix}fnref-1`);
      expect(article.querySelector('.ref')!.getAttribute('aria-describedby')).toBe(
        `${prefix}label`,
      );
      expect(article.querySelector('style')!.textContent).toContain(`#${prefix}mermaid-1 .node`);
      expect(article.querySelector('path')!.getAttribute('marker-end')).toBe(
        `url(#${prefix}arrow)`,
      );
    }
  });

  it('points a link of the contents at the name of its note', () => {
    const content = contentOf(
      '<section><a href="#note-a-name">A</a></section>' +
        '<article data-ids="note-a-"><h1 id="name">A</h1></article>',
    );
    separateNotes(content);
    separateIds(content);
    expect(content.querySelector('a')!.getAttribute('href')).toBe('#printed-note-a-name');
    expect(content.querySelector('h1')!.id).toBe('printed-note-a-name');
  });

  it('leaves alone content with no part of its own ids, as the one of a single note', () => {
    const html = '<article><h2 id="summary">S</h2><a href="#summary">see</a></article>';
    const content = contentOf(html);
    separateNotes(content);
    expect(content.innerHTML).toBe(html);
  });

  it('renames with the prefix given, and with the printed one by default', () => {
    const ids = new Set(['a']);
    expect(renamedIds('url(#a) #b', ids, 'note-x-')).toBe('url(#note-x-a) #b');
    expect(renamedIds('url(#a)', ids)).toBe('url(#printed-a)');
  });

  it('opens a page before a folder, as before the properties at the end', () => {
    expect(pageRules('portrait', null, false)).toMatch(
      /\.print-end, \.print-opens \{ break-before: page; \}/,
    );
  });
});
