/**
 * LinkForms: where each form of link stands in a body already stripped of
 * code, read in one pass, whatever the body holds (INV-05).
 *
 * Each reader answers exactly what the regular expression written in its
 * comment answers with `matchAll`, match by match and group by group: what is
 * a link is the specification's, and nothing here widens or narrows it. What
 * changed is how it is read. Those expressions let a class run to the end of
 * the note or of the line and then failed, so a note of nothing but `[` read
 * the rest of itself again from every `[`, in a time that grew with the square
 * of its length. Here a run is found once, by a finder that remembers its last
 * answer, and every start that shares the run reads the answer.
 *
 * The groups are the expression's: an index the expression captured nothing
 * for is `undefined`.
 */

import { isLineTerminatorCode, isSpaceCode, stopFinder } from '@memorysmithapp/kernel';

/** One match: the groups of the expression, the first at index 1, and nothing at 0. */
export type FormMatch = ReadonlyArray<string | undefined>;

const CLOSE = 0x5d; // ]
const PIPE = 0x7c; // |
const NEWLINE = 0x0a;

const isClose = (code: number): boolean => code === CLOSE;
const isCloseOrPipe = (code: number): boolean => code === CLOSE || code === PIPE;
const isCloseOrNewline = (code: number): boolean => code === CLOSE || code === NEWLINE;
const isNotSpace = (code: number): boolean => !isSpaceCode(code);

/** The next index of `needle` in `text` at or after `from`, or -1. */
function nextIndex(text: string, needle: string, from: number): number {
  return from > text.length ? -1 : text.indexOf(needle, from);
}

/**
 * `/(!)?\[\[([^\]|]+)(?:\|[^\]]*)?\]\]/g`: a wikilink or an embed, its target
 * and, after a pipe, an alias that is never captured.
 */
export function wikilinkMatches(body: string): FormMatch[] {
  const found: FormMatch[] = [];
  const targetEnd = stopFinder(body, isCloseOrPipe);
  const aliasEnd = stopFinder(body, isClose);
  let resume = 0;
  for (let open = body.indexOf('[['); open !== -1;) {
    const embed = open - 1 >= resume && body[open - 1] === '!';
    const end = targetEnd(open + 2);
    let close = -1;
    if (end > open + 2 && end < body.length) {
      if (body[end] === ']') {
        if (body[end + 1] === ']') close = end;
      } else {
        const alias = aliasEnd(end + 1);
        if (alias < body.length && body[alias + 1] === ']') close = alias;
      }
    }
    if (close === -1) {
      open = nextIndex(body, '[[', open + 1);
      continue;
    }
    found.push([undefined, embed ? '!' : undefined, body.slice(open + 2, end)]);
    resume = close + 2;
    open = nextIndex(body, '[[', resume);
  }
  return found;
}

/**
 * `/(?<!!)\[[^\]]*\]\(([^)\s]+)(?:\s+"[^"]*")?\)/g`: an inline link, never an
 * image, and its destination.
 */
export function markdownLinkMatches(body: string): FormMatch[] {
  const found: FormMatch[] = [];
  const textEnd = stopFinder(body, isClose);
  const destinationEnd = stopFinder(body, (code) => code === 0x29 || isSpaceCode(code));
  const spacesEnd = stopFinder(body, isNotSpace);
  const titleEnd = stopFinder(body, (code) => code === 0x22);

  /** What follows the `]` at `close`, the same for every `[` that runs to it. */
  const after = (close: number): { end: number; destination: string } | null => {
    if (body[close + 1] !== '(') return null;
    const start = close + 2;
    const end = destinationEnd(start);
    if (end === start || end >= body.length) return null;
    if (body[end] === ')') return { end: end + 1, destination: body.slice(start, end) };
    const quote = spacesEnd(end);
    if (body[quote] !== '"') return null;
    const closing = titleEnd(quote + 1);
    if (closing >= body.length || body[closing + 1] !== ')') return null;
    return { end: closing + 2, destination: body.slice(start, end) };
  };

  for (let open = body.indexOf('['); open !== -1;) {
    if (body[open - 1] === '!') {
      open = nextIndex(body, '[', open + 1);
      continue;
    }
    const close = textEnd(open + 1);
    if (close >= body.length) break;
    const link = after(close);
    if (!link) {
      // Every `[` before the `]` runs into it as well, and fails there.
      open = nextIndex(body, '[', close);
      continue;
    }
    found.push([undefined, link.destination]);
    open = nextIndex(body, '[', link.end);
  }
  return found;
}

/**
 * The two forms of a reference, `[text][label]` and `![alt][label]`, which
 * differ only in the `!` in front: `/(?<!!)\[([^\]\n]*)\]\[([^\]\n]*)\]/g`
 * and `/!\[([^\]\n]*)\]\[([^\]\n]*)\]/g`.
 */
function referenceMatches(body: string, image: boolean): FormMatch[] {
  const found: FormMatch[] = [];
  const firstEnd = stopFinder(body, isCloseOrNewline);
  const secondEnd = stopFinder(body, isCloseOrNewline);
  const marker = image ? '![' : '[';
  for (let at = body.indexOf(marker); at !== -1;) {
    if (!image && body[at - 1] === '!') {
      at = nextIndex(body, marker, at + 1);
      continue;
    }
    const open = at + marker.length - 1;
    const close = firstEnd(open + 1);
    if (body[close] !== ']' || body[close + 1] !== '[') {
      at = nextIndex(body, marker, at + 1);
      continue;
    }
    const end = secondEnd(close + 2);
    if (body[end] !== ']') {
      at = nextIndex(body, marker, at + 1);
      continue;
    }
    found.push([undefined, body.slice(open + 1, close), body.slice(close + 2, end)]);
    at = nextIndex(body, marker, end + 1);
  }
  return found;
}

/** `/(?<!!)\[([^\]\n]*)\]\[([^\]\n]*)\]/g`: `[text][label]` and `[label][]`. */
export function referenceLinkMatches(body: string): FormMatch[] {
  return referenceMatches(body, false);
}

/** `/!\[([^\]\n]*)\]\[([^\]\n]*)\]/g`: `![alt][label]` and `![label][]`. */
export function referenceImageMatches(body: string): FormMatch[] {
  return referenceMatches(body, true);
}

/** Whether what follows a shortcut leaves it one: not `[`, `(` or `:`. */
function endsShortcut(character: string | undefined): boolean {
  return character !== '[' && character !== '(' && character !== ':';
}

/**
 * `/(^|[^[!\]])\[([^\]\n]+)\](?![[(:])/g`: `[label]` on its own, the
 * character before it, or the body's start, in the first group.
 */
export function shortcutLinkMatches(body: string): FormMatch[] {
  const found: FormMatch[] = [];
  const labelEnd = stopFinder(body, isCloseOrNewline);
  let resume = 0;
  for (let open = body.indexOf('['); open !== -1; open = nextIndex(body, '[', open + 1)) {
    const before = body[open - 1];
    const starts =
      open === 0 || (open - 1 >= resume && before !== '[' && before !== '!' && before !== ']');
    if (!starts) continue;
    const close = labelEnd(open + 1);
    if (close === open + 1 || body[close] !== ']' || !endsShortcut(body[close + 1])) continue;
    found.push([undefined, open === 0 ? '' : before, body.slice(open + 1, close)]);
    resume = close + 1;
    open = close;
  }
  return found;
}

/** `/!\[([^\]\n]+)\](?![[(:])/g`: `![label]` on its own. */
export function shortcutImageMatches(body: string): FormMatch[] {
  const found: FormMatch[] = [];
  const labelEnd = stopFinder(body, isCloseOrNewline);
  for (let at = body.indexOf('!['); at !== -1;) {
    const close = labelEnd(at + 2);
    if (close === at + 2 || body[close] !== ']' || !endsShortcut(body[close + 1])) {
      at = nextIndex(body, '![', at + 1);
      continue;
    }
    found.push([undefined, body.slice(at + 2, close)]);
    at = nextIndex(body, '![', close + 1);
  }
  return found;
}

/**
 * `/^ {0,3}\[(?!\^)([^\]\n]+)\]:[ \t]*<?([^\s>]+)>?/gm`: a definition, its
 * label and its destination, at the start of a line.
 */
export function definitionMatches(body: string): FormMatch[] {
  const found: FormMatch[] = [];
  const labelEnd = stopFinder(body, isCloseOrNewline);
  const destinationEnd = stopFinder(body, (code) => code === 0x3e || isSpaceCode(code));
  let resume = 0;
  let start = 0;
  while (start <= body.length) {
    let next = start;
    while (next < body.length && !isLineTerminatorCode(body.charCodeAt(next))) next += 1;
    const lineStart = start;
    start = next + 1;
    if (lineStart < resume) continue;

    let open = lineStart;
    while (open < lineStart + 3 && body[open] === ' ') open += 1;
    if (body[open] !== '[' || body[open + 1] === '^') continue;
    const close = labelEnd(open + 1);
    if (close === open + 1 || body[close] !== ']' || body[close + 1] !== ':') continue;
    let at = close + 2;
    while (body[at] === ' ' || body[at] === '\t') at += 1;

    let destination: [number, number] | null = null;
    if (body[at] === '<') {
      const end = destinationEnd(at + 1);
      if (end > at + 1) destination = [at + 1, end];
    }
    if (!destination) {
      // Without the `<`, which the destination then begins with.
      const end = at < body.length ? Math.max(at + 1, destinationEnd(at + 1)) : at;
      if (end > at && body[at] !== '>' && !isSpaceCode(body.charCodeAt(at))) {
        destination = [at, end];
      }
    }
    if (!destination) continue;
    const [from, to] = destination;
    found.push([undefined, body.slice(open + 1, close), body.slice(from, to)]);
    resume = body[to] === '>' ? to + 1 : to;
  }
  return found;
}

/**
 * `/!\[(?:[^\]\\\n]|\\.)*\]\(\s*(<[^>\n]*>|[^)\s]+)(?:\s+(?:"[^"\n]*"|'[^'\n]*'))?\s*\)/g`:
 * an inline image and its destination, bare or between angle brackets.
 */
export function imageMatches(body: string): FormMatch[] {
  const found: FormMatch[] = [];
  const first = body.indexOf('![');
  if (first === -1) return found;

  // Where the description that starts at each index ends, at its `]`, or -1
  // where it cannot: a backslash takes the character after it, whatever it
  // is but the end of a line, and a line break ends it.
  const descriptionEnd = new Int32Array(body.length + 2).fill(-1);
  for (let at = body.length - 1; at >= first; at--) {
    const code = body.charCodeAt(at);
    if (code === CLOSE) descriptionEnd[at] = at;
    else if (code === NEWLINE) descriptionEnd[at] = -1;
    else if (code === 0x5c) {
      const escaped = at + 1 < body.length && !isLineTerminatorCode(body.charCodeAt(at + 1));
      descriptionEnd[at] = escaped ? (descriptionEnd[at + 2] ?? -1) : -1;
    } else descriptionEnd[at] = descriptionEnd[at + 1] ?? -1;
  }

  const spacesAfterParen = stopFinder(body, isNotSpace);
  const bracketedEnd = stopFinder(body, (code) => code === 0x3e || code === NEWLINE);
  const bareEnd = stopFinder(body, (code) => code === 0x29 || isSpaceCode(code));

  /**
   * Where the image ends once its destination ends at `end`, or -1: a title
   * if one follows, then the `)`. One reader for each form of destination, so
   * each is asked in increasing order.
   */
  const restReader = (): ((end: number) => number) => {
    const spacesAfterDestination = stopFinder(body, isNotSpace);
    const spacesAfterTitle = stopFinder(body, isNotSpace);
    const doubleEnd = stopFinder(body, (code) => code === 0x22 || code === NEWLINE);
    const singleEnd = stopFinder(body, (code) => code === 0x27 || code === NEWLINE);
    return (end) => {
      if (end < body.length && isSpaceCode(body.charCodeAt(end))) {
        const quote = spacesAfterDestination(end);
        const mark = body[quote];
        if (mark === '"' || mark === "'") {
          const closing = (mark === '"' ? doubleEnd : singleEnd)(quote + 1);
          if (body[closing] === mark) {
            const paren = spacesAfterTitle(closing + 1);
            if (body[paren] === ')') return paren + 1;
          }
        }
      }
      const paren = spacesAfterDestination(end);
      return body[paren] === ')' ? paren + 1 : -1;
    };
  };
  const afterBracketed = restReader();
  const afterBare = restReader();

  /** What follows the `]` at `close`, the same for every image that runs to it. */
  const after = (close: number): { end: number; destination: string } | null => {
    if (body[close + 1] !== '(') return null;
    const start = spacesAfterParen(close + 2);
    if (body[start] === '<') {
      const bracket = bracketedEnd(start + 1);
      if (body[bracket] === '>') {
        const end = afterBracketed(bracket + 1);
        if (end !== -1) return { end, destination: body.slice(start, bracket + 1) };
      }
    }
    const bare = bareEnd(start);
    if (bare === start) return null;
    const end = afterBare(bare);
    return end === -1 ? null : { end, destination: body.slice(start, bare) };
  };

  for (let at = first; at !== -1;) {
    const close = descriptionEnd[at + 2] ?? -1;
    if (close === -1) {
      at = nextIndex(body, '![', at + 1);
      continue;
    }
    const image = after(close);
    if (!image) {
      // Every image that starts before the `]` reads its description to it
      // as well, and fails there.
      at = nextIndex(body, '![', close);
      continue;
    }
    found.push([undefined, image.destination]);
    at = nextIndex(body, '![', image.end);
  }
  return found;
}
