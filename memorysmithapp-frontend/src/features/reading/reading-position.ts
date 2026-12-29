/**
 * The entry being read (#745): the last one that starts at `line` or above it,
 * and the first of the page before any does.
 */
export function entryAt(page: HTMLElement, line: number): string | null {
  let read: string | null = null;
  for (const entry of page.querySelectorAll('.reading-folder-name, .reading-note')) {
    // A pixel or two of rounding: an entry that was arrived at is read.
    if (read !== null && entry.getBoundingClientRect().top > line + 2) break;
    read = entry.id;
  }
  return read;
}
