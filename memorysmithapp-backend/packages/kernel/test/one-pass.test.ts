/**
 * The readers of code and of parameter references read a note in one pass,
 * whatever it holds (MemorySmith Markdown Specification §3.6, §7.14), and
 * answer what they answered before, to the range (INV-05).
 *
 * They were regular expressions that read a run again from every place a form
 * could start, so a note of nothing but backticks, `$$` lines or `<a:` took a
 * time that grew with the square of its length. The expressions are kept in
 * `regex-readers.ts` as the oracle: on every note here, small enough for them,
 * the scanners give exactly their answer.
 */

import { describe, expect, it } from 'vitest';
import { codeRanges } from '../src/markdown-code.js';
import { parameterReferences } from '../src/parameter-references.js';
import { isSpaceCode } from '../src/text-scan.js';
import { codeRangesByExpression, parameterReferencesByExpression } from './regex-readers.js';

const MiB = 1024 * 1024;

/** Notes written by hand, one for each thing a reader tells apart. */
const NOTES = [
  '',
  'Plain text with {{name}} in it.',
  '---\ntitle: {{title}}\ntags: [{{a}}, "{{b}}", x]\nowner: "{{owner}}"\n---\n# {{heading}}\n',
  'A span `{{inside}}` and {{outside}}, an escaped \\`{{after}}`.',
  '```\n{{fenced}}\n```\n{{after}}\n~~~~\n```\n{{inner}}\n~~~~\n',
  '> - ```js\n> - {{quoted}}\n> - ```\n{{out}}',
  '`` a ` b `` {{x}} ``` c',
  '\\\\`code {{y}}` and \\\\\\`not {{z}}`',
  '[[{{target}}]] [[{{t}}|{{alias}}]] ![[{{embed}}#{{anchor}}]] [[dashboard:{{board}}]]',
  '[text {{in}}](dest/{{out}}.md "title {{t}}") ![img {{i}}](<a {{b}}.png>)',
  '[label]: https://x.test/{{no}}\n   [b]: <{{no2}}>\n    [c]: indented {{yes}}\n[^1]: footnote {{fn}}',
  '$$\n{{math}}\n$$\n{{after}} $x{{y}}$ and $ {{no}} $ and $5 {{n}}',
  '$$ {{a}}\n  $$  \r\n{{b}}\n$$x\n{{c}}\n',
  '<https://x.test/{{auto}}> <mailto:{{m}}> <span title="{{attr}}">{{text}}</span>',
  'see https://x.test/{{bare}} and www.x.test/{{w}} then {{ok}}',
  '<div>\n{{html}}\n\n{{after}}</div>',
  '    {{indented}}\n\n- item\n    {{nested}}\n',
  'a\r[b]: c {{r}}\r\n[d]: e\u2028[f]: g {{u}}\u2029{{v}}',
  '](a {{x}}\n](b) {{y}} ](c',
  '<a:b {{x}}> <a:{{y}} <a: {{z}}>',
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
  '`',
  '``',
  '```',
  '~~~',
  '\\',
  '\\`',
  '\n',
  '\r',
  '\r\n',
  ' ',
  '    ',
  '\t',
  '>',
  '> ',
  '- ',
  '1. ',
  '[',
  ']',
  '[[',
  ']]',
  '(',
  ')',
  '](',
  '|',
  '#',
  '!',
  '{{',
  '}}',
  '{{a}}',
  '{{b-c}}',
  '{{ x }}',
  '$',
  '$$',
  '<',
  '>',
  '<a:',
  '<div>',
  '</div>',
  'https://',
  'www.',
  ':',
  '"',
  "'",
  '^',
  'x',
  'y z',
  '---\n',
  '\u2028',
  '\u00a0',
];

describe('the readers of code and of parameter references', () => {
  it('give what the expressions gave on every note written by hand', () => {
    for (const note of NOTES) {
      expect(codeRanges(note), note).toEqual(codeRangesByExpression(note));
      expect(parameterReferences(note), note).toEqual(parameterReferencesByExpression(note));
    }
  });

  it('give what the expressions gave on thousands of notes of mixed notation', () => {
    for (let seed = 1; seed <= 3000; seed++) {
      const note = randomNote(seed, PIECES, 20 + (seed % 200));
      expect(codeRanges(note), JSON.stringify(note)).toEqual(codeRangesByExpression(note));
      expect(parameterReferences(note), JSON.stringify(note)).toEqual(
        parameterReferencesByExpression(note),
      );
    }
  });

  it('read a mebibyte of backticks, of backtick pairs and of the rest in a few seconds at most, where the old reading took minutes', () => {
    for (const note of [
      '`'.repeat(MiB),
      '`` '.repeat(MiB / 4),
      '`a` '.repeat(MiB / 4),
      '`a`{{x}}'.repeat(MiB / 8),
      '[['.repeat(MiB / 2),
      '](a'.repeat(MiB / 3),
      '$$x\n'.repeat(MiB / 4),
      '<a:'.repeat(MiB / 3),
      '\r['.repeat(MiB / 2),
    ]) {
      const started = performance.now();
      parameterReferences(note);
      codeRanges(note);
      expect(performance.now() - started, note.slice(0, 12)).toBeLessThan(5000);
    }
  });

  it('read whitespace exactly as `\\s` does', () => {
    for (let code = 0; code <= 0xffff; code++) {
      expect(isSpaceCode(code), code.toString(16)).toBe(/\s/.test(String.fromCharCode(code)));
    }
  });
});
