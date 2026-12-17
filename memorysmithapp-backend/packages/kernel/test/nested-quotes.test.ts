/**
 * A line of many nested block quotes is read at once (MemorySmith Markdown
 * Specification §3.6): the readers of fences took a time that grew fourfold
 * with every `> ` of a line, and a note of one such line stopped the
 * projection that reads every note written, and the community catalog.
 */

import { describe, expect, it } from 'vitest';
import { codeRanges } from '../src/markdown-code.js';
import { tableReferences } from '../src/table-references.js';

const nested = (depth: number): string => `${'> '.repeat(depth)}x`;

describe('a line of many nested block quotes', () => {
  it('is read for code at once, however deep', () => {
    const started = performance.now();
    for (const depth of [26, 40, 200, 2000]) expect(codeRanges(nested(depth))).toEqual([]);
    expect(performance.now() - started).toBeLessThan(200);
  });

  it('is read for table references at once, however deep', () => {
    const started = performance.now();
    for (const depth of [26, 40, 200, 2000]) expect(tableReferences(nested(depth))).toEqual([]);
    expect(performance.now() - started).toBeLessThan(200);
  });

  it('still finds a fence written inside quotes and list items', () => {
    const note = ['> - ```', '> - [[Inside]]', '> - ```', '[[Outside]]'].join('\n');
    const [range] = codeRanges(note);
    expect(note.slice(range?.[0], range?.[1])).toBe('```\n> - [[Inside]]\n> - ```');
  });
});
