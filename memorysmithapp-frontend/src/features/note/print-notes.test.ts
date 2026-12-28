/**
 * What goes in the file of several notes (#746): the notes in the order asked
 * for, whenever their answers arrive, and nothing at all when they are more
 * than the renderer lays in time.
 */

import { describe, expect, it, vi } from 'vitest';
import type { NoteDetail } from '../../shared/types/api';
import { LARGEST_PRINT, notesToPrint } from './print-notes';

const idsOf = (count: number) => Array.from({ length: count }, (_, at) => `note-${at}`);
const detail = (id: string, raw = 'text') => ({ id, raw }) as NoteDetail;
const reading = (raw: (id: string) => string = () => 'text') =>
  vi.fn(async (id: string) => detail(id, raw(id)));

describe('notesToPrint (#746)', () => {
  it('keeps the order asked for when the answers arrive the other way round', async () => {
    const ids = idsOf(20);
    const answered: string[] = [];
    const notes = await notesToPrint(ids, async (id) => {
      const at = ids.indexOf(id);
      await new Promise((done) => setTimeout(done, ids.length - at));
      answered.push(id);
      return detail(id);
    });
    expect(answered).not.toEqual(ids);
    expect(notes?.map((note) => note.id)).toEqual(ids);
  });

  it('answers an empty list for a file with no note', async () => {
    const read = reading();
    expect(await notesToPrint([], read)).toEqual([]);
    expect(read).not.toHaveBeenCalled();
  });

  it('takes as many notes as the limit', async () => {
    const notes = await notesToPrint(idsOf(100), reading());
    expect(notes).toHaveLength(100);
    expect(LARGEST_PRINT.notes).toBe(100);
  });

  it('refuses one note more than the limit without downloading any', async () => {
    const read = reading();
    expect(await notesToPrint(idsOf(101), read)).toBeNull();
    expect(read).not.toHaveBeenCalled();
  });

  it('takes a text of exactly 200 KB', async () => {
    const half = 'a'.repeat(100 * 1024);
    expect(
      await notesToPrint(
        idsOf(2),
        reading(() => half),
      ),
    ).toHaveLength(2);
  });

  it('refuses a text of one byte more than 200 KB', async () => {
    const half = 'a'.repeat(100 * 1024);
    const notes = await notesToPrint(
      idsOf(2),
      reading((id) => (id === 'note-1' ? `${half}a` : half)),
    );
    expect(notes).toBeNull();
  });

  it('counts bytes of UTF-8 and not characters', async () => {
    // Two bytes each: half as many characters as the limit fill it.
    const full = 'é'.repeat(100 * 1024);
    expect(
      await notesToPrint(
        ['a'],
        reading(() => full),
      ),
    ).toHaveLength(1);
    expect(
      await notesToPrint(
        ['a'],
        reading(() => `${full}é`),
      ),
    ).toBeNull();
  });

  it('stops asking for notes once the text is already too large', async () => {
    const read = reading(() => 'a'.repeat(LARGEST_PRINT.bytes + 1));
    expect(await notesToPrint(idsOf(100), read)).toBeNull();
    expect(read.mock.calls.length).toBeLessThan(100);
  });

  it('fails whole when one note cannot be read, never answering without it', async () => {
    const read = async (id: string) => {
      if (id === 'note-5') throw new Error('gone');
      return detail(id);
    };
    await expect(notesToPrint(idsOf(12), read)).rejects.toThrow('gone');
  });
});
