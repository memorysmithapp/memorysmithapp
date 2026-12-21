/**
 * A JSON text read as a stream, a piece at a time (#728).
 *
 * The `.notebook` document used to be inflated whole, turned into one string
 * and parsed at once, so the worker held it three times over at its peak: the
 * bytes, the text and the objects. This reads it as its chunks arrive, and
 * hands over only the values the caller asks for, each parsed on its own: a
 * note, a folder, a row. Everything else is scanned for its structure and
 * dropped as it goes, so what is held at once is the piece at hand.
 *
 * Written by hand rather than taken from a dependency for the reason the zip
 * is (ADR-030): the document has a known shape, and what is needed of a
 * parser here is small — the structure, the keys and where each value starts
 * and ends. The value itself is given to `JSON.parse`, so a piece is read by
 * exactly the rules the whole document was.
 *
 * What the caller decides, for each value at a path, is one of three things:
 *
 *  - `capture`: the value is gathered and parsed, and handed over whole;
 *  - `descend`: it is opened, said to be opened and closed, and the caller is
 *    asked again about each value inside it;
 *  - `skip`: it is scanned past, its structure checked, and nothing of it kept.
 *
 * A value nobody captured is checked for its structure and its keys, never
 * byte by byte: a caller that must know the whole text is valid captures
 * every value of it, as the first pass of an import does.
 */

export type PathSegment = string | number;
export type Path = readonly PathSegment[];

export type Decision = 'capture' | 'descend' | 'skip';

export type JsonEvent =
  | { readonly type: 'value'; readonly path: Path; readonly value: unknown }
  | { readonly type: 'open'; readonly path: Path; readonly kind: 'object' | 'array' }
  | { readonly type: 'close'; readonly path: Path };

/** A text that is not JSON, or a value larger than a piece may be. */
export class MalformedJson extends Error {}

/**
 * The longest value gathered as one piece, in characters. A note, a row or a
 * file of a document up to `1.5` is far shorter; past this a piece is not
 * read, rather than reaching the longest string the runtime holds.
 */
export const MAX_PIECE_CHARS = 192 * 1024 * 1024;

const enum Expect {
  /** A value, at the root or after a key or a comma of an array. */
  Value,
  /** A value or the end, right after `[`. */
  ValueOrEnd,
  /** A key or the end, right after `{`. */
  KeyOrEnd,
  /** A key, after a comma of an object. */
  Key,
  Colon,
  /** A comma or the end of the container. */
  CommaOrEnd,
  /** Nothing but whitespace: the root value ended. */
  Done,
}

interface Frame {
  readonly kind: 'object' | 'array';
  /** The key of the value being read, in an object. */
  key: string | null;
  /** How many values an array read so far. */
  index: number;
  /** The path of this container, when the caller descended into it. */
  readonly path: Path | null;
  /** Keys this object already holds, when the caller descended into it. */
  readonly keys: Set<string> | null;
}

const isSpace = (c: number): boolean => c === 0x20 || c === 0x0a || c === 0x0d || c === 0x09;
const ATOM = /^(?:true|false|null|-?(?:0|[1-9]\d*)(?:\.\d+)?(?:[eE][+-]?\d+)?)$/;

/**
 * The events of a JSON text, as `decide` asks for them. The root must be an
 * object or an array, and the caller is asked about it with the path `[]`.
 * An object the caller descended into may not name a key twice: a piece read
 * apart from its siblings would otherwise be read twice.
 */
export async function* scanJson(
  chunks: AsyncIterable<Uint8Array | string>,
  decide: (path: Path) => Decision,
  maxPieceChars: number = MAX_PIECE_CHARS,
): AsyncGenerator<JsonEvent> {
  const decoder = new TextDecoder('utf-8');
  const stack: Frame[] = [];
  let expect: Expect = Expect.Value;

  // A string or an atom read across chunks.
  let inString = false;
  let escaped = false;
  let atom = '';
  let inAtom = false;
  /** A key being read, gathered so it can be decoded once it ends. */
  let keyParts: string[] | null = null;
  let keyStart = -1;

  // The value being captured, if any: the depth it started at and its text.
  let capturing = false;
  let captureDepth = 0;
  let captureParts: string[] = [];
  let captureLength = 0;
  let captureStart = 0;
  let capturePath: Path = [];
  /** Depth below which values are skipped: inside a `skip`, nothing is asked. */
  let skipDepth = -1;

  const pending: JsonEvent[] = [];

  const pathOf = (frame: Frame | undefined): Path | null => {
    if (!frame || frame.path === null) return frame ? null : [];
    return [...frame.path, frame.kind === 'object' ? (frame.key as string) : frame.index];
  };

  let buf = '';
  let i = 0;

  /** Ends the capture with the value whose last character is at `end` (exclusive). */
  const endCapture = (end: number): void => {
    const piece = buf.slice(captureStart, end);
    captureLength += piece.length;
    if (captureLength > maxPieceChars) throw new MalformedJson('a piece larger than may be read');
    captureParts.push(piece);
    const text = captureParts.length === 1 ? (captureParts[0] as string) : captureParts.join('');
    captureParts = [];
    captureLength = 0;
    capturing = false;
    let value: unknown;
    try {
      value = JSON.parse(text);
    } catch (error) {
      throw new MalformedJson('a value that is not JSON', { cause: error });
    }
    pending.push({ type: 'value', path: capturePath, value });
  };

  /** A value starts at `i`: asks what to do with it, when anything is asked at this depth. */
  const startValue = (container: boolean): 'capture' | 'descend' | 'skip' => {
    if (capturing || (skipDepth >= 0 && stack.length >= skipDepth)) return 'skip';
    const top = stack[stack.length - 1];
    const path = pathOf(top);
    if (path === null) return 'skip';
    const decided = decide(path);
    if (decided === 'capture') {
      capturing = true;
      captureDepth = stack.length;
      captureStart = i;
      captureParts = [];
      captureLength = 0;
      capturePath = path;
      return 'capture';
    }
    if (decided === 'skip') {
      if (container) skipDepth = stack.length + 1;
      return 'skip';
    }
    // A scalar where the caller wanted to look inside is handed over whole,
    // so the caller sees what it got instead.
    if (!container) {
      capturing = true;
      captureDepth = stack.length;
      captureStart = i;
      captureParts = [];
      captureLength = 0;
      capturePath = path;
      return 'capture';
    }
    return 'descend';
  };

  /** A value ended: the container it was in expects a comma or its end. */
  const valueEnded = (): void => {
    const top = stack[stack.length - 1];
    if (!top) {
      expect = Expect.Done;
      return;
    }
    if (top.kind === 'array') top.index += 1;
    expect = Expect.CommaOrEnd;
  };

  const open = (kind: 'object' | 'array'): void => {
    const decided = startValue(true);
    const parent = stack[stack.length - 1];
    const descended = decided === 'descend';
    const path = descended ? (pathOf(parent) ?? []) : null;
    stack.push({
      kind,
      key: null,
      index: 0,
      path,
      keys: descended && kind === 'object' ? new Set() : null,
    });
    if (descended && path) pending.push({ type: 'open', path, kind });
    expect = kind === 'object' ? Expect.KeyOrEnd : Expect.ValueOrEnd;
  };

  const close = (kind: 'object' | 'array'): void => {
    const top = stack.pop();
    if (!top || top.kind !== kind)
      throw new MalformedJson('a container closed by the other bracket');
    if (top.path !== null) pending.push({ type: 'close', path: top.path });
    if (skipDepth >= 0 && stack.length < skipDepth) skipDepth = -1;
    if (capturing && stack.length === captureDepth) endCapture(i + 1);
    valueEnded();
  };

  const endAtom = (): void => {
    if (!ATOM.test(atom)) throw new MalformedJson('a value that is not JSON');
    inAtom = false;
    atom = '';
    if (capturing && stack.length === captureDepth) endCapture(i);
    valueEnded();
  };

  const endKey = (end: number): void => {
    const parts = keyParts as string[];
    keyParts = null;
    const top = stack[stack.length - 1] as Frame;
    // Only a key of an object the caller looks into is ever asked for: the
    // keys of a piece are read again with it, by `JSON.parse`.
    if (top.path === null) {
      expect = Expect.Colon;
      return;
    }
    parts.push(buf.slice(keyStart, end));
    let key: string;
    try {
      key = JSON.parse(parts.join('')) as string;
    } catch (error) {
      throw new MalformedJson('a key that is not JSON', { cause: error });
    }
    if (top.keys) {
      if (top.keys.has(key)) throw new MalformedJson(`the key "${key}" twice in one object`);
      top.keys.add(key);
    }
    top.key = key;
    expect = Expect.Colon;
  };

  for await (const chunk of chunks) {
    buf = typeof chunk === 'string' ? chunk : decoder.decode(chunk, { stream: true });
    yield* drain(buf);
  }
  buf = decoder.decode();
  yield* drain(buf);
  if (inAtom) {
    i = buf.length;
    endAtom();
    yield* pending.splice(0);
  }
  if (inString || (expect as Expect) !== Expect.Done)
    throw new MalformedJson('the text ended before its value');

  function* drain(text: string): Generator<JsonEvent> {
    buf = text;
    const length = text.length;
    if (capturing) captureStart = 0;
    if (keyParts) keyStart = 0;
    for (i = 0; i < length; i++) {
      const c = text.charCodeAt(i);
      if (inString) {
        if (escaped) {
          escaped = false;
        } else if (c === 0x5c) {
          escaped = true;
        } else if (c === 0x22) {
          inString = false;
          if (keyParts) {
            endKey(i + 1);
          } else {
            if (capturing && stack.length === captureDepth) endCapture(i + 1);
            valueEnded();
          }
        }
        continue;
      }
      if (inAtom) {
        if (
          (c >= 0x30 && c <= 0x39) ||
          (c >= 0x61 && c <= 0x7a) ||
          c === 0x2d ||
          c === 0x2b ||
          c === 0x2e ||
          c === 0x45
        ) {
          atom += text[i];
          if (atom.length > 400) throw new MalformedJson('a value that is not JSON');
          continue;
        }
        endAtom();
      }
      if (isSpace(c)) continue;

      switch (expect) {
        case Expect.Done:
          throw new MalformedJson('text after the end of the value');
        case Expect.Colon:
          if (c !== 0x3a) throw new MalformedJson('a key without its colon');
          expect = Expect.Value;
          break;
        case Expect.KeyOrEnd:
        case Expect.Key:
          if (c === 0x7d && expect === Expect.KeyOrEnd) {
            close('object');
          } else if (c === 0x22) {
            inString = true;
            keyParts = [];
            keyStart = i;
          } else {
            throw new MalformedJson('an object whose key is not a string');
          }
          break;
        case Expect.CommaOrEnd: {
          const top = stack[stack.length - 1] as Frame;
          if (c === 0x2c) {
            expect = top.kind === 'object' ? Expect.Key : Expect.Value;
          } else if (c === 0x7d && top.kind === 'object') {
            close('object');
          } else if (c === 0x5d && top.kind === 'array') {
            close('array');
          } else {
            throw new MalformedJson('a value not followed by a comma or the end');
          }
          break;
        }
        case Expect.ValueOrEnd:
        case Expect.Value:
          if (c === 0x5d && expect === Expect.ValueOrEnd) {
            close('array');
          } else if (c === 0x7b) {
            open('object');
          } else if (c === 0x5b) {
            open('array');
          } else if (stack.length === 0) {
            throw new MalformedJson('a root that is neither an object nor an array');
          } else if (c === 0x22) {
            startValue(false);
            inString = true;
          } else if (
            c === 0x2d ||
            (c >= 0x30 && c <= 0x39) ||
            c === 0x74 ||
            c === 0x66 ||
            c === 0x6e
          ) {
            startValue(false);
            inAtom = true;
            atom = text[i] as string;
          } else {
            throw new MalformedJson('a character no JSON value starts with');
          }
          break;
      }
      if (pending.length > 0) yield* pending.splice(0);
    }
    // What a capture or a key gathered of this chunk is kept for the next.
    if (capturing) {
      const piece = text.slice(captureStart);
      captureLength += piece.length;
      if (captureLength > maxPieceChars) throw new MalformedJson('a piece larger than may be read');
      captureParts.push(piece);
    }
    if (keyParts) {
      keyParts.push(text.slice(keyStart));
      if (keyParts.reduce((total, part) => total + part.length, 0) > 64 * 1024) {
        throw new MalformedJson('a key longer than any key is');
      }
    }
    if (pending.length > 0) yield* pending.splice(0);
  }
}
