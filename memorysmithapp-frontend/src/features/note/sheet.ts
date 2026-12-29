import { useEffect, useState, type RefObject } from 'react';
import type { PrintOrientation } from '@memorysmithapp/contracts';
import { usePreferences } from '../../shared/store/preferences';

/** What the page of one note (#258) and the page of several (#746) lay on paper alike. */

/** Paper is white whatever theme the reader chose, and the choice is given back. */
export function usePaper(): void {
  const setPaper = usePreferences((s) => s.setPaper);
  useEffect(() => {
    setPaper(true);
    return () => setPaper(false);
  }, [setPaper]);
}

/**
 * On a screen narrower than the sheet, the pages are scaled down to its
 * width rather than reflowed: a page of A4 shows what a page of A4 holds.
 */
export function useSheetScale(
  preview: RefObject<HTMLElement | null>,
  orientation: PrintOrientation,
): number {
  const [scale, setScale] = useState(1);
  useEffect(() => {
    const area = preview.current;
    if (!area) return;
    const sheetWidth = (orientation === 'landscape' ? 297 : 210) * (96 / 25.4);
    const measure = () => setScale(Math.min(1, (area.clientWidth - 16) / sheetWidth));
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(area);
    return () => observer.disconnect();
  }, [preview, orientation]);
  return scale;
}

/**
 * How small a table may shrink before it wraps instead: below this the type
 * stops being read, and a table that does not fit at it wraps its text.
 */
const SMALLEST_TABLE = 0.6;

/**
 * Fits every table of the sheet to its width. Wrapping is the stylesheet's
 * (`data-tables="wrap"`); shrinking is measured, a table at a time, because
 * only the drawn table knows how much wider than the sheet it is. Whatever is
 * still wider than the sheet after either breaks inside its words, which is
 * the last resort: it is what split "Kind" into three lines when it was the
 * first.
 */
export function fitTables(root: HTMLElement | null, fit: 'wrap' | 'shrink'): void {
  if (!root) return;
  for (const table of root.querySelectorAll<HTMLTableElement>('table')) {
    table.style.fontSize = '';
    table.classList.remove('is-wrapped', 'is-broken');
    const room = table.parentElement?.clientWidth ?? 0;
    if (room <= 0) continue;
    const fits = () => table.scrollWidth <= room;
    if (fit === 'shrink' && !fits()) {
      // The type shrinks and the padding of the cells does not, so one
      // measurement undershoots: measure again until it fits or reaches the floor.
      let scale = 1;
      for (let pass = 0; pass < 6 && !fits(); pass++) {
        scale = Math.max(SMALLEST_TABLE, scale * (room / table.scrollWidth) * 0.98);
        table.style.fontSize = `${Math.floor(scale * 100)}%`;
        if (scale === SMALLEST_TABLE) break;
      }
      if (!fits()) table.classList.add('is-wrapped');
    }
    if (!fits()) table.classList.add('is-broken');
  }
}

/**
 * The properties the renderer drew at the end of the note (#530) open a page
 * of their own, as a colophon: they are what is left after the body, its
 * footnotes and its appendices aside.
 */
export function markPropertiesAtTheEnd(root: HTMLElement | null): void {
  if (!root) return;
  for (const part of root.querySelectorAll<HTMLElement>('.note-properties')) {
    let next = part.nextElementSibling;
    while (next && !next.textContent?.trim()) next = next.nextElementSibling;
    const last = next === null || next.matches('.footnotes, .table-appendix, [role="status"]');
    part.classList.toggle('print-end', last && part.previousElementSibling !== null);
  }
}
