/**
 * What the filter of the shelf answers and offers (#601).
 */

import { describe, expect, it } from 'vitest';
import { answersFilters, filterSuggestions, tagMatchOf } from './tags';

describe('the filter of the shelf by tags', () => {
  it("answers by the notebook's tags or the person's, every filter narrowing", () => {
    expect(answersFilters(['semester:1'], ['Semester:1'], [])).toBe(true);
    expect(answersFilters(['semester:'], ['semester:2'], [])).toBe(true);
    expect(answersFilters(['college'], [], ['College'])).toBe(true);
    expect(answersFilters(['semester:1', 'college'], ['semester:1'], [])).toBe(false);
    expect(answersFilters([], [], [])).toBe(true);
  });

  it('answers one of the filters when the person chose Any (#645)', () => {
    expect(answersFilters(['semester:1', 'semester:2'], ['semester:2'], [], 'any')).toBe(true);
    expect(answersFilters(['semester:1', 'semester:2'], ['semester:2'], [], 'all')).toBe(false);
    expect(answersFilters(['semester:', 'college'], [], ['College'], 'any')).toBe(true);
    expect(answersFilters(['semester:1', 'college'], ['work'], [], 'any')).toBe(false);
    expect(tagMatchOf('any')).toBe('any');
    expect(tagMatchOf(null)).toBe('all');
    expect(tagMatchOf('whatever')).toBe('all');
  });

  it('offers each tag once and each key alone, leaving out what is chosen', () => {
    expect(
      filterSuggestions(
        ['semester:1', 'Semester:1', 'semester:2', 'college'],
        ['semester:2'],
        'en',
      ),
    ).toEqual(['college', 'semester:', 'semester:1']);
  });
});
