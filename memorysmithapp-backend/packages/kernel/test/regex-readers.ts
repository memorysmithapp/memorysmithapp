/**
 * The readers of code and of parameter references as they were written before
 * they read a note in one pass: regular expressions, kept here, unchanged, as
 * the oracle the scanners are held to. Every answer of the scanners must be
 * the answer of these, on every note small enough for these to read.
 */

import { frontmatterBlock } from '../src/frontmatter.js';

/**
 * What may stand in front of a fence on its line: the markers of the block
 * quotes and list items it is written in, and indentation.
 *
 * The specification lets a fence be indented up to three spaces RELATIVE TO
 * ITS CONTAINER, and this reader does not see containers. A fence inside a
 * list item sits two, four or six spaces in, and one inside a quote sits after
 * a `>`; refusing them would read every link in them as an edge. So whatever
 * a container may put before the fence is accepted, and the run itself has to
 * be the first thing on the line after it — which is what keeps a code span
 * showing three backticks in the middle of a sentence from opening anything.
 */
/*
 * Each marker takes no whitespace after it but the one a list item needs, and
 * the whitespace before the next marker is read by that marker alone: a
 * pattern that let `>[ \t]?` and the `[ \t]*` after it share a space read
 * `> > > … x` in a number of ways that grew fourfold with every `> `.
 */
const CONTAINER = String.raw`(?:[ \t]*(?:>|(?:[-*+]|\d{1,9}[.)])[ \t]))*[ \t]*`;
/** An opening fence: three or more of one character, then the info string. */
const OPENING_FENCE = new RegExp(`^(${CONTAINER})(\`{3,}|~{3,})(.*?)\r?$`);
/** A closing fence: a run and nothing after it but whitespace. */
const CLOSING_FENCE = new RegExp(`^${CONTAINER}(\`{3,}|~{3,})[ \t]*\r?$`);

interface OpenFence {
  readonly char: string;
  readonly length: number;
  readonly start: number;
}

/**
 * The half-open ranges of `markdown` that are code, in document order:
 * fenced blocks first, line by line, then the code spans of the lines no fence
 * holds.
 *
 * A fence closes only on a line holding a run of the SAME character, at least
 * as long as the one that opened it, and nothing else — so a longer outer
 * fence holds a shorter inner one, and a tilde fence holds backticks. A fence
 * that never closes runs to the end of the note, as it does on the page. A
 * line of backticks whose info string holds a backtick is not a fence at all,
 * and is read for spans like any other line.
 */
export function codeRangesByExpression(markdown: string): Array<[number, number]> {
  const ranges: Array<[number, number]> = [];
  let open: OpenFence | null = null;
  let at = 0;

  for (const line of markdown.split('\n')) {
    const end = at + line.length;
    if (open) {
      const run = CLOSING_FENCE.exec(line)?.[1];
      if (run && run[0] === open.char && run.length >= open.length) {
        ranges.push([open.start, end]);
        open = null;
      }
    } else {
      const fence = OPENING_FENCE.exec(line);
      const prefix = fence?.[1] ?? '';
      const run = fence?.[2] ?? '';
      const info = fence?.[3] ?? '';
      if (fence && !(run[0] === '`' && info.includes('`'))) {
        open = { char: run[0] ?? '`', length: run.length, start: at + prefix.length };
      } else {
        ranges.push(...codeSpans(line, at));
      }
    }
    at = end + 1;
  }

  if (open) ranges.push([open.start, markdown.length]);
  return ranges;
}

/**
 * The code spans of one line: a run of backticks closes on the next run of
 * EXACTLY its length, so `` ` ```mermaid ` `` is a span holding three
 * backticks and opens no fence. A run with no partner is literal text, and a
 * backtick escaped by a backslash opens nothing.
 *
 * A span is read inside its line. The specification lets one cross a line
 * break within a paragraph, and finding the paragraph needs the block context
 * this reader does not have; pairing a stray backtick with one paragraphs
 * later would erase every link in between, which is the expensive mistake.
 */
function codeSpans(line: string, offset: number): Array<[number, number]> {
  const runs = [...line.matchAll(/`+/g)].map((match) => {
    const index = match.index ?? 0;
    return { index, length: match[0].length };
  });
  const spans: Array<[number, number]> = [];

  for (let i = 0; i < runs.length; i++) {
    const run = runs[i];
    if (!run) continue;
    // A backslash in front escapes ONE backtick, and the rest of the run may
    // still open a span.
    const escaped = /(^|[^\\])(\\\\)*\\$/.test(line.slice(0, run.index));
    const start = escaped ? run.index + 1 : run.index;
    const length = escaped ? run.length - 1 : run.length;
    if (length === 0) continue;

    const close = runs.findIndex((other, j) => j > i && other.length === length);
    if (close === -1) continue;
    const closing = runs[close];
    if (!closing) continue;
    spans.push([offset + start, offset + closing.index + closing.length]);
    i = close;
  }
  return spans;
}

/** A name: a letter or `_`, then letters, combining marks, digits, `_` and `-`. */
const NAME = /^[\p{L}_][\p{L}\p{M}\p{N}_-]*$/u;
const NAME_CHARACTER = /[\p{L}\p{M}\p{N}_-]/u;

/** Where a reference stands, which decides how a value is written there. */
type ReferencePlace =
  /** The whole of a value of the frontmatter, quoted or not. */
  | 'frontmatter-value'
  /** Inside a text value of the frontmatter, among other characters. */
  | 'frontmatter-text'
  /** The target of a wikilink, which names a note once filled in. */
  | 'wikilink-target'
  /** Anywhere else text is read. */
  | 'text';

interface ParameterReference {
  /** The name, normalised to NFC, which is what two spellings are compared by. */
  readonly name: string;
  /** Where `{{` stands in the document. */
  readonly start: number;
  /** Just after `}}`. */
  readonly end: number;
  readonly place: ReferencePlace;
  /**
   * For a whole value of the frontmatter: the range of the value as written,
   * quotes included, which a typed value replaces whole.
   */
  readonly value?: { readonly start: number; readonly end: number };
}

/** Whether `name` is a name a reference can carry. */
function isParameterName(name: string): boolean {
  return NAME.test(name);
}

/**
 * The references a run of plain text writes, honouring only the escapes: a
 * name of a notebook or a folder, a description, or a stretch of a note that
 * the caller already knows is text.
 */
function textReferences(
  text: string,
  offset = 0,
  place: ReferencePlace = 'text',
): ParameterReference[] {
  const found: ParameterReference[] = [];
  for (let at = text.indexOf('{{'); at !== -1; at = text.indexOf('{{', at + 1)) {
    if (escaped(text, at)) continue;
    let cursor = at + 2;
    while (cursor < text.length && NAME_CHARACTER.test(text[cursor] ?? '')) cursor += 1;
    const name = text.slice(at + 2, cursor);
    if (!isParameterName(name)) continue;
    if (text[cursor] !== '}' || text[cursor + 1] !== '}') continue;
    found.push({
      name: name.normalize('NFC'),
      start: offset + at,
      end: offset + cursor + 2,
      place,
    });
    at = cursor + 1;
  }
  return found;
}

/** Whether the character at `index` is escaped by an odd run of backslashes before it. */
function escaped(text: string, index: number): boolean {
  let backslashes = 0;
  for (let at = index - 1; at >= 0 && text[at] === '\\'; at -= 1) backslashes += 1;
  return backslashes % 2 === 1;
}

/** Every reference of a note, its frontmatter first, in the order they are written. */
export function parameterReferencesByExpression(markdown: string): ParameterReference[] {
  const block = frontmatterBlock(markdown);
  if (block === null) return bodyReferences(markdown, 0);
  const blockStart = markdown.indexOf('\n') + 1;
  const bodyStart = markdown.indexOf('---', blockStart + block.length) + 3;
  return [
    ...frontmatterReferences(block, blockStart),
    ...bodyReferences(markdown.slice(bodyStart), bodyStart),
  ];
}

/**
 * The references of the frontmatter, line by line, in the values of the YAML
 * subset (§6.2): a value that is a reference and nothing else is a whole value,
 * quoted or not, and a reference among other characters is text inside it.
 */
function frontmatterReferences(block: string, offset: number): ParameterReference[] {
  const found: ParameterReference[] = [];
  let at = offset;
  for (const line of block.split('\n')) {
    const value = /^(\s*-\s+|[A-Za-z0-9_-]+\s*:\s*)(.*?)\s*\r?$/.exec(line);
    if (value && !/^\s*#/.test(line)) {
      const valueStart = at + (value[1] ?? '').length;
      const written = value[2] ?? '';
      const items = written.startsWith('[') && written.endsWith(']') ? listItems(written) : null;
      for (const [start, text] of items ?? [[0, written] as const]) {
        found.push(...valueReferences(text, valueStart + start));
      }
    }
    at += line.length + 1;
  }
  return found;
}

/** The items of an inline list, each with where it starts inside the list. */
function listItems(list: string): Array<readonly [number, string]> {
  const items: Array<readonly [number, string]> = [];
  let start = 1;
  for (const part of list.slice(1, -1).split(',')) {
    const lead = part.length - part.trimStart().length;
    items.push([start + lead, part.trim()]);
    start += part.length + 1;
  }
  return items;
}

/** The references of one value, as written, starting at `offset`. */
function valueReferences(written: string, offset: number): ParameterReference[] {
  const quoted = /^(["'])(.*)\1$/.exec(written);
  const inner = quoted ? (quoted[2] ?? '') : written;
  const innerStart = offset + (quoted ? 1 : 0);
  const references = textReferences(inner, innerStart, 'frontmatter-text');
  const only = references[0];
  if (references.length === 1 && only && only.end - only.start === inner.length) {
    return [
      {
        ...only,
        place: 'frontmatter-value',
        value: { start: offset, end: offset + written.length },
      },
    ];
  }
  return references;
}

/** The references of the body, outside every range where text is not read. */
function bodyReferences(body: string, offset: number): ParameterReference[] {
  const closed = [
    ...codeRangesByExpression(body),
    ...indentedCodeRanges(body),
    ...notTextRanges(body),
  ].sort((a, b) => a[0] - b[0]);
  const inside = (index: number): boolean =>
    closed.some(([start, end]) => index >= start && index < end);
  const targets = wikilinkTargets(body);
  return textReferences(body)
    .filter((reference) => !inside(reference.start) && !inside(reference.end - 1))
    .map((reference) => ({
      ...reference,
      start: reference.start + offset,
      end: reference.end + offset,
      place: targets.some(([start, end]) => reference.start >= start && reference.end <= end)
        ? ('wikilink-target' as const)
        : ('text' as const),
    }));
}

/**
 * Indented code (§3.6): a line of four spaces or a tab of indentation that
 * opens after a blank line, or the document's start, outside a list item, and
 * the lines that follow it at that indentation. The reader of links leaves
 * this form out on purpose; a reference inside it is never filled in, so here
 * it is read, as the specification draws it.
 */
function indentedCodeRanges(body: string): Array<[number, number]> {
  const ranges: Array<[number, number]> = [];
  let at = 0;
  let previousBlank = true;
  let inList = false;
  let inBlock = false;
  for (const line of body.split('\n')) {
    const blank = line.trim().length === 0;
    const indented = /^( {4}|\t)/.test(line);
    if (!blank && !indented) inList = /^\s{0,3}(?:[-*+]|\d{1,9}[.)])\s/.test(line);
    if (indented && !blank && (inBlock || (previousBlank && !inList))) {
      ranges.push([at, at + line.length]);
      inBlock = true;
    } else if (!blank) {
      inBlock = false;
    }
    previousBlank = blank;
    at += line.length + 1;
  }
  return ranges;
}

/**
 * Mathematics, destinations, autolinks, bare addresses, link reference
 * definitions and raw HTML: what is resolved before the text around it, and
 * whose inside is never read as text (§3.10).
 */
function notTextRanges(body: string): Array<[number, number]> {
  const ranges: Array<[number, number]> = [];
  const add = (pattern: RegExp, group = 0): void => {
    for (const match of body.matchAll(pattern)) {
      const index = match.index ?? 0;
      const text = match[group] ?? '';
      const start = group === 0 ? index : index + match[0].indexOf(text);
      ranges.push([start, start + text.length]);
    }
  };
  // A block of mathematics, between lines of `$$`, and inline mathematics.
  add(/^[ \t]*\$\$[\s\S]*?^[ \t]*\$\$[ \t]*$/gm);
  add(/(?<![\\$])\$(?=\S)[^$\n]*?\S\$(?![$\d])/g);
  // The destination of a link or an image.
  add(/\]\(([^)\n]*)\)/g, 1);
  // A link reference definition, the whole line.
  add(/^ {0,3}\[(?!\^)[^\]\n]+\]:.*$/gm);
  // Autolinks and inline HTML tags.
  add(/<[A-Za-z][A-Za-z0-9+.-]*:[^>\s]*>/g);
  add(/<\/?[A-Za-z][^<>\n]*>/g);
  // A bare address, as GFM links it.
  add(/(?:https?:\/\/|www\.)[^\s<]+/g);
  // A block of raw HTML: a line that opens with a tag of a block, to the next
  // blank line, as CommonMark reads one (§3.10).
  add(
    /^ {0,3}<\/?(?:address|article|aside|blockquote|details|dialog|div|dl|fieldset|figcaption|figure|footer|form|h[1-6]|header|hr|li|main|nav|ol|p|pre|section|summary|table|tbody|td|tfoot|th|thead|tr|ul|script|style)\b[\s\S]*?(?=\n[ \t]*\n|(?![\s\S]))/gim,
  );
  return ranges;
}

/** The ranges of the targets of the wikilinks of the body, without the alias or the anchor. */
function wikilinkTargets(body: string): Array<[number, number]> {
  const ranges: Array<[number, number]> = [];
  for (const match of body.matchAll(/!?\[\[([^\]|#\n]*)/g)) {
    const start = (match.index ?? 0) + match[0].length - (match[1] ?? '').length;
    ranges.push([start, start + (match[1] ?? '').length]);
  }
  return ranges;
}
