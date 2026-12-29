// @vitest-environment happy-dom
import { expect, it } from 'vitest';
import { entryAt } from './reading-position';

function pageAt(scroll: number): HTMLElement {
  const page = document.createElement('article');
  page.innerHTML = `
    <h2 class="reading-folder-name" id="plans" data-y="100"></h2>
    <h3 class="reading-folder-name" id="inner" data-y="300"></h3>
    <section class="reading-note" id="first" data-y="350"></section>
    <section class="reading-note" id="second" data-y="900"></section>`;
  for (const each of page.querySelectorAll<HTMLElement>('[data-y]')) {
    const top = Number(each.dataset['y']) - scroll;
    each.getBoundingClientRect = () => ({ top }) as DOMRect;
  }
  return page;
}

it.each([
  ['above everything', 0, 'plans'],
  ['at the start of a folder', 299, 'inner'],
  ['inside a note', 600, 'first'],
  ['past the last start', 2000, 'second'],
])('knows the entry being read %s', (_where, scroll, entry) => {
  expect(entryAt(pageAt(scroll), 0)).toBe(entry);
});

it('reads nothing on a page with nothing', () => {
  expect(entryAt(document.createElement('article'), 0)).toBeNull();
});
