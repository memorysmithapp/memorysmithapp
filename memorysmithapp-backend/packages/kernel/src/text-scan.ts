/**
 * What the readers of the notation scan text with, so each reads a note in
 * one pass, whatever it holds.
 *
 * A reader written as a regular expression whose class runs to the end of a
 * line, or of the note, read that run again from every place the form could
 * start, and a note of nothing but `[` took a time that grew with the square
 * of its length. The scanners that replace those expressions ask where the
 * next stop of a run is through a finder that remembers its last answer, so a
 * run is read once however many starts share it.
 */

/** Whether a code unit is whitespace as `\s` reads it in a JavaScript expression. */
export function isSpaceCode(code: number): boolean {
  return (
    code === 0x20 ||
    (code >= 0x09 && code <= 0x0d) ||
    code === 0xa0 ||
    code === 0x1680 ||
    (code >= 0x2000 && code <= 0x200a) ||
    code === 0x2028 ||
    code === 0x2029 ||
    code === 0x202f ||
    code === 0x205f ||
    code === 0x3000 ||
    code === 0xfeff
  );
}

/** Whether a code unit ends a line as `.`, `^` and `$` read one: `\n`, `\r`, U+2028, U+2029. */
export function isLineTerminatorCode(code: number): boolean {
  return code === 0x0a || code === 0x0d || code === 0x2028 || code === 0x2029;
}

/**
 * A finder of the first index at or after `from` whose code unit `isStop`
 * accepts, or `text.length` when none does. It remembers its last answer: a
 * question asked from inside the stretch it last read is answered without
 * reading it again, so questions asked in increasing order cost one pass in
 * all. Each reader keeps one finder per question it asks in order.
 */
export function stopFinder(
  text: string,
  isStop: (code: number) => boolean,
): (from: number) => number {
  let readFrom = 0;
  let found = -1;
  return (from) => {
    if (from >= readFrom && from <= found) return found;
    let at = from;
    while (at < text.length && !isStop(text.charCodeAt(at))) at += 1;
    readFrom = from;
    found = at;
    return at;
  };
}
