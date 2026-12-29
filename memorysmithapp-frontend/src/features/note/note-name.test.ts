// @vitest-environment happy-dom
/** In a file of several notes, a note's name never ends a page above its text (#746). */

import { beforeEach, describe, expect, it } from 'vitest';
import { keepNameWithNote } from './paginate';

const page = (second: string) => {
  document.body.innerHTML =
    '<div class="page"><article class="print-note"><h1>One</h1><p>First.</p></article>' +
    `<article class="print-note"><div class="markdown"><h1>Two</h1>${second}</div></article></div>`;
  return document.querySelectorAll('.print-note')[1] as HTMLElement;
};
const from = (node: Node) => {
  const range = document.createRange();
  range.setStart(node, 0);
  range.setEndAfter(document.querySelector('.page')!.lastElementChild!);
  return range;
};
const startsAt = (range: Range | undefined) =>
  range && range.startContainer.childNodes[range.startOffset];

describe('keepNameWithNote (#746)', () => {
  beforeEach(() => void document.body.replaceChildren());

  it('moves the note whole when only its name fits on the page', () => {
    const note = page('<p id="text">Second.</p>');
    expect(startsAt(keepNameWithNote(from(note.querySelector('#text')!)))).toBe(note);
  });

  it('moves it too when its properties and the headings under it are all that fits', () => {
    const note = page(
      '<div class="properties-box">status open</div><h2>Summary</h2><p id="text">Second.</p>',
    );
    expect(startsAt(keepNameWithNote(from(note.querySelector('#text')!)))).toBe(note);
  });

  it.each([
    ['a table', ''],
    ['a title over a table', '<p><strong>Budget</strong></p>'],
  ])('moves a note that starts with %s, whose rows do not fit', (_case, title) => {
    const note = page(
      `<div class="markdown">${title}<table><thead><tr><th>Field</th></tr></thead>` +
        '<tbody><tr id="text"><td>One</td></tr></tbody></table></div>',
    );
    expect(startsAt(keepNameWithNote(from(note.querySelector('#text')!)))).toBe(note);
  });

  it('leaves a note whose table has a row on the page', () => {
    const note = page(
      '<div class="markdown"><table><thead><tr><th>Field</th></tr></thead>' +
        '<tbody><tr><td>One</td></tr><tr id="text"><td>Two</td></tr></tbody></table></div>',
    );
    expect(keepNameWithNote(from(note.querySelector('#text')!))).toBeUndefined();
  });

  it('leaves a note whose text began on the page', () => {
    const note = page('<p>Second.</p><p id="text">More of it.</p>');
    expect(keepNameWithNote(from(note.querySelector('#text')!))).toBeUndefined();
  });

  it('leaves a picture under the name where it is', () => {
    const note = page('<p><img alt="" /></p><p id="text">More of it.</p>');
    expect(keepNameWithNote(from(note.querySelector('#text')!))).toBeUndefined();
  });

  it('leaves a note that opens its page, which moving would not help', () => {
    const note = page('<p id="text">Second.</p>');
    note.previousElementSibling!.remove();
    expect(keepNameWithNote(from(note.querySelector('#text')!))).toBeUndefined();
  });
});
