import { describe, expect, it } from 'vitest';
import { FolderId, NotebookId } from '@memorysmithapp/kernel';
import { NotePlacement } from '../src/domain/services/NotePlacement.js';
import {
  authorship,
  contentRef,
  expectErr,
  newNote,
  newNotebook,
  noteBody,
  unwrap,
} from './fixtures.js';

const folderId = FolderId.generate();

describe('Note: creation', () => {
  it('records NoteCreated carrying the complete ContentRef', () => {
    const notebook = newNotebook();
    const note = newNote(notebook, folderId, 'Lei 14.133, art. 75');

    // The name is what the content says, and nothing was passed in.
    expect(note.name).toBe('Lei 14.133, art. 75');
    const [event] = note.pullEvents();
    expect(event?.type).toBe('NoteCreated');
    expect(event?.subject).toBe('NOTE');
    expect(event?.subjectId).toBe(note.id.value);
    expect(event?.contentRef?.sha256).toBe(note.bodyRef.sha256);
  });

  it('exposes the revision a caller must echo back on update', () => {
    const notebook = newNotebook();
    const note = newNote(notebook, folderId);
    expect(note.revision).toBe(note.bodyRef.versionId);
  });
});

describe('Note: editing', () => {
  it('replaces the body and records NoteUpdated with the new ref', () => {
    const notebook = newNotebook();
    const note = newNote(notebook, folderId);
    note.pullEvents();

    const next = contentRef('d'.repeat(64), 900);
    expect(unwrap(note.replaceBody(next, noteBody('Lei 14.133'), authorship()))).toBe(true);
    expect(note.bodyRef.equals(next)).toBe(true);
    const [event] = note.pullEvents();
    expect(event?.type).toBe('NoteUpdated');
    expect(event?.contentRef?.bytes).toBe(900);
  });

  it('is a no-op when the content is byte-for-byte identical', () => {
    // RN-KNW-028: no new revision, no event, no re-indexing.
    const notebook = newNotebook();
    const note = newNote(notebook, folderId);
    note.pullEvents();

    const sameBytes = contentRef(note.bodyRef.sha256, note.bodyRef.bytes);
    expect(unwrap(note.replaceBody(sameBytes, noteBody('Lei 14.133'), authorship()))).toBe(false);
    expect(note.pullEvents()).toHaveLength(0);
  });

  it('renames a note by editing the content that states the name', () => {
    // RN-KNW-038: there is no operation that renames a note apart from its
    // content, and this is what one looks like.
    const notebook = newNotebook();
    const note = newNote(notebook, folderId);
    note.pullEvents();

    const rewritten = contentRef('f'.repeat(64), 1500);
    unwrap(note.replaceBody(rewritten, noteBody('Lei 14.133, art. 76'), authorship()));

    expect(note.name).toBe('Lei 14.133, art. 76');
    const [event] = note.pullEvents();
    expect(event?.type).toBe('NoteUpdated');
    // The event is the whole truth: the name the content states AND the live ref.
    expect(event?.payload['name']).toBe('Lei 14.133, art. 76');
    expect(event?.contentRef?.equals(rewritten)).toBe(true);
  });

  it('leaves a note with no addressable name, and writes it anyway', () => {
    // RN-KNW-036: the content states nothing a link could name. The note is
    // written, and what is reported is the absence, not an error.
    const notebook = newNotebook();
    const note = newNote(notebook, folderId);
    note.pullEvents();

    unwrap(note.replaceBody(contentRef('b'.repeat(64), 40), 'Just prose.\n', authorship()));

    expect(note.name).toBeNull();
    expect(note.pullEvents()[0]?.payload['name']).toBeNull();
  });

  it('carries the edit session of the interface in its event, and none without one', () => {
    // RN-AUD-013: every save of a session is a revision of its own; the
    // session is what lets the history show them as one entry.
    const notebook = newNotebook();
    const note = newNote(notebook, folderId);
    note.pullEvents();

    const session = '01JBQ2X00000000000000000S1';
    unwrap(
      note.replaceBody(contentRef('e'.repeat(64), 50), noteBody('Um'), authorship(), null, session),
    );
    expect(note.pullEvents()[0]?.payload['session']).toBe(session);

    unwrap(note.replaceBody(contentRef('c'.repeat(64), 60), noteBody('Dois'), authorship()));
    expect(note.pullEvents()[0]?.payload).not.toHaveProperty('session');
  });

  it('keeps the two events of a move and a reorder apart', () => {
    // Only NoteUpdated is a snapshot. A transition is a fact of its own, and
    // collapsing two of those would lose one.
    const notebook = newNotebook();
    const note = newNote(notebook, folderId);
    note.pullEvents();

    unwrap(
      note.moveTo(
        { notebookId: notebook.id, folderId: FolderId.generate(), position: note.position },
        authorship(),
      ),
    );
    unwrap(note.reorder(note.position, authorship()));

    expect(note.pullEvents().map((event) => event.type)).toEqual(['NoteMoved', 'NoteReordered']);
  });
});

describe('Note: ordering', () => {
  it('reorders with a single write, zero bytes in S3', () => {
    const notebook = newNotebook();
    const first = newNote(notebook, folderId, 'Lei 14.133');
    const second = newNote(notebook, folderId, 'Lei 8.666', [
      { noteId: first.id, position: first.position },
    ]);
    const before = second.position;
    second.pullEvents();

    const siblings = [
      { noteId: first.id, position: first.position },
      { noteId: second.id, position: second.position },
    ];
    // Move the second note to the front of the folder.
    const position = unwrap(NotePlacement.place(siblings, null, second.id));
    unwrap(second.reorder(position, authorship()));

    const note = second;
    expect(note.position.value < first.position.value).toBe(true);
    expect(note.position.equals(before)).toBe(false);
    const [event] = note.pullEvents();
    expect(event?.type).toBe('NoteReordered');
    // Nothing about the content moved: no ref travels with a reorder.
    expect(event?.contentRef).toBeNull();
  });

  it('refuses to place a note after itself', () => {
    const notebook = newNotebook();
    const note = newNote(notebook, folderId);
    const placement = NotePlacement.place(
      [{ noteId: note.id, position: note.position }],
      note.id,
      note.id,
    );
    expect(expectErr(placement).code).toBe('VALIDATION');
  });
});

describe('Note: moving', () => {
  it('carries the content and the version on the move, so a projector can reproject it', () => {
    // #141: a move without its ContentRef was projected as an empty note.
    const notebook = newNotebook();
    const note = newNote(notebook, folderId, 'Lei 14.133');
    note.pullEvents();
    note.markPersisted();

    unwrap(
      note.moveTo(
        { notebookId: notebook.id, folderId: FolderId.generate(), position: note.position },
        authorship(),
      ),
    );

    const [moved] = note.pullEvents();
    expect(moved?.type).toBe('NoteMoved');
    expect(moved?.contentRef?.versionId).toBe(note.bodyRef.versionId);
    // The version the write produces, which only grows.
    expect(moved?.payload['version']).toBe(note.version + 1);
  });

  it('preserves the NoteId and reports both sides of the move', () => {
    // RN-KNW-057: the identifier survives, and with it the whole timeline.
    const notebook = newNotebook();
    const note = newNote(notebook, folderId);
    const originalId = note.id.value;
    note.pullEvents();

    const toNotebook = NotebookId.generate();
    const toFolder = FolderId.generate();
    unwrap(
      note.moveTo(
        { notebookId: toNotebook, folderId: toFolder, position: NotePlacement.append([]) },
        authorship(),
      ),
    );

    expect(note.id.value).toBe(originalId);
    const [event] = note.pullEvents();
    expect(event?.type).toBe('NoteMoved');
    expect(event?.payload).toMatchObject({
      fromNotebookId: notebook.id.value,
      toNotebookId: toNotebook.value,
      toFolderId: toFolder.value,
    });
  });

  it('refuses a move that changes nothing', () => {
    const notebook = newNotebook();
    const note = newNote(notebook, folderId);
    const move = note.moveTo(
      { notebookId: note.notebookId, folderId: note.folderId, position: note.position },
      authorship(),
    );
    expect(expectErr(move).code).toBe('VALIDATION');
  });
});

describe('Note: deleting is not destroying', () => {
  it('marks the note, keeps the bodyRef and records NoteDeleted', () => {
    const notebook = newNotebook();
    const note = newNote(notebook, folderId);
    const bodyBefore = note.bodyRef;
    note.pullEvents();

    unwrap(note.delete(authorship()));

    expect(note.isDeleted).toBe(true);
    // The content pointer is untouched: read_note(asOf) keeps answering.
    expect(note.bodyRef.equals(bodyBefore)).toBe(true);
    expect(note.pullEvents()[0]?.type).toBe('NoteDeleted');
  });

  it('refuses every write on a deleted note', () => {
    const notebook = newNotebook();
    const note = newNote(notebook, folderId);
    unwrap(note.delete(authorship()));
    note.pullEvents();

    expect(
      expectErr(note.replaceBody(contentRef('e'.repeat(64)), noteBody('Other'), authorship())).code,
    ).toBe('NOT_FOUND');
    expect(expectErr(note.reorder(NotePlacement.append([]), authorship())).code).toBe('NOT_FOUND');
    expect(expectErr(note.delete(authorship())).code).toBe('NOT_FOUND');
  });

  it('has no way back once it is deleted', () => {
    // Deleting is definitive (RN-KNW-029): the mark is the state between the
    // write and the purge, and nothing in the aggregate clears it.
    const notebook = newNotebook();
    const note = newNote(notebook, folderId);
    unwrap(note.delete(authorship()));

    expect(note.isDeleted).toBe(true);
    expect('restore' in note).toBe(false);
  });
});

describe('Note: archiving (#740)', () => {
  it('is a state with its authorship: no new revision, and one event each way', () => {
    // RN-KNW-120.
    const note = newNote(newNotebook(), folderId);
    note.pullEvents();
    const live = note.bodyRef;

    expect(unwrap(note.archive(authorship()))).toBe(true);
    expect(note.isArchived).toBe(true);
    expect(note.archivedBy?.user.value).toBe(authorship().user.value);
    expect(note.bodyRef.equals(live)).toBe(true);
    expect(note.pullEvents().map((event) => event.type)).toEqual(['NoteArchived']);

    expect(unwrap(note.unarchive(authorship()))).toBe(true);
    expect(note.isArchived).toBe(false);
    expect(note.archivedBy).toBeNull();
    expect(note.bodyRef.equals(live)).toBe(true);
    expect(note.pullEvents().map((event) => event.type)).toEqual(['NoteUnarchived']);
  });

  it('records nothing when the note is already as asked', () => {
    const note = newNote(newNotebook(), folderId);
    note.pullEvents();
    expect(unwrap(note.unarchive(authorship()))).toBe(false);
    unwrap(note.archive(authorship()));
    note.pullEvents();
    expect(unwrap(note.archive(authorship()))).toBe(false);
    expect(note.pullEvents()).toHaveLength(0);
  });

  it('stays archived when its content is written, and the event says it is', () => {
    const note = newNote(newNotebook(), folderId);
    unwrap(note.archive(authorship()));
    note.pullEvents();
    unwrap(note.replaceBody(contentRef('e'.repeat(64), 70), noteBody('Outra'), authorship()));
    expect(note.isArchived).toBe(true);
    expect(note.pullEvents()[0]?.payload['archived']).toBe(true);
  });
});
