/**
 * Parameter references (MemorySmith Markdown Specification §7.14): `{{name}}`,
 * where a value goes in a note of a model, filled in when a notebook is created
 * from it.
 *
 * This is the reader of that notation, and the only one (INV-05). Discovery
 * asks it which wikilinks name no note yet and which attributes nobody has
 * given a value; Portability asks it where each value goes, and what a model
 * writes that it never declared. It reads the notation and nothing else: what
 * a parameter is — its type, whether it is required, its default — is declared
 * by the model, outside its notes, and is no business of this file.
 *
 * Where it is read is where the specification says text is: a paragraph, a
 * heading, a list item, a table cell, a callout, the text of a link, the target
 * and the alias of a wikilink, and a value of the frontmatter. Never inside
 * code — a span, a fenced block, an indented block, a `mermaid` diagram —, in
 * mathematics, in the destination of a link or an image, in an autolink or a
 * bare address, in a link reference definition, or in raw HTML.
 */

import { frontmatterBlock } from './frontmatter.js';
import { codeRanges } from './markdown-code.js';
import { isLineTerminatorCode, isSpaceCode, stopFinder } from './text-scan.js';

/** A name: a letter or `_`, then letters, combining marks, digits, `_` and `-`. */
const NAME = /^[\p{L}_][\p{L}\p{M}\p{N}_-]*$/u;
const NAME_CHARACTER = /[\p{L}\p{M}\p{N}_-]/u;

/** Where a reference stands, which decides how a value is written there. */
export type ReferencePlace =
  /** The whole of a value of the frontmatter, quoted or not. */
  | 'frontmatter-value'
  /** Inside a text value of the frontmatter, among other characters. */
  | 'frontmatter-text'
  /** The target of a wikilink, which names a note once filled in. */
  | 'wikilink-target'
  /** Anywhere else text is read. */
  | 'text';

export interface ParameterReference {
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
export function isParameterName(name: string): boolean {
  return NAME.test(name);
}

/**
 * The references a run of plain text writes, honouring only the escapes: a
 * name of a notebook or a folder, a description, or a stretch of a note that
 * the caller already knows is text.
 */
export function textReferences(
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
export function parameterReferences(markdown: string): ParameterReference[] {
  const block = frontmatterBlock(markdown);
  if (block === null) return bodyReferences(markdown, 0);
  const blockStart = markdown.indexOf('\n') + 1;
  const bodyStart = markdown.indexOf('---', blockStart + block.length) + 3;
  return [
    ...frontmatterReferences(block, blockStart),
    ...bodyReferences(markdown.slice(bodyStart), bodyStart),
  ];
}

/** The distinct names a note references, in the order each first appears. */
export function parameterNames(markdown: string): string[] {
  return [...new Set(parameterReferences(markdown).map((reference) => reference.name))];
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
        for (const reference of valueReferences(text, valueStart + start)) found.push(reference);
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
  const inside = coveredBy([
    ...codeRanges(body),
    ...indentedCodeRanges(body),
    ...notTextRanges(body),
  ]);
  const targets = wikilinkTargets(body);
  return textReferences(body)
    .filter((reference) => !inside(reference.start) && !inside(reference.end - 1))
    .map((reference) => ({
      ...reference,
      start: reference.start + offset,
      end: reference.end + offset,
      place: withinTarget(targets, reference.start, reference.end)
        ? ('wikilink-target' as const)
        : ('text' as const),
    }));
}

/**
 * Whether an index falls inside any of the half-open ranges, asked of the
 * ranges joined and in order, so each question is a search and not a pass
 * over every range.
 */
function coveredBy(ranges: Array<[number, number]>): (index: number) => boolean {
  const joined: Array<[number, number]> = [];
  for (const [start, end] of [...ranges].sort((a, b) => a[0] - b[0])) {
    if (end <= start) continue;
    const last = joined[joined.length - 1];
    if (last && start <= last[1]) last[1] = Math.max(last[1], end);
    else joined.push([start, end]);
  }
  return (index) => {
    let low = 0;
    let high = joined.length - 1;
    while (low <= high) {
      const middle = (low + high) >> 1;
      const [start, end] = joined[middle] ?? [0, 0];
      if (index < start) high = middle - 1;
      else if (index >= end) low = middle + 1;
      else return true;
    }
    return false;
  };
}

/**
 * Whether `[start, end)` lies inside one target. The targets are apart and in
 * the order they are written, so the one that can hold it is the last that
 * starts at or before it.
 */
function withinTarget(targets: Array<[number, number]>, start: number, end: number): boolean {
  let low = 0;
  let high = targets.length - 1;
  let candidate = -1;
  while (low <= high) {
    const middle = (low + high) >> 1;
    if ((targets[middle]?.[0] ?? Infinity) <= start) {
      candidate = middle;
      low = middle + 1;
    } else {
      high = middle - 1;
    }
  }
  const target = targets[candidate];
  return target !== undefined && end <= target[1];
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
  const add = (pattern: RegExp): void => {
    for (const match of body.matchAll(pattern)) {
      const index = match.index ?? 0;
      ranges.push([index, index + match[0].length]);
    }
  };
  // One by one: a body may hold more ranges than a call takes arguments.
  const addAll = (found: Array<[number, number]>): void => {
    for (const range of found) ranges.push(range);
  };
  // A block of mathematics, between lines of `$$`, and inline mathematics.
  addAll(mathBlocks(body));
  add(/(?<![\\$])\$(?=\S)[^$\n]*?\S\$(?![$\d])/g);
  // The destination of a link or an image.
  addAll(destinations(body));
  // A link reference definition, the whole line.
  addAll(definitionLines(body));
  // Autolinks and inline HTML tags.
  addAll(autolinks(body));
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

/*
 * The four readers below are scanners, each one pass over the body, where
 * the expressions they replace read a run again from every place the form
 * could start (`text-scan.ts`). Each answers exactly the ranges its
 * expression matched, the expression kept beside it.
 */

/** Where each line starts: the body's start, and after every line terminator. */
function lineStarts(body: string): number[] {
  const starts = [0];
  for (let at = 0; at < body.length; at++) {
    if (isLineTerminatorCode(body.charCodeAt(at))) starts.push(at + 1);
  }
  return starts;
}

/** Past the spaces and tabs from `at`. */
function pastBlanks(body: string, at: number): number {
  let cursor = at;
  while (body[cursor] === ' ' || body[cursor] === '\t') cursor += 1;
  return cursor;
}

/** `/^[ \t]*\$\$[\s\S]*?^[ \t]*\$\$[ \t]*$/gm`: a line of `$$` to the next line that is only `$$`. */
function mathBlocks(body: string): Array<[number, number]> {
  const starts = lineStarts(body);
  // Every line that can close a block, with where its match ends.
  const closings: Array<[number, number]> = [];
  for (const start of starts) {
    const run = pastBlanks(body, start);
    if (body[run] !== '$' || body[run + 1] !== '$') continue;
    const end = pastBlanks(body, run + 2);
    if (end === body.length || isLineTerminatorCode(body.charCodeAt(end))) {
      closings.push([start, end]);
    }
  }
  const ranges: Array<[number, number]> = [];
  let resume = 0;
  let closing = 0;
  for (const start of starts) {
    if (start < resume) continue;
    const run = pastBlanks(body, start);
    if (body[run] !== '$' || body[run + 1] !== '$') continue;
    while (closing < closings.length && (closings[closing]?.[0] ?? 0) < run + 2) closing += 1;
    const found = closings[closing];
    if (!found) break;
    ranges.push([start, found[1]]);
    resume = found[1];
  }
  return ranges;
}

/** `/\]\(([^)\n]*)\)/g`, its group: the destination between `](` and `)`. */
function destinations(body: string): Array<[number, number]> {
  const ranges: Array<[number, number]> = [];
  let at = body.indexOf('](');
  while (at !== -1) {
    let end = at + 2;
    while (end < body.length && body[end] !== ')' && body[end] !== '\n') end += 1;
    if (body[end] === ')') {
      ranges.push([at + 2, end]);
      at = body.indexOf('](', end + 1);
    } else {
      // Every `](` before the stop runs into it as well, and fails there.
      at = body.indexOf('](', end);
    }
  }
  return ranges;
}

/** `/^ {0,3}\[(?!\^)[^\]\n]+\]:.*$/gm`: a line that defines a label, whole. */
function definitionLines(body: string): Array<[number, number]> {
  const ranges: Array<[number, number]> = [];
  const labelEnd = stopFinder(body, (code) => code === 0x5d || code === 0x0a);
  const lineEnd = (from: number): number => {
    let at = from;
    while (at < body.length && !isLineTerminatorCode(body.charCodeAt(at))) at += 1;
    return at;
  };
  let resume = 0;
  for (const start of lineStarts(body)) {
    if (start < resume) continue;
    let open = start;
    while (open < start + 3 && body[open] === ' ') open += 1;
    if (body[open] !== '[' || body[open + 1] === '^') continue;
    const close = labelEnd(open + 1);
    if (close === open + 1 || body[close] !== ']' || body[close + 1] !== ':') continue;
    const end = lineEnd(close + 2);
    ranges.push([start, end]);
    resume = end;
  }
  return ranges;
}

const isLetter = (character: string | undefined): boolean =>
  character !== undefined && /[A-Za-z]/.test(character);
const isSchemeCharacter = (character: string | undefined): boolean =>
  character !== undefined && /[A-Za-z0-9+.-]/.test(character);

/** `/<[A-Za-z][A-Za-z0-9+.-]*:[^>\s]*>/g`: an autolink, `<scheme:…>`. */
function autolinks(body: string): Array<[number, number]> {
  const ranges: Array<[number, number]> = [];
  let at = body.indexOf('<');
  while (at !== -1) {
    if (!isLetter(body[at + 1])) {
      at = body.indexOf('<', at + 1);
      continue;
    }
    let colon = at + 2;
    while (isSchemeCharacter(body[colon])) colon += 1;
    if (body[colon] !== ':') {
      at = body.indexOf('<', at + 1);
      continue;
    }
    let end = colon + 1;
    while (end < body.length && body[end] !== '>' && !isSpaceCode(body.charCodeAt(end))) end += 1;
    if (body[end] === '>') {
      ranges.push([at, end + 1]);
      at = body.indexOf('<', end + 1);
    } else {
      // Every `<` before the stop that gets this far runs into it as well.
      at = body.indexOf('<', end);
    }
  }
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
