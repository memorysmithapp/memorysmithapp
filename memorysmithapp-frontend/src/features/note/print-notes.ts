import type { NoteDetail } from '../../shared/types/api';

/**
 * The largest file of several notes the renderer makes in time (#746,
 * RN-PRT-103). Laying the pages is most of the wait and grows faster than the
 * notes do, so what is larger is refused before it is drawn.
 */
export const LARGEST_PRINT = { notes: 100, bytes: 200 * 1024 } as const;

/**
 * Whether what was drawn is more than the renderer lays in time. A note
 * draws more than it says when it shows other notes or tables inside it.
 */
export function drawnTooLarge(source: HTMLElement): boolean {
  const bytesOf = (text: string | null) => new TextEncoder().encode(text ?? '').length;
  let bytes = bytesOf(source.textContent);
  // A diagram carries its stylesheet, and mathematics its source, neither of them read.
  for (const unread of source.querySelectorAll('style, annotation')) {
    bytes -= bytesOf(unread.textContent);
  }
  return bytes > 2 * LARGEST_PRINT.bytes;
}

/** How many notes are asked for at a time. */
const AT_ONCE = 8;

/** The notes of a file, in its order, or `null` when they are more than it takes. */
export async function notesToPrint(
  ids: readonly string[],
  read: (id: string) => Promise<NoteDetail>,
): Promise<NoteDetail[] | null> {
  if (ids.length > LARGEST_PRINT.notes) return null;
  const notes: NoteDetail[] = [];
  const encoder = new TextEncoder();
  let bytes = 0;
  let next = 0;
  const reader = async () => {
    while (next < ids.length && bytes <= LARGEST_PRINT.bytes) {
      const at = next++;
      const note = await read(ids[at] as string);
      notes[at] = note;
      bytes += encoder.encode(note.raw).length;
    }
  };
  await Promise.all(Array.from({ length: AT_ONCE }, reader));
  return bytes > LARGEST_PRINT.bytes ? null : notes;
}
