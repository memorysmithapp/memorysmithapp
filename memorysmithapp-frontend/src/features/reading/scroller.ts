/**
 * The box that scrolls the page, which is not the window: the margin of an
 * observer grows its root alone, and a scroll box between the root and the
 * note clips it away.
 */
export function scrollerOf(element: Element): Element | null {
  for (let parent = element.parentElement; parent; parent = parent.parentElement) {
    if (/auto|scroll/.test(getComputedStyle(parent).overflowY)) return parent;
  }
  return null;
}
