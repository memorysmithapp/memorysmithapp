import { describe, expect, it } from 'vitest';
import { folder, note } from './reading-fixtures';
import { readingOrder, type ReadingEntry } from './reading-order';

const said = (entries: ReadingEntry[]) =>
  entries.map((entry) =>
    entry.kind === 'folder'
      ? `${'  '.repeat(entry.depth)}[${entry.folder.name}]`
      : `${'  '.repeat(entry.depth)}${entry.note.name}`,
  );

describe('the order of reading mode (#745)', () => {
  it('draws each folder, then its subfolders, then its notes, as the side menu does', () => {
    const folders = [
      folder('1', 'A', {
        notes: [note('a2', 'a2'), note('a1', 'a1')],
        children: [
          folder('2', 'B', {
            notes: [note('b1', 'b1')],
            children: [folder('3', 'C', { notes: [note('c1', 'c1')] })],
          }),
        ],
      }),
      folder('4', 'D', { notes: [note('d1', 'd1')] }),
    ];
    expect(said(readingOrder(folders))).toEqual([
      '[A]',
      '  [B]',
      '    [C]',
      '      c1',
      '    b1',
      // The order the folder keeps, never sorted again here.
      '  a2',
      '  a1',
      '[D]',
      '  d1',
    ]);
  });

  it('leaves out archived notes, and a folder left with nothing to read', () => {
    const folders = [
      folder('1', 'A', {
        notes: [note('a1', 'a1'), note('a2', 'gone', { archivedAt: '2026-12-01T00:00:00Z' })],
        children: [
          folder('2', 'Empty'),
          folder('3', 'Archived', {
            children: [
              folder('4', 'Deeper', {
                notes: [note('x', 'x', { archivedAt: '2026-12-01T00:00:00Z' })],
              }),
            ],
          }),
        ],
      }),
    ];
    expect(said(readingOrder(folders))).toEqual(['[A]', '  a1']);
    expect(readingOrder([folder('5', 'Nothing')])).toEqual([]);
  });

  it('of one folder holds that folder and what is under it alone', () => {
    const inner = folder('2', 'B', { notes: [note('b1', 'b1')] });
    folder('1', 'A', { notes: [note('a1', 'a1')], children: [inner] });
    expect(said(readingOrder([inner]))).toEqual(['[B]', '  b1']);
  });
});
