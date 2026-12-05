import { useEffect, useRef, useState, type RefObject } from 'react';

/**
 * Where a search found a note (#610, RN-DSC-074): a note opened from a hit of
 * the notebook's search draws every match of the terms searched highlighted,
 * and opens at the first one.
 *
 * The highlight is painted with the CSS Custom Highlight API: ranges over the
 * text the renderer drew, named in `CSS.highlights` and styled by
 * `::highlight(search-hit)`. Nothing is written into the page, so the note the
 * renderer and React keep is the note on the screen, and a code block, a
 * formula or a diagram is highlighted where its text matches without being
 * redrawn. A browser without the API draws the note as before.
 */

/** What a link to a note carries from the search. */
export interface SearchHighlightState {
  readonly highlight: readonly string[];
}

/** The name of the highlight in the registry, and of its style. */
export const SEARCH_HIGHLIGHT = 'search-hit';

/** The terms a page was opened with, or none. */
export function highlightOf(state: unknown): string[] {
  if (typeof state !== 'object' || state === null) return [];
  const terms = (state as { highlight?: unknown }).highlight;
  return Array.isArray(terms)
    ? terms.filter((each): each is string => typeof each === 'string' && each.trim() !== '')
    : [];
}

/**
 * The search's normalization (RN-DSC-026): case folded, accents stripped,
 * each character keeping as many units as it had, so a position in the
 * normalized text is the same in the text drawn. It is the kernel's, which
 * the frontend does not import; the terms arrive normalized by it.
 */
export function normalize(raw: string): string {
  let out = '';
  for (const character of raw) {
    const folded = character.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase();
    out += folded.length === character.length ? folded : character.toLowerCase();
  }
  return out;
}

/**
 * Where the terms occur in a text, as [start, end) offsets, left to right and
 * never overlapping: at one position the longest term wins.
 */
export function matchesIn(text: string, terms: readonly string[]): Array<[number, number]> {
  const wanted = [...new Set(terms.map(normalize).filter((each) => each !== ''))].sort(
    (left, right) => right.length - left.length,
  );
  if (wanted.length === 0) return [];
  const folded = normalize(text);
  const found: Array<[number, number]> = [];
  let at = 0;
  while (at < folded.length) {
    let next: [number, number] | null = null;
    for (const term of wanted) {
      const index = folded.indexOf(term, at);
      if (index >= 0 && (!next || index < next[0])) next = [index, index + term.length];
    }
    if (!next) break;
    found.push(next);
    at = next[1];
  }
  return found;
}

/**
 * Text no person reads as the note: the source of a formula, an editor, and
 * the line that says what is highlighted, which names the terms itself.
 */
const SKIPPED = 'script, style, textarea, input, .katex-mathml, .note-search-highlight';

interface HighlightRegistry {
  set(name: string, highlight: unknown): void;
  delete(name: string): void;
}

function registry(): { highlights: HighlightRegistry; make: (ranges: Range[]) => unknown } | null {
  const css = (globalThis as { CSS?: { highlights?: HighlightRegistry } }).CSS;
  const Highlight = (globalThis as { Highlight?: new (...ranges: Range[]) => unknown }).Highlight;
  if (!css?.highlights || !Highlight) return null;
  return { highlights: css.highlights, make: (ranges) => new Highlight(...ranges) };
}

/** The ranges of the matches in what a container draws. */
export function rangesIn(container: HTMLElement, terms: readonly string[]): Range[] {
  const ranges: Range[] = [];
  const walker = container.ownerDocument.createTreeWalker(container, NodeFilter.SHOW_TEXT, {
    acceptNode: (node) =>
      node.parentElement?.closest(SKIPPED) ? NodeFilter.FILTER_REJECT : NodeFilter.FILTER_ACCEPT,
  });
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    for (const [start, end] of matchesIn(node.textContent ?? '', terms)) {
      const range = container.ownerDocument.createRange();
      range.setStart(node, start);
      range.setEnd(node, end);
      ranges.push(range);
    }
  }
  return ranges;
}

/**
 * Paints the matches of the terms in what the container draws, following it
 * as the renderer finishes (a diagram, an embed, a table that loads), and
 * brings the first one into view once. Answers how many it found.
 */
export function useSearchHighlight(
  container: RefObject<HTMLElement | null>,
  terms: readonly string[],
  /** What the container draws: a new one paints anew. */
  drawn: unknown,
): number {
  const [count, setCount] = useState(0);
  const key = terms.join('\u0000');
  // The page is brought to the first match once per search, and never again
  // when the note is redrawn under the person reading it.
  const scrolled = useRef<string | null>(null);
  useEffect(() => {
    const element = container.current;
    const paint = registry();
    if (!element || !paint || key === '') {
      setCount(0);
      return;
    }
    const wanted = key.split('\u0000');
    let frame = 0;
    const draw = () => {
      frame = 0;
      const ranges = rangesIn(element, wanted);
      paint.highlights.set(SEARCH_HIGHLIGHT, paint.make(ranges));
      setCount(ranges.length);
      const first = ranges[0]?.startContainer.parentElement;
      if (first && scrolled.current !== key) {
        scrolled.current = key;
        first.scrollIntoView({ block: 'center' });
      }
    };
    draw();
    const observer = new MutationObserver(() => {
      if (!frame) frame = requestAnimationFrame(draw);
    });
    observer.observe(element, { childList: true, subtree: true, characterData: true });
    return () => {
      observer.disconnect();
      if (frame) cancelAnimationFrame(frame);
      paint.highlights.delete(SEARCH_HIGHLIGHT);
    };
  }, [container, key, drawn]);
  return count;
}
