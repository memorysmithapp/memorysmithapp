/**
 * The reader of links reads a note in one pass, whatever it holds (INV-05),
 * and answers what it answered before.
 *
 * Its forms were regular expressions that read a run again from every place a
 * form could start: 32 Ki of `[` took a second and 128 Ki seventeen. The
 * expressions are kept in `regex-link-extractor.ts` as the oracle: on every
 * note here, small enough for them, each scanner gives exactly the matches and
 * groups of its expression, and `extractReferences` exactly what it gave.
 */

import { describe, expect, it } from 'vitest';
import { extractReferences } from '../src/domain/LinkExtractor.js';
import {
  definitionMatches,
  imageMatches,
  markdownLinkMatches,
  referenceImageMatches,
  referenceLinkMatches,
  shortcutImageMatches,
  shortcutLinkMatches,
  wikilinkMatches,
  type FormMatch,
} from '../src/domain/LinkForms.js';
import {
  DEFINITION,
  IMAGE,
  MARKDOWN_LINK,
  REFERENCE,
  REFERENCE_IMAGE,
  SHORTCUT,
  SHORTCUT_IMAGE,
  WIKILINK,
  extractReferencesByExpression,
} from './regex-link-extractor.js';

const MiB = 1024 * 1024;

const FORMS: Array<[string, RegExp, (body: string) => FormMatch[]]> = [
  ['wikilink', WIKILINK, wikilinkMatches],
  ['markdown link', MARKDOWN_LINK, markdownLinkMatches],
  ['image', IMAGE, imageMatches],
  ['reference image', REFERENCE_IMAGE, referenceImageMatches],
  ['shortcut image', SHORTCUT_IMAGE, shortcutImageMatches],
  ['definition', DEFINITION, definitionMatches],
  ['reference', REFERENCE, referenceLinkMatches],
  ['shortcut', SHORTCUT, shortcutLinkMatches],
];

/** The groups of every match of an expression, the first at index 1. */
function byExpression(pattern: RegExp, body: string): FormMatch[] {
  return [...body.matchAll(pattern)].map((match) => [undefined, ...match.slice(1)]);
}

/** Notes written by hand, one for each thing the reader tells apart. */
const NOTES = [
  '',
  'Plain text, no link.',
  '[[Note]] [[Note|alias]] [[Note#Heading]] [[Note#^block-id]] [[Note#Heading|alias]]',
  '![[Embedded]] ![[image.png|300]] ![[Note#Heading]] !![[Twice]] [[ ]] [[]] [[a|]]',
  '| [[Cell\\|alias]] | [[Other\\|x]] |',
  '[[dashboard:Board]] [[dashboard:Board|shown]] ![[dashboard:Board]]',
  '[text](note.md) [t](../dir/Note%20name.md#Sec%23tion) [t](https://x.test) [t](//host/x)',
  '[t](dest "title") [t](dest  "title" ) [t](dest\t"ti)tle") [t](dest "unclosed) [t]()',
  '![alt](img.png) ![a|50%](../assets/curva.png "t") ![a](<with space.png>) ![a](< x >)',
  "![a](<b) c>) ![a](<b>  'single' ) ![a]( spaced.png ) ![a\\]b](x.png) ![a\\\nb](y.png)",
  '![a](b "t" ) ![a](b "t"x) ![a](<b\n>) ![a](<b>"t") ![\\\\](z.png) ![\\](q.png)',
  '[ref][label] [label][] ![img][label] ![label][] [x][Label  Name]\n\n[label]: target.md',
  '[short] ![shortimg] [short](x) [short][x] [short]: def\n[short]: Short%20Note.md\n[shortimg]: a.png',
  '[^1] footnote\n[^1]: Wikipedia. *Rational*\n   [a]: <b c>\n    [d]: e\n[f]:\t<g>h\n[i]: <>\n[j]: >k',
  'x[a] [b]x ]c] [[d] ![e] ![f]] [g]] [[h]]i] \\[j] [k\\]l]',
  '[a]: x\r[b]: y\r\n[c]: z\u2028[d]: w\u2029[e]: v',
  '[[a]] text `[[code]]` and ```\n[[fenced]]\n``` then [[after]]',
  '[outer [inner] text](dest) [[nested [[deep]] ]] [a [b](c) d](e)',
  '[[{{param}}]] [[{{param}}#{{h}}|{{alias}}]] [x]({{dest}})',
  '# Heading [[Link]]\n- item [[Item]] ^block\n> quote ![[Embed]]',
  '[a](b\nc) [a\n](b) [a](b)c) [a](b)) [a]((b))',
  '![a](b\u00a0"t") [a](b\u2003"t") ![a](\u3000b)',
  '![a\\\rb](r.png) ![a\\\u2028b](l.png) ![a\\\u2029b](p.png) ![a\rb](ok.png)',
];

/** A note made of pieces of notation in a random order, from a seed. */
function randomNote(seed: number, pieces: readonly string[], length: number): string {
  let state = seed >>> 0 || 1;
  const next = (): number => {
    state ^= state << 13;
    state ^= state >>> 17;
    state ^= state << 5;
    return (state >>> 0) / 0x100000000;
  };
  let note = '';
  while (note.length < length) note += pieces[Math.floor(next() * pieces.length)] ?? '';
  return note;
}

const PIECES = [
  '[',
  ']',
  '[[',
  ']]',
  '![',
  '![[',
  '(',
  ')',
  '](',
  '|',
  '#',
  '^',
  '!',
  ':',
  ']:',
  '<',
  '>',
  '"',
  "'",
  '\\',
  '\\]',
  '\\[',
  '`',
  '```',
  '\n',
  '\r',
  '\r\n',
  ' ',
  '   ',
  '\t',
  '\u00a0',
  '\u2028',
  'a',
  'Note',
  'x.md',
  'img.png',
  'https://x',
  '//h',
  '%20',
  '{{p}}',
  '[^1]',
  '][',
  'dashboard:',
  ' "t"',
  "'t'",
];

describe('the forms of a link', () => {
  it('match what their expressions matched on every note written by hand', () => {
    for (const note of NOTES) {
      for (const [name, pattern, scan] of FORMS) {
        expect(scan(note), `${name}: ${JSON.stringify(note)}`).toEqual(byExpression(pattern, note));
      }
    }
  });

  it('match what their expressions matched on thousands of notes of mixed notation', () => {
    for (let seed = 1; seed <= 3000; seed++) {
      const note = randomNote(seed, PIECES, 20 + (seed % 240));
      for (const [name, pattern, scan] of FORMS) {
        expect(scan(note), `${name}: ${JSON.stringify(note)}`).toEqual(byExpression(pattern, note));
      }
    }
  });
});

describe('the references of a note', () => {
  it('are what they were, on every note written by hand and thousands of mixed ones', () => {
    const notes = [
      ...NOTES,
      ...Array.from({ length: 2000 }, (_, index) =>
        randomNote(index + 7, PIECES, 30 + (index % 300)),
      ),
    ];
    for (const note of notes) {
      expect(extractReferences(note), JSON.stringify(note)).toEqual(
        extractReferencesByExpression(note),
      );
    }
  });

  it('are read from a mebibyte of brackets, or of backtick pairs, in a few seconds at most, where the old reading took minutes', () => {
    for (const note of [
      '['.repeat(MiB),
      '[['.repeat(MiB / 2),
      '!['.repeat(MiB / 2),
      '\r['.repeat(MiB / 2),
      '](x'.repeat(MiB / 3),
      '``'.repeat(MiB / 2),
      '`a` '.repeat(MiB / 4),
    ]) {
      const started = performance.now();
      extractReferences(note);
      expect(performance.now() - started, note.slice(0, 12)).toBeLessThan(5000);
    }
  });
});
