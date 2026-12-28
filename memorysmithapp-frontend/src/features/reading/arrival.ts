/**
 * Arriving at an entry of the contents (#745). The notes around the target are
 * only loaded once it is near the screen, and each one that lands above it
 * pushes it down, so scrolling to it once would end somewhere else. The target
 * is held at the top while the page changes size, and let go when the person
 * moves, or once no note is loading and nothing has moved for a while.
 */

/** How long the page stays still before the target is let go. */
export const QUIET_MS = 1500;

const TAKE_OVER = ['wheel', 'touchstart', 'pointerdown', 'keydown'] as const;

/** Holds `target` at the top of its scroll box; answers how to let go. */
export function holdAt(target: HTMLElement, page: HTMLElement): () => void {
  let quiet: ReturnType<typeof setTimeout> | undefined;
  let observer: ResizeObserver | null = null;

  const release = () => {
    clearTimeout(quiet);
    delete page.dataset['holding'];
    observer?.disconnect();
    for (const event of TAKE_OVER) window.removeEventListener(event, release, true);
  };
  const wait = () => {
    clearTimeout(quiet);
    quiet = setTimeout(() => {
      if (page.querySelector('[data-reading="loading"]')) wait();
      else release();
    }, QUIET_MS);
  };
  const align = () => {
    target.scrollIntoView({ block: 'start' });
    wait();
  };

  page.dataset['holding'] = 'true';
  for (const event of TAKE_OVER) {
    window.addEventListener(event, release, { capture: true, passive: true });
  }
  if (typeof ResizeObserver !== 'undefined') {
    observer = new ResizeObserver(align);
    // Each part and not only the page: two changes may cancel out in the
    // height of the whole and still move the target.
    observer.observe(page);
    for (const part of page.querySelectorAll('.reading-contents, .reading-note')) {
      observer.observe(part);
    }
  }
  align();
  return release;
}
