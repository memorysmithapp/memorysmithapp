/**
 * The part of a note an address names, `#Section` or `#^block`, which the
 * preview of a part cuts (#260). An embed is expanded where the note is drawn,
 * by @memorysmithapp/markdown-renderer (#291), and never here.
 */

import { codeRegions, fenceRegions } from '@memorysmithapp/markdown-renderer';
import { headingKey } from './markdown';

const HEADING = /^(#{1,6})\s+(.+?)\s*$/;

/**
 * The block a `^identifier` names, or null when nothing names it (profile
 * §7.7).
 *
 * A block is what the parser would call one: a run of lines up to a blank
 * line. The identifier sits at the END of it, and the marker is left in the
 * text on purpose — `remarkBlockIds` takes it off the page, and cutting it
 * here would mean this function decides what the reader shows.
 *
 * An identifier that names nothing answers null, and the caller renders it the
 * way it renders a pending link. It is never an error: a notebook is read most
 * while it is being written.
 */
export function blockOf(markdown: string, identifier: string): string | null {
  const marker = new RegExp(`[ \\t]\\^${escapeRegExp(identifier)}[ \\t]*$`);
  const lines = markdown.split('\n');

  for (let index = 0; index < lines.length; index++) {
    if (!marker.test(lines[index] ?? '')) continue;
    // Walk back to the top of the block: the first line after a blank one.
    let start = index;
    while (start > 0 && (lines[start - 1] ?? '').trim().length > 0) start--;
    return lines
      .slice(start, index + 1)
      .join('\n')
      .trimEnd();
  }
  return null;
}

/** An anchor written `^id` addresses a block; anything else, a section. */
export function isBlockAnchor(anchor: string): boolean {
  return anchor.startsWith('^');
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/**
 * The section of a document, cut syntactically: from the heading whose slug
 * matches the anchor to the next heading of equal or higher level. No notebook
 * convention takes part in this, which is what keeps it on the right side of
 * PP4.
 *
 * A line inside a code fence is code, never a heading: a shell comment such as
 * `# Step 1` used to end the section and leave its code block empty (#292).
 * The fences are the renderer's, so the preview cuts where an embed does.
 */
export function sectionOf(markdown: string, anchor: string): string | null {
  const wanted = headingKey(anchor);
  const lines = markdown.split('\n');
  const fences = fenceRegions(markdown);
  let start = -1;
  let level = 0;
  let offset = 0;

  for (let index = 0; index < lines.length; index++) {
    const at = offset;
    offset += (lines[index] ?? '').length + 1;
    if (fences.some(([from, to]) => at >= from && at < to)) continue;

    const heading = HEADING.exec(lines[index] ?? '');
    if (!heading) continue;

    if (start === -1) {
      if (headingKey(heading[2] ?? '') === wanted) {
        start = index;
        level = (heading[1] ?? '').length;
      }
      continue;
    }
    if ((heading[1] ?? '').length <= level) {
      return lines.slice(start, index).join('\n').trimEnd();
    }
  }

  return start === -1 ? null : lines.slice(start).join('\n').trimEnd();
}

/** A footnote reference, `[^label]`, which a definition's `[^label]:` is not (§7.12). */
const FOOTNOTE_REFERENCE = /\[\^([^\]\s]+)\](?!:)/g;
/** The first line of a footnote definition, at the top level of the text. */
const FOOTNOTE_DEFINITION = /^ {0,3}\[\^([^\]\s]+)\]:/;

/** A footnote label as GFM matches it: without regard to case. */
const footnoteKey = (label: string): string => label.toLowerCase();

/**
 * The footnote definitions written at the top level of a text, by label, each
 * with the lines that continue it: indented ones, and the blank lines between
 * them. A line inside a code fence defines nothing.
 */
function footnoteDefinitions(markdown: string): Map<string, string> {
  const lines = markdown.split('\n');
  const fences = fenceRegions(markdown);
  const starts: number[] = [];
  let offset = 0;
  for (const line of lines) {
    starts.push(offset);
    offset += line.length + 1;
  }
  const inFence = (index: number) =>
    fences.some(([from, to]) => (starts[index] ?? 0) >= from && (starts[index] ?? 0) < to);

  const found = new Map<string, string>();
  for (let index = 0; index < lines.length; index++) {
    const label = FOOTNOTE_DEFINITION.exec(lines[index] ?? '')?.[1];
    if (label === undefined || inFence(index)) continue;
    let end = index + 1;
    while (
      end < lines.length &&
      ((lines[end] ?? '').trim().length === 0 || /^(?: {4}|\t)/.test(lines[end] ?? ''))
    ) {
      end++;
    }
    const key = footnoteKey(label);
    if (!found.has(key)) found.set(key, lines.slice(index, end).join('\n').trimEnd());
  }
  return found;
}

/** The labels a text references, outside its code, in the order it first does. */
function footnoteReferences(markdown: string): string[] {
  const code = codeRegions(markdown);
  const labels: string[] = [];
  for (const match of markdown.matchAll(FOOTNOTE_REFERENCE)) {
    const at = match.index;
    if (code.some(([from, to]) => at >= from && at < to)) continue;
    const key = footnoteKey(match[1] ?? '');
    if (!labels.includes(key)) labels.push(key);
  }
  return labels;
}

/**
 * A part cut out of a note, with the footnotes it cites that the note defines
 * outside it (#723): a reference is drawn as one only when the text it is
 * parsed in defines its label, so a section citing a note gathered at the end
 * of the note showed \`[^label]\` as its characters. Each definition the part
 * lacks is appended after it, as written in the note, and so is every one
 * those definitions cite in turn; a label the note never defines stays as it
 * is, as it does on the note page.
 */
export function withFootnotesOf(part: string, body: string): string {
  const own = footnoteDefinitions(part);
  const defined = footnoteDefinitions(body);
  const carried: string[] = [];
  const seen = new Set(own.keys());
  const wanted = footnoteReferences(part);
  while (wanted.length > 0) {
    const key = wanted.shift() ?? '';
    if (seen.has(key)) continue;
    seen.add(key);
    const definition = defined.get(key);
    if (definition === undefined) continue;
    carried.push(definition);
    wanted.push(...footnoteReferences(definition));
  }
  return carried.length === 0 ? part : `${part}\n\n${carried.join('\n\n')}`;
}
