/**
 * Note: an Aggregate Root of its own, deliberately NOT part of Notebook.
 *
 * If it were inside, creating a note would have to load and lock the whole
 * tree, and the structural invariants do not depend on note content. "A folder
 * with notes cannot be removed without a policy" is eventual consistency (via
 * event), not a transactional invariant. It is the most important modelling
 * decision in the system, because it is what keeps note writing cheap and
 * concurrent (ADR-003).
 *
 * Two details follow from it:
 *  - notebookId is NOT readonly: the use case accepts a move between notebooks,
 *    which no client offers, and a move preserves the NoteId (RN-KNW-057), which
 *    keeps the audit timeline intact, since its key is by subject and not by notebook.
 *  - replaceBody takes an ALREADY written ContentRef: whoever talks to S3 is
 *    the use case, never the aggregate.
 *
 * The name is NOT a field a caller sets. It is the `name:` of the frontmatter
 * of the body, read here on every write, so a note cannot exist whose name
 * disagrees with its content (RN-KNW-035). It is `null` when the content
 * states none a link could use (RN-KNW-036), and there is no slug:
 * a name is a key only inside one folder, which the repository guards
 * (RN-KNW-037).
 */

import {
  type Authorship,
  type ContentRef,
  createEvent,
  DomainError,
  err,
  type FolderId,
  type Instant,
  type NoteId,
  ok,
  noteName,
  type Position,
  type SubscriptionId,
  type NotebookId,
  type DomainEvent,
  type Result,
} from '@memorysmithapp/kernel';
import {
  NoteContexts,
  type ContextNotice,
  type ContextPart,
  type NoteContext,
  type NoteContextRecord,
} from './NoteContext.js';

export class Note {
  private readonly events: DomainEvent[] = [];
  /** What the write in hand answers about its context, never stored. */
  private _contextNotice: ContextNotice | null = null;

  private constructor(
    readonly id: NoteId,
    readonly subscriptionId: SubscriptionId,
    private _notebookId: NotebookId,
    private _folderId: FolderId,
    private _name: string | null,
    private _position: Position,
    private _bodyRef: ContentRef,
    readonly createdBy: Authorship,
    private _updatedBy: Authorship,
    private _deletedAt: Instant | null,
    private _version: number,
    /** The context the live revision was written against, as declared (#348). */
    private _context: NoteContextRecord | null = null,
    /** Who archived it and when, or null when it is not archived (#740). */
    private _archivedBy: Authorship | null = null,
  ) {}

  /**
   * The body arrives alongside the reference to it, because the name is read
   * from the bytes and this is where that reading belongs: a use case that
   * passed a name in could pass one the content does not say.
   */
  static create(input: {
    id: NoteId;
    subscriptionId: SubscriptionId;
    notebookId: NotebookId;
    folderId: FolderId;
    body: string;
    position: Position;
    bodyRef: ContentRef;
    by: Authorship;
  }): Result<Note, DomainError> {
    const name = noteName(input.body);
    const note = new Note(
      input.id,
      input.subscriptionId,
      input.notebookId,
      input.folderId,
      name,
      input.position,
      input.bodyRef,
      input.by,
      input.by,
      null,
      0,
    );
    note.record(
      'NoteCreated',
      input.by,
      {
        notebookId: input.notebookId.value,
        noteId: input.id.value,
        folderId: input.folderId.value,
        name,
        position: input.position.value,
      },
      input.bodyRef,
      input.bodyRef.bytes,
    );
    return ok(note);
  }

  static rehydrate(input: {
    id: NoteId;
    subscriptionId: SubscriptionId;
    notebookId: NotebookId;
    folderId: FolderId;
    name: string | null;
    position: Position;
    bodyRef: ContentRef;
    createdBy: Authorship;
    updatedBy: Authorship;
    deletedAt: Instant | null;
    version: number;
    context?: NoteContextRecord | null;
    archivedBy?: Authorship | null;
  }): Note {
    return new Note(
      input.id,
      input.subscriptionId,
      input.notebookId,
      input.folderId,
      input.name,
      input.position,
      input.bodyRef,
      input.createdBy,
      input.updatedBy,
      input.deletedAt,
      input.version,
      input.context ?? null,
      input.archivedBy ?? null,
    );
  }

  /** The version currently stored, which is what the optimistic lock expects. */
  get version(): number {
    return this._version;
  }

  /** Called by the repository after a successful write. */
  markPersisted(): void {
    this._version += 1;
  }

  get notebookId(): NotebookId {
    return this._notebookId;
  }
  get folderId(): FolderId {
    return this._folderId;
  }
  /** The `name:` the content states, or `null` when no link can name this note. */
  get name(): string | null {
    return this._name;
  }
  get position(): Position {
    return this._position;
  }
  get bodyRef(): ContentRef {
    return this._bodyRef;
  }
  get updatedBy(): Authorship {
    return this._updatedBy;
  }
  get deletedAt(): Instant | null {
    return this._deletedAt;
  }
  get isDeleted(): boolean {
    return this._deletedAt !== null;
  }
  /** Who archived the note, and when; null when it is not archived (RN-KNW-120). */
  get archivedBy(): Authorship | null {
    return this._archivedBy;
  }
  get isArchived(): boolean {
    return this._archivedBy !== null;
  }
  /** What the live revision recorded of the context it was written against (#348). */
  get context(): NoteContextRecord | null {
    return this._context;
  }

  /**
   * The parts of the context that had changed when the live revision was
   * written, or nothing when it declared none or none had changed.
   */
  get staleContext(): readonly ContextPart[] {
    return this._context?.stale ?? [];
  }

  /** What this write answers about its context: what changed, and the current revisions. */
  get contextNotice(): ContextNotice | null {
    return this._contextNotice;
  }

  /**
   * Records, on the revision this write produces, the context the caller
   * declared it read, compared with the one current now (#348). A write that
   * declares nothing records nothing, and the mark of an earlier revision goes
   * with it: what is listed as stale is always the live revision.
   */
  recordContext(observed: { read: NoteContext; current: NoteContext } | null): void {
    if (!observed) {
      this._context = null;
      this._contextNotice = null;
      return;
    }
    const stale = NoteContexts.staleParts(observed.read, observed.current);
    this._context = { read: observed.read, stale };
    this._contextNotice = stale.length > 0 ? { changed: stale, current: observed.current } : null;
  }

  /** The revision a caller must echo back as baseRevision (RN-AGT-005). */
  get revision(): string {
    return this._bodyRef.versionId;
  }

  /**
   * If the content is byte-for-byte identical to the current one there is no
   * new revision, no event and no re-indexing (RN-KNW-028). The caller can
   * tell it was a no-op because no event was recorded.
   *
   * This is also how a note is renamed: there is no operation that renames
   * one apart from its content (RN-KNW-038). Identical bytes cannot state a
   * different name, so the early return costs nothing.
   */
  replaceBody(
    ref: ContentRef,
    body: string,
    by: Authorship,
    /**
     * What the author said about this change (RN-AUD-012). It travels in the
     * payload of the event and reaches the trail with it, and it is the one
     * thing on a revision that nobody but the author can supply. An empty one
     * is no line at all: the entry is written without it.
     */
    message: string | null = null,
    /**
     * The edit session of the interface this write belongs to (RN-AUD-013),
     * carried in the payload beside the message so the history can show every
     * save of one session as one entry. Each save is still a revision.
     */
    session: string | null = null,
  ): Result<boolean, DomainError> {
    if (this.isDeleted) return err(DomainError.notFound('This note is deleted'));
    if (this._bodyRef.hasSameContentAs(ref)) return ok(false);

    // What the subscription is storing changed by the difference between the
    // revision that was live and the one that now is. The superseded revision
    // stays in the store and stops being counted (RN-SUB-021).
    const delta = ref.bytes - this._bodyRef.bytes;
    this._bodyRef = ref;
    this._name = noteName(body);
    this._updatedBy = by;
    this.record(
      'NoteUpdated',
      by,
      {
        notebookId: this._notebookId.value,
        noteId: this.id.value,
        folderId: this._folderId.value,
        name: this._name,
        ...(message && message.trim().length > 0 ? { message: message.trim() } : {}),
        ...(session ? { session } : {}),
        ...this.archivedMark(),
      },
      ref,
      delta,
    );
    return ok(true);
  }

  /**
   * A single write on this item: zero bytes in S3, and the notebook META item is
   * not touched (PE8). The Position itself is computed by the use case, which
   * is the only layer that can see the siblings.
   */
  reorder(position: Position, by: Authorship): Result<void, DomainError> {
    if (this.isDeleted) return err(DomainError.notFound('This note is deleted'));
    this._position = position;
    this._updatedBy = by;
    this.record('NoteReordered', by, {
      notebookId: this._notebookId.value,
      noteId: this.id.value,
      folderId: this._folderId.value,
      position: position.value,
    });
    return ok();
  }

  /**
   * Moving preserves the NoteId, and with it the whole timeline of the note
   * (RN-KNW-057). Implementing it as delete plus create would lose the history
   * exactly where it matters.
   *
   * A destination folder that already holds the name refuses the move
   * (RN-KNW-042), and that refusal belongs to the use case, which can see the
   * folder: there is no conflict policy to apply here (RN-KNW-022, removed).
   */
  moveTo(
    destination: { notebookId: NotebookId; folderId: FolderId; position: Position },
    by: Authorship,
  ): Result<void, DomainError> {
    if (this.isDeleted) return err(DomainError.notFound('This note is deleted'));

    const fromNotebookId = this._notebookId;
    const fromFolderId = this._folderId;
    if (
      fromNotebookId.equals(destination.notebookId) &&
      fromFolderId.equals(destination.folderId)
    ) {
      return err(DomainError.validation('The note is already in that folder'));
    }

    this._notebookId = destination.notebookId;
    this._folderId = destination.folderId;
    this._position = destination.position;
    this._updatedBy = by;
    // The content travels with the move: a projector that reprojects a moved
    // note reads it from here, and a move without it was projected as an empty
    // note, out of the search and out of the graph (#141).
    this.record(
      'NoteMoved',
      by,
      {
        noteId: this.id.value,
        fromNotebookId: fromNotebookId.value,
        fromFolderId: fromFolderId.value,
        toNotebookId: destination.notebookId.value,
        toFolderId: destination.folderId.value,
        position: destination.position.value,
        ...this.archivedMark(),
      },
      this._bodyRef,
    );
    return ok();
  }

  /**
   * Sets the note aside (RN-KNW-120). It is a state of the note, as its
   * position is, and not of its content: no revision is written, and the note
   * keeps its name, its place and its links. False when it already was.
   */
  archive(by: Authorship): Result<boolean, DomainError> {
    if (this.isDeleted) return err(DomainError.notFound('This note is deleted'));
    if (this.isArchived) return ok(false);
    this._archivedBy = by;
    this.recordArchiving('NoteArchived', by);
    return ok(true);
  }

  /** Brings an archived note back as it was. False when it was not archived. */
  unarchive(by: Authorship): Result<boolean, DomainError> {
    if (this.isDeleted) return err(DomainError.notFound('This note is deleted'));
    if (!this.isArchived) return ok(false);
    this._archivedBy = null;
    this.recordArchiving('NoteUnarchived', by);
    return ok(true);
  }

  /** The content reference travels with it, as it does with a move (#141). */
  private recordArchiving(type: 'NoteArchived' | 'NoteUnarchived', by: Authorship): void {
    this._updatedBy = by;
    this.record(
      type,
      by,
      {
        notebookId: this._notebookId.value,
        noteId: this.id.value,
        folderId: this._folderId.value,
      },
      this._bodyRef,
    );
  }

  /** What every other event of an archived note says of its state (#740). */
  private archivedMark(): { archived?: true } {
    return this.isArchived ? { archived: true } : {};
  }

  /**
   * Deleting is DEFINITIVE (RN-KNW-029). This write is the only one it makes:
   * the note leaves every listing and the search at once, and what it leaves
   * behind — its item and every revision of its content — is purged in the
   * background (RN-KNW-047). Nothing brings it back.
   *
   * The mark is the transitory state between the two, and it is why the item
   * is still here to be read: a purge that has not run yet must not make a
   * deleted note readable again.
   */
  delete(by: Authorship): Result<void, DomainError> {
    if (this.isDeleted) return err(DomainError.notFound('This note is already deleted'));
    this._deletedAt = by.at;
    this._updatedBy = by;
    // A deleted note is no longer live content, so its bytes leave the count
    // here, once. The purge that destroys them declares nothing more
    // (RN-SUB-021).
    this.record(
      'NoteDeleted',
      by,
      {
        notebookId: this._notebookId.value,
        noteId: this.id.value,
        folderId: this._folderId.value,
        ...this.archivedMark(),
      },
      null,
      -this._bodyRef.bytes,
    );
    return ok();
  }

  get hasChanges(): boolean {
    return this.events.length > 0;
  }

  pullEvents(): DomainEvent[] {
    return this.events.splice(0, this.events.length);
  }

  /**
   * One unit of work publishes at most one `NoteUpdated`.
   *
   * That event is a snapshot and not a diff: every recorder of it writes the
   * whole of what the note now is, name, folder and the ContentRef that is
   * live at that instant. So a second one within the same save supersedes
   * the first entirely, and keeping both would publish two events for one
   * operation, the earlier of which cites a revision that is already
   * superseded. Retitling and rewriting a note in a single call did exactly
   * that. The bus promises delivery, not order, so a projector that received
   * the pair the other way round would reindex from the old content and stay
   * there until the note was written again.
   *
   * Only the bytes accumulate, because each event declares its own share of
   * the storage counter (RN-SUB-021) and the two shares are of one change.
   *
   * The collapse is deliberately limited to this one type. `NoteMoved` and
   * `NoteReordered` describe a transition rather than a state, and two of
   * those in one save are two facts.
   */
  private record(
    type: Parameters<typeof createEvent>[0]['type'],
    by: Authorship,
    payload: Record<string, unknown>,
    contentRef: ContentRef | null = null,
    storageDelta = 0,
  ): void {
    const event = createEvent({
      type,
      subscriptionId: this.subscriptionId,
      subject: 'NOTE',
      subjectId: this.id.value,
      authorship: by,
      // The version this write produces, a number that only grows. The bus
      // promises delivery and not order, and this is what lets a projection
      // tell the newer state of a note from an older one delivered late (#141).
      payload: { ...payload, version: this._version + 1 },
      contentRef,
      storageDelta,
    });

    const at = type === 'NoteUpdated' ? this.events.findIndex((each) => each.type === type) : -1;
    const superseded = at === -1 ? undefined : this.events[at];
    if (superseded) {
      this.events[at] = { ...event, storageDelta: superseded.storageDelta + storageDelta };
      return;
    }
    this.events.push(event);
  }
}
