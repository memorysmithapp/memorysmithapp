import type { FolderNode, NoteSummary } from '../../shared/types/api';

export type ReadingEntry =
  | { readonly kind: 'folder'; readonly folder: FolderNode; readonly depth: number }
  | { readonly kind: 'note'; readonly note: NoteSummary; readonly depth: number };

/**
 * The sequence reading mode draws (#745): each folder, then its subfolders,
 * then its notes, which is the order the side menu shows them in
 * (`FolderTree`). Archived notes are left out, and so is a folder with nothing
 * left to read, whose name would head an empty passage.
 */
export function readingOrder(folders: readonly FolderNode[], depth = 0): ReadingEntry[] {
  return folders.flatMap((folder) => {
    const inside: ReadingEntry[] = [
      ...readingOrder(folder.children, depth + 1),
      ...folder.notes
        .filter((note) => !note.archivedAt)
        .map((note) => ({ kind: 'note' as const, note, depth: depth + 1 })),
    ];
    return inside.length === 0 ? [] : [{ kind: 'folder', folder, depth }, ...inside];
  });
}
