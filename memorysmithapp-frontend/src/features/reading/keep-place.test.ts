// @vitest-environment happy-dom
/**
 * A browser that keeps no scroll anchor (#745): what is on the screen stays
 * where it is while the notes above it land.
 */

import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { holdAt } from './arrival';
import { keepPlace } from './keep-place';

let changed: (() => void) | null;
let box: HTMLElement;
let page: HTMLElement;
/** The height of each note, drawn one under the other from the top of the box. */
let heights: number[];

beforeEach(() => {
  changed = null;
  vi.stubGlobal(
    'ResizeObserver',
    class {
      constructor(private readonly report: (entries: { target: Element }[]) => void) {}
      private readonly watched: Element[] = [];
      observe(element: Element) {
        this.watched.push(element);
        changed = () => this.report(this.watched.map((target) => ({ target })));
      }
      disconnect() {
        changed = null;
      }
    },
  );
  heights = [320, 320, 320];
  box = document.createElement('div');
  box.style.overflowY = 'auto';
  page = document.createElement('article');
  box.append(page);
  document.body.append(box);
  heights.forEach((_, at) => {
    const note = document.createElement('section');
    note.className = 'reading-note';
    Object.defineProperty(note, 'offsetHeight', { get: () => heights[at] });
    note.getBoundingClientRect = () => {
      const top = heights.slice(0, at).reduce((sum, each) => sum + each, 0) - box.scrollTop;
      return { top, bottom: top + (heights[at] ?? 0) } as DOMRect;
    };
    page.append(note);
  });
  box.getBoundingClientRect = () => ({ top: 0, bottom: 800 }) as DOMRect;
});

afterEach(() => {
  document.body.innerHTML = '';
  vi.unstubAllGlobals();
});

const anchors = (supported: boolean) => vi.stubGlobal('CSS', { supports: () => supported });

it('moves the page by what the notes above the screen grew, and by nothing below', () => {
  anchors(false);
  keepPlace(page);
  changed?.();
  box.scrollTop = 700;
  heights = [1000, 250, 900];
  changed?.();
  // 680 more and 70 less above; the third is the one being read.
  expect(box.scrollTop).toBe(700 + 680 - 70);
});

/** The person scrolls the box to there. */
function scrollTo(top: number): void {
  box.scrollTop = top;
  box.dispatchEvent(new Event('scroll'));
}
const land = (at: number) => (page.children[at]!.innerHTML = '<div data-reading="ready"></div>');

it('keeps the end of a note that lands across the top while going up, and its start going down', () => {
  anchors(false);
  keepPlace(page);
  changed?.();
  scrollTo(900);
  scrollTo(500);
  // The second note starts above the screen and lands taller.
  heights = [320, 2000, 320];
  land(1);
  changed?.();
  expect(box.scrollTop).toBe(500 + 1680);

  scrollTo(2400);
  heights = [320, 2000, 900];
  land(2);
  changed?.();
  expect(box.scrollTop).toBe(2400);
});

it('follows the box that scrolls, which a turned phone changes', () => {
  anchors(false);
  const outer = document.createElement('main');
  outer.style.overflowY = 'auto';
  outer.getBoundingClientRect = () => ({ top: 0, bottom: 800 }) as DOMRect;
  document.body.append(outer);
  outer.append(box);
  keepPlace(page);
  changed?.();
  box.style.overflowY = 'visible';
  outer.scrollTop = 700;
  page.querySelectorAll<HTMLElement>('.reading-note').forEach((note, at) => {
    note.getBoundingClientRect = () => {
      const top = heights.slice(0, at).reduce((sum, each) => sum + each, 0) - outer.scrollTop;
      return { top, bottom: top + (heights[at] ?? 0) } as DOMRect;
    };
  });
  heights = [1000, 320, 320];
  changed?.();
  expect(outer.scrollTop).toBe(1380);
});

it('leaves the page alone while an entry is held at the top, and goes on after', () => {
  anchors(false);
  keepPlace(page);
  const landed = changed;
  landed?.();
  const target = page.children[2] as HTMLElement;
  target.scrollIntoView = () => (box.scrollTop = heights[0]! + heights[1]!);
  const release = holdAt(target, page);
  heights = [1000, 320, 320];
  target.scrollIntoView();
  landed?.();
  expect(box.scrollTop).toBe(1320);

  release();
  heights = [1100, 320, 320];
  landed?.();
  expect(box.scrollTop).toBe(1420);
});

it('leaves it to a browser that keeps its own anchor', () => {
  anchors(true);
  keepPlace(page);
  expect(changed).toBeNull();
});

it('lets go', () => {
  anchors(false);
  const release = keepPlace(page);
  release();
  expect(changed).toBeNull();
});
