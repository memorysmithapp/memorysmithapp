/**
 * Aggregate to DTO. The wire shape is the contract package, so the frontend
 * and the backend cannot drift: both import the same schemas.
 */

import type { ContentRef, Role } from '@memorysmithapp/kernel';
import type {
  ContentDto,
  FolderDto,
  NoteDto,
  NoteSummaryDto,
  NotebookFileDto,
  NotebookDetailDto,
  NotebookSummaryDto,
} from '@memorysmithapp/contracts';
import type { Note } from '../../../domain/note/Note.js';
import type { NotebookFile } from '../../../domain/file/NotebookFile.js';
import type { Notebook } from '../../../domain/notebook/Notebook.js';
import type { Folder } from '../../../domain/notebook/Folder.js';
import type { NoteListing } from '../../../application/notes.js';
import { compareByName, notebookStyleOf } from '@memorysmithapp/contracts';

export function folderToDto(folder: Folder, notebook: Notebook): FolderDto {
  return {
    folderId: folder.id.value,
    parentFolderId: folder.parentFolderId?.value ?? null,
    name: folder.name.value,
    slug: folder.slug.value,
    description: folder.description.value,
    position: folder.position.value,
    noteOrder: folder.noteOrder,
    hasTemplate: notebook.hasTemplate(folder.id),
    noteCount: notebook.noteCountOf(folder.id),
  };
}

export function notebookToSummary(notebook: Notebook, role: Role): NotebookSummaryDto {
  return {
    notebookId: notebook.id.value,
    name: notebook.name.value,
    slug: notebook.slug.value,
    description: notebook.description.value,
    noteCount: notebook.noteCount,
    hasGuidance: notebook.hasGuidance,
    // A note write never touches the notebook (INV-10): what a person reads as
    // "updated" includes the notes the relay saw change (#546).
    updatedAt: notebook.lastChangedAt.toISOString(),
    effectiveRole: role.name,
    tags: [...notebook.tags],
  };
}

export function notebookToDetail(
  notebook: Notebook,
  role: Role,
  /** The Guidance as its own aggregate answered it, content and revision. */
  guidance: { content: string; ref: ContentRef } | null,
  permissions: NotebookDetailDto['permissions'],
): NotebookDetailDto {
  return {
    ...notebookToSummary(notebook, role),
    // The tree in the DEFINED order, which is signal and not decoration (PP9).
    folders: notebook.folders.inOrder().map((folder) => folderToDto(folder, notebook)),
    guidance: guidance ? { content: guidance.content, revision: guidance.ref.toJSON() } : null,
    structureRevision: String(notebook.version),
    permissions: { ...permissions },
    // Read through the published schema, as every reader of the style does (#530).
    style: notebookStyleOf(notebook.style),
  };
}

export function noteToSummary(note: Note): NoteSummaryDto {
  return {
    noteId: note.id.value,
    notebookId: note.notebookId.value,
    folderId: note.folderId.value,
    name: note.name,
    position: note.position.value,
    bytes: note.bodyRef.bytes,
    updatedAt: note.updatedBy.at.toISOString(),
    updatedBy: note.updatedBy.toJSON(),
    ...(note.archivedBy
      ? { archived: { at: note.archivedBy.at.toISOString(), by: note.archivedBy.toJSON() } }
      : {}),
    ...(note.staleContext.length > 0 ? { staleContext: [...note.staleContext] } : {}),
    ...(note.contextNotice
      ? {
          contextChanged: {
            changed: [...note.contextNotice.changed],
            current: { ...note.contextNotice.current },
          },
        }
      : {}),
  };
}

export function noteToDto(note: Note, content: string): NoteDto {
  return {
    ...noteToSummary(note),
    content,
    // The revision the caller must echo back as baseRevision (RN-AGT-005).
    revision: note.bodyRef.toJSON(),
    createdBy: note.createdBy.toJSON(),
    deletedAt: note.deletedAt?.toISOString() ?? null,
  };
}

export function contentToDto(content: string, revision: NoteDto['revision']): ContentDto {
  return { content, revision };
}

/**
 * A file of a notebook as the API answers it (#166). No URL here: a link is
 * minted when it is asked for, because it expires and a listing that carried
 * one would age in the hands of whoever read it.
 */
export function fileToDto(file: NotebookFile): NotebookFileDto {
  return {
    fileId: file.id.value,
    name: file.name,
    description: file.description,
    mimeType: file.mimeType,
    tags: [...file.tags],
    path: file.path,
    bytes: file.contentRef.bytes,
    sha256: file.contentRef.sha256,
    updatedAt: file.updatedBy.at.toISOString(),
    authorship: file.updatedBy.toJSON(),
  };
}

/**
 * The notes of a listing in the order each folder declares (RN-KNW-056): a
 * folder ordered by hand keeps the order the service answered, and one ordered
 * by name is sorted with the comparison of the published language, the same
 * the connector and the screen sort with. The notes of a folder stay together,
 * in the order their folders first appear.
 */
export function inFolderOrder(listing: NoteListing): Note[] {
  const byFolder = new Map<string, Note[]>();
  for (const note of listing.notes) {
    const group = byFolder.get(note.folderId.value);
    if (group) group.push(note);
    else byFolder.set(note.folderId.value, [note]);
  }
  return [...byFolder.values()].flatMap((notes) => {
    const folderId = notes[0]?.folderId;
    if (!folderId || listing.noteOrderOf(folderId) !== 'alphabetical') return notes;
    return [...notes].sort((left, right) =>
      compareByName(
        { name: left.name, noteId: left.id.value },
        { name: right.name, noteId: right.id.value },
      ),
    );
  });
}
