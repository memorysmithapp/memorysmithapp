/**
 * Whether the content of a note may be given to an agent (#740, RN-KNW-121).
 *
 * Knowledge refuses an archived note to an agent on its own read. The past
 * revisions of a note are read out of Audit and its image is drawn by
 * Portability, and neither holds a note: both ask here, and answer the same
 * refusal, so no door gives what another one closed.
 */

import { type DomainError, NotebookId, NoteId } from '@memorysmithapp/kernel';
import {
  archivedRefusal,
  type NoteDependencies,
} from '@memorysmithapp/svc-knowledge/application/notes';

export async function archivedContentRefusal(
  knowledge: Pick<NoteDependencies, 'notes'>,
  notebookId: string,
  noteId: string,
): Promise<DomainError | null> {
  const notebook = NotebookId.create(notebookId);
  const id = NoteId.create(noteId);
  if (!notebook.ok || !id.ok) return null;
  const note = await knowledge.notes.findById(notebook.value, id.value);
  return note && !note.isDeleted && note.isArchived ? archivedRefusal(note) : null;
}
