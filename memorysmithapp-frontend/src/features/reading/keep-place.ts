import { scrollerOf } from './scroller';

/**
 * Keeps what is on the screen where it is while the notes above it land
 * (#745). A note takes a fixed room until it is drawn, and drawn it is taller
 * or shorter; most browsers keep their place by a scroll anchor, and one that
 * has none, as Safari before it had, would throw the text away from under the
 * person reading, so there the page is moved by what grew above the screen.
 *
 * A note that lands across the top of the screen keeps its end in place for
 * who is going up, reading what follows it, and its start for who goes down.
 *
 * Answers how to let go.
 */
export function keepPlace(page: HTMLElement): () => void {
  if (typeof ResizeObserver === 'undefined') return () => undefined;
  if (typeof CSS === 'undefined' || CSS.supports('overflow-anchor', 'auto')) return () => undefined;

  const known = new Map<Element, { height: number; landed: boolean }>();
  let last = 0;
  let goingUp = false;
  const onScroll = (event: Event) => {
    const box = scrollerOf(page);
    if (!box || event.target !== box) return;
    if (box.scrollTop !== last) goingUp = box.scrollTop < last;
    last = box.scrollTop;
  };

  const observer = new ResizeObserver((entries) => {
    // Asked each time: a wide and a narrow window scroll different boxes.
    const box = scrollerOf(page);
    if (!box) return;
    const top = box.getBoundingClientRect().top;
    // In the order of the page: what each one grew moves those after it.
    const changed = entries
      .map((entry) => entry.target as HTMLElement)
      .sort((a, b) => (a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING ? -1 : 1));
    let grown = 0;
    let above = 0;
    for (const note of changed) {
      const height = note.offsetHeight;
      const landed = note.querySelector('[data-reading="ready"]') !== null;
      const before = known.get(note) ?? { height, landed };
      known.set(note, { height, landed });
      const rect = note.getBoundingClientRect();
      // Where it started and ended before any of this.
      const start = rect.top - grown;
      grown += height - before.height;
      const end = rect.bottom - grown;
      const landing = landed && !before.landed && start < top && goingUp;
      if (end <= top || landing) above = grown;
    }
    // An entry held at the top is put there again by who holds it (arrival.ts).
    if (above === 0 || page.dataset['holding']) return;
    box.scrollTop += above;
    // Moved here and not by the person: it says nothing of where they go.
    last = box.scrollTop;
  });
  for (const note of page.querySelectorAll('.reading-note')) observer.observe(note);
  // Scrolling does not bubble, and the box is found when it scrolls.
  document.addEventListener('scroll', onScroll, { capture: true, passive: true });
  return () => {
    observer.disconnect();
    document.removeEventListener('scroll', onScroll, { capture: true });
  };
}
