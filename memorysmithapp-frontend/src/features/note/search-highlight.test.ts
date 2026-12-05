// @vitest-environment happy-dom
/**
 * Where a search found a note (#610, RN-DSC-074): the terms a link carries,
 * where they occur in a text whatever its case and accents, and the ranges
 * over what a note draws.
 */

import { describe, expect, it } from 'vitest';
import { highlightOf, matchesIn, normalize, rangesIn } from './search-highlight';

describe('what a search highlights in a note', () => {
  it('reads the terms a link carries, and none from anything else', () => {
    expect(highlightOf({ highlight: ['vigencia', '', 3, 'lei'] })).toEqual(['vigencia', 'lei']);
    expect(highlightOf(null)).toEqual([]);
    expect(highlightOf({ other: true })).toEqual([]);
  });

  it('normalizes as the search does, keeping every position', () => {
    expect(normalize('Vigência ÓRION')).toBe('vigencia orion');
    expect(normalize('Vigência').length).toBe('Vigência'.length);
  });

  it('finds every match whatever its case and accents, the longest where two start together', () => {
    const text = 'A Vigência da lei 14.133 e a vigencia do LEI';
    expect(
      matchesIn(text, ['vigencia', 'lei', 'lei 14.133']).map(([s, e]) => text.slice(s, e)),
    ).toEqual(['Vigência', 'lei 14.133', 'vigencia', 'LEI']);
    expect(matchesIn(text, [])).toEqual([]);
  });

  it('marks the text a note draws, a property and emphasis included, and not an editor nor the line that names the terms', () => {
    const note = document.createElement('article');
    note.innerHTML =
      '<dl><dt>tags</dt><dd>Auditoria</dd></dl>' +
      '<p>O prazo de <em>vigência</em> começa hoje.</p>' +
      '<textarea>vigência</textarea>' +
      '<p class="note-search-highlight">Highlighting 2 matches of “vigencia”</p>';
    const found = rangesIn(note, ['vigencia', 'auditoria']).map((range) => range.toString());
    expect(found).toEqual(['Auditoria', 'vigência']);
  });
});
