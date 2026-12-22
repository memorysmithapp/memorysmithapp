/**
 * In-memory adapters. They exist so that
 * use cases can be tested without DynamoDB Local or MinIO, and they honour the
 * same two properties the production ones do:
 *
 *  - the subscription comes from the SubscriptionContext held by the
 *    repository, never from a method argument (PE2);
 *  - saving state and recording the events is one atomic step, which is what
 *    the outbox buys in production (ADR-006).
 */

import {
  ConcurrencyError,
  ContentId,
  ContentRef,
  DomainError,
  err,
  Instant,
  ok,
  type DomainEvent,
  type EventPublisher,
  type FileId,
  type FolderId,
  type NoteId,
  type Result,
  type Slug,
  type SubscriptionContext,
  type NotebookId,
  type TableId,
  type DashboardId,
} from '@memorysmithapp/kernel';
import { Table } from '../../../domain/table/Table.js';
import { Dashboard } from '../../../domain/dashboard/Dashboard.js';
import { rowBytes, type Row } from '../../../domain/table/Row.js';
import { createHash } from 'node:crypto';
import type { Note } from '../../../domain/note/Note.js';
import type { NotebookFile } from '../../../domain/file/NotebookFile.js';
import { AgentProfile } from '../../../domain/content-slot/AgentProfile.js';
import type { ContentSlot } from '../../../domain/content-slot/ContentSlot.js';
import type { Guidance } from '../../../domain/content-slot/Guidance.js';
import type { Template } from '../../../domain/content-slot/Template.js';
import type { NoteOrder } from '../../../domain/services/NotePlacement.js';
import type {
  RowWrite,
  DashboardRepository,
  TableRepository,
  TableUsage,
  FileDisposition,
  FileRepository,
  FileStore,
  SignedFile,
  FolderNumbers,
  ContentSlotRepository,
  ContentStore,
  NoteRepository,
  NotebookRepository,
  WorkSessionRepository,
  PersonalTagStore,
} from '../../../domain/ports/index.js';
import type { StorageBudget, StorageState } from '../../../domain/services/StorageQuota.js';
import {
  EMPTY_NOTEBOOK_USAGE,
  EMPTY_SUBSCRIPTION_USAGE,
  usageChangeOf,
  type NotebookUsageCounters,
  type StorageUsageReader,
  type StorageUsageSnapshot,
  type SubscriptionUsageCounters,
} from '../../../domain/services/StorageUsage.js';
import { Notebook } from '../../../domain/notebook/Notebook.js';
import { WorkSession, type WorkSessionSnapshot } from '../../../domain/work/WorkSession.js';
import { NotebookRoleLimit } from '@memorysmithapp/kernel';

/** Records what was published, so a test can assert on the event stream. */
export class RecordingEventPublisher implements EventPublisher {
  readonly published: DomainEvent[] = [];

  async publish(events: DomainEvent[]): Promise<void> {
    this.published.push(...events);
  }

  ofType(type: string): DomainEvent[] {
    return this.published.filter((event) => event.type === type);
  }

  clear(): void {
    this.published.length = 0;
  }
}

/**
 * The storage budget, in memory. Production keeps the used bytes in a counter
 * the outbox relay maintains; a test states them directly, and moves them with
 * `record()` to stand in for the relay having caught up.
 *
 * The default limit is generous on purpose: a test that is not about the quota
 * must never trip over it.
 */
export class InMemoryStorageBudget implements StorageBudget {
  constructor(
    public limitBytes = Number.MAX_SAFE_INTEGER,
    public usedBytes = 0,
  ) {}

  async current(): Promise<StorageState> {
    return { usedBytes: this.usedBytes, limitBytes: this.limitBytes };
  }

  /** What the relay would have applied for these events (RN-SUB-021). */
  record(events: readonly DomainEvent[]): void {
    for (const event of events) this.usedBytes += event.storageDelta;
    if (this.usedBytes < 0) this.usedBytes = 0;
  }
}

/**
 * The counters of what fills the space (RN-SUB-024), in memory. They are moved
 * by the same arithmetic the relay applies to the table, so a test that feeds
 * this the events a use case recorded reads what production would answer.
 */
export class InMemoryStorageUsage implements StorageUsageReader {
  subscription: SubscriptionUsageCounters = { ...EMPTY_SUBSCRIPTION_USAGE };
  readonly notebooks = new Map<string, NotebookUsageCounters>();

  async read(): Promise<StorageUsageSnapshot> {
    const floor = (value: number): number => (value > 0 ? value : 0);
    return {
      subscription: Object.fromEntries(
        Object.entries(this.subscription).map(([name, value]) => [name, floor(value)]),
      ) as unknown as SubscriptionUsageCounters,
      notebooks: new Map(
        [...this.notebooks].map(([id, line]) => [
          id,
          {
            bytes: floor(line.bytes),
            notes: floor(line.notes),
            folders: floor(line.folders),
            files: floor(line.files),
            tables: floor(line.tables ?? 0),
          },
        ]),
      ),
    };
  }

  /** What the relay would have applied for these events. */
  record(
    events: ReadonlyArray<Pick<DomainEvent, 'type' | 'storageDelta' | 'contentRef' | 'payload'>>,
  ): void {
    for (const event of events) {
      const change = usageChangeOf({
        type: event.type,
        storageDelta: event.storageDelta,
        contentRef: event.contentRef ? { bytes: event.contentRef.bytes } : null,
        payload: event.payload,
      });
      const totals = { ...this.subscription } as Record<string, number>;
      for (const [name, delta] of Object.entries(change.subscription)) {
        totals[name] = (totals[name] ?? 0) + (delta ?? 0);
      }
      this.subscription = totals as unknown as SubscriptionUsageCounters;
      for (const { notebookId, delta } of change.notebooks) {
        const line = { ...(this.notebooks.get(notebookId) ?? EMPTY_NOTEBOOK_USAGE) } as Record<
          string,
          number
        >;
        for (const [name, value] of Object.entries(delta)) {
          line[name] = (line[name] ?? 0) + (value ?? 0);
        }
        this.notebooks.set(notebookId, line as unknown as NotebookUsageCounters);
      }
      if (change.forget) this.notebooks.delete(change.forget);
    }
  }
}

/** The shared "database", so several repositories can see the same state. */
export class InMemoryDatabase {
  readonly notebooks = new Map<string, { notebook: Notebook; version: number }>();
  readonly notes = new Map<string, { note: Note; version: number }>();
  readonly slots = new Map<string, { slot: ContentSlot; version: number }>();
  readonly content = new Map<string, { revisions: Map<string, string>; latest: string }>();
  /** The last number each folder issued (RN-KNW-043). */
  readonly numbers = new Map<string, number>();

  clear(): void {
    this.notebooks.clear();
    this.notes.clear();
    this.slots.clear();
    this.content.clear();
    this.numbers.clear();
  }
}

/** The counter of a folder, in memory: one step per request, as the table does it. */
export class InMemoryFolderNumbers implements FolderNumbers {
  constructor(
    private readonly sub: SubscriptionContext,
    private readonly db: InMemoryDatabase,
  ) {}

  private prefix(notebook: NotebookId): string {
    return `${notebookKey(this.sub, notebook)}#SEQ#`;
  }

  async next(notebook: NotebookId, folder: FolderId): Promise<number> {
    const key = `${this.prefix(notebook)}${folder.value}`;
    const issued = (this.db.numbers.get(key) ?? 0) + 1;
    this.db.numbers.set(key, issued);
    return issued;
  }

  async lastIssued(notebook: NotebookId): Promise<Map<string, number>> {
    const prefix = this.prefix(notebook);
    return new Map(
      [...this.db.numbers]
        .filter(([key]) => key.startsWith(prefix))
        .map(([key, value]) => [key.slice(prefix.length), value]),
    );
  }

  async restore(notebook: NotebookId, folder: FolderId, lastNumber: number): Promise<void> {
    const key = `${this.prefix(notebook)}${folder.value}`;
    this.db.numbers.set(key, Math.max(this.db.numbers.get(key) ?? 0, lastNumber));
  }
}

function notebookKey(sub: SubscriptionContext, id: NotebookId): string {
  return `S#${sub.subscriptionId.value}#NOTEBOOK#${id.value}`;
}

function noteKey(sub: SubscriptionContext, notebook: NotebookId, note: NoteId): string {
  return `${notebookKey(sub, notebook)}#NOTE#${note.value}`;
}

function guidanceKey(sub: SubscriptionContext, notebook: NotebookId): string {
  return `${notebookKey(sub, notebook)}#GUIDANCE`;
}

function templateKey(sub: SubscriptionContext, notebook: NotebookId, folder: FolderId): string {
  return `${notebookKey(sub, notebook)}#TEMPLATE#${folder.value}`;
}

function agentProfileKey(sub: SubscriptionContext, notebook: NotebookId, name: string): string {
  return `${notebookKey(sub, notebook)}#PROFILE#${name.trim().toLowerCase()}`;
}

/**
 * Which folders carry a Template and whether the notebook has a Guidance, as
 * the one Query of production reads them from the same partition: the slots
 * are aggregates of their own, and this is the read model the tree reports
 * (RN-KNW-044). Loading a notebook rebuilds it, which is what the Query does.
 */
function withSlotReadModel(
  notebook: Notebook,
  sub: SubscriptionContext,
  db: InMemoryDatabase,
): Notebook {
  const prefix = `${notebookKey(sub, notebook.id)}#TEMPLATE#`;
  const templatedFolderIds = new Set(
    [...db.slots.keys()]
      .filter((key) => key.startsWith(prefix))
      .map((key) => key.slice(prefix.length)),
  );
  return Notebook.rehydrate({
    id: notebook.id,
    subscriptionId: notebook.subscriptionId,
    name: notebook.name,
    slug: notebook.slug,
    description: notebook.description,
    folders: notebook.folders.all(),
    limits: new Map(
      notebook.limitedUserIds.map((userId) => [userId, NotebookRoleLimit.VIEWER] as const),
    ),
    noteCounts: new Map(
      notebook.folders.all().map((folder) => [folder.id.value, notebook.noteCountOf(folder.id)]),
    ),
    archivedCounts: archivedCountsOf(db, sub, notebook.id),
    notebookNoteCount: notebook.noteCount,
    templatedFolderIds,
    hasGuidance: db.slots.has(guidanceKey(sub, notebook.id)),
    version: notebook.version,
    createdBy: notebook.createdBy,
    updatedAt: notebook.updatedAt,
    deletedAt: notebook.deletedAt,
    style: notebook.style,
    tags: notebook.tags,
  });
}

/** How many notes of each folder are archived, which the relay counts in DynamoDB. */
function archivedCountsOf(
  db: InMemoryDatabase,
  sub: SubscriptionContext,
  notebook: NotebookId,
): Map<string, number> {
  const counts = new Map<string, number>();
  for (const [key, { note }] of db.notes) {
    if (!key.startsWith(`${notebookKey(sub, notebook)}#NOTE#`)) continue;
    if (note.isDeleted || !note.isArchived) continue;
    counts.set(note.folderId.value, (counts.get(note.folderId.value) ?? 0) + 1);
  }
  return counts;
}

export class InMemoryNotebookRepository implements NotebookRepository {
  constructor(
    private readonly sub: SubscriptionContext,
    private readonly db: InMemoryDatabase,
    private readonly events: EventPublisher,
  ) {}

  async findById(id: NotebookId): Promise<Notebook | null> {
    const stored = this.db.notebooks.get(notebookKey(this.sub, id))?.notebook;
    return stored ? withSlotReadModel(stored, this.sub, this.db) : null;
  }

  /**
   * A deleted notebook is out, with no filter needed in the caller: in DynamoDB
   * that is GSI1 being sparse, and here it is this line.
   */
  async listAll(): Promise<Notebook[]> {
    const prefix = `S#${this.sub.subscriptionId.value}#NOTEBOOK#`;
    return [...this.db.notebooks.entries()]
      .filter(([key]) => key.startsWith(prefix))
      .map(([, entry]) => entry.notebook)
      .filter((notebook) => !notebook.isDeleted)
      .map((notebook) => withSlotReadModel(notebook, this.sub, this.db));
  }

  /**
   * Same answer the database gives, from the same question: which notebook of
   * this subscription holds this slug. The adapter in memory has no guard item,
   * so it looks through the list, which is the honest equivalent at this size.
   * A deleted notebook holds no slug, exactly as its guard item is released.
   */
  async findBySlug(slug: Slug): Promise<Notebook | null> {
    const notebooks = await this.listAll();
    return notebooks.find((notebook) => notebook.slug.value === slug.value) ?? null;
  }

  async save(notebook: Notebook): Promise<Result<void, ConcurrencyError>> {
    const key = notebookKey(this.sub, notebook.id);
    const stored = this.db.notebooks.get(key);
    if (stored && stored.version !== notebook.version) {
      return { ok: false, error: new ConcurrencyError() };
    }
    const events = notebook.pullEvents();
    notebook.markPersisted();
    this.db.notebooks.set(key, { notebook, version: notebook.version });
    await this.events.publish(events);
    return ok();
  }
}

export class InMemoryNoteRepository implements NoteRepository {
  constructor(
    private readonly sub: SubscriptionContext,
    private readonly db: InMemoryDatabase,
    private readonly events: EventPublisher,
  ) {}

  async findById(notebook: NotebookId, id: NoteId): Promise<Note | null> {
    return this.db.notes.get(noteKey(this.sub, notebook, id))?.note ?? null;
  }

  async listByFolder(notebook: NotebookId, folder: FolderId): Promise<Note[]> {
    return (await this.listByNotebook(notebook))
      .filter((note) => note.folderId.equals(folder))
      .sort((left, right) => left.position.compare(right.position));
  }

  async listByNotebook(notebook: NotebookId): Promise<Note[]> {
    const prefix = `${notebookKey(this.sub, notebook)}#NOTE#`;
    return [...this.db.notes.entries()]
      .filter(([key]) => key.startsWith(prefix))
      .map(([, entry]) => entry.note)
      .filter((note) => !note.isDeleted);
  }

  async siblingOrder(notebook: NotebookId, folder: FolderId): Promise<NoteOrder[]> {
    return (await this.listByFolder(notebook, folder)).map((note) => ({
      noteId: note.id,
      position: note.position,
    }));
  }

  async findByName(notebook: NotebookId, folder: FolderId, name: string): Promise<NoteId | null> {
    return (await this.holderOf(notebook, folder, name, null))?.id ?? null;
  }

  async save(note: Note): Promise<Result<void, ConcurrencyError>> {
    const key = noteKey(this.sub, note.notebookId, note.id);
    const stored = this.db.notes.get(key);
    if (stored && stored.version !== note.version) {
      return { ok: false, error: new ConcurrencyError() };
    }
    // The guard item of DynamoDB, as a question asked of the stored notes:
    // another live note of this folder already carries the name (RN-KNW-042).
    if (
      !note.isDeleted &&
      note.name !== null &&
      (await this.holderOf(note.notebookId, note.folderId, note.name, note.id))
    ) {
      return {
        ok: false,
        error: new ConcurrencyError('A note of this folder already carries this name', {
          code: 'ALREADY_EXISTS',
        }),
      };
    }

    const events = note.pullEvents();
    note.markPersisted();
    this.db.notes.set(key, { note, version: note.version });
    await this.events.publish(events);
    return ok();
  }

  async saveMoved(
    note: Note,
    from: { notebookId: NotebookId },
  ): Promise<Result<void, ConcurrencyError>> {
    // The item key itself changes, so the old one is deleted and a new one is
    // written — unless the name is taken where it arrives, which changes
    // nothing at all.
    const previous = this.db.notes.get(noteKey(this.sub, from.notebookId, note.id));
    this.db.notes.delete(noteKey(this.sub, from.notebookId, note.id));
    const saved = await this.save(note);
    if (!saved.ok && previous) {
      this.db.notes.set(noteKey(this.sub, from.notebookId, note.id), previous);
    }
    return saved;
  }

  private async holderOf(
    notebook: NotebookId,
    folder: FolderId,
    name: string,
    except: NoteId | null,
  ): Promise<Note | null> {
    const notes = await this.listByNotebook(notebook);
    return (
      notes.find(
        (each) =>
          each.folderId.equals(folder) &&
          each.name === name &&
          (except === null || !each.id.equals(except)),
      ) ?? null
    );
  }
}

/**
 * The Guidance of a notebook and the Template of a folder, each keyed by its
 * parent, which is what makes "at most one" true here as the item key makes it
 * true in DynamoDB (RN-KNW-044).
 */
export class InMemoryContentSlotRepository implements ContentSlotRepository {
  constructor(
    private readonly sub: SubscriptionContext,
    private readonly db: InMemoryDatabase,
    private readonly events: EventPublisher,
  ) {}

  async findGuidance(notebook: NotebookId): Promise<Guidance | null> {
    return (this.db.slots.get(guidanceKey(this.sub, notebook))?.slot as Guidance) ?? null;
  }

  async findTemplate(notebook: NotebookId, folder: FolderId): Promise<Template | null> {
    return (this.db.slots.get(templateKey(this.sub, notebook, folder))?.slot as Template) ?? null;
  }

  async listTemplates(notebook: NotebookId): Promise<Template[]> {
    const prefix = `${notebookKey(this.sub, notebook)}#TEMPLATE#`;
    return [...this.db.slots.entries()]
      .filter(([key]) => key.startsWith(prefix))
      .map(([, entry]) => entry.slot as Template);
  }

  async findAgentProfile(notebook: NotebookId, name: string): Promise<AgentProfile | null> {
    return (
      (this.db.slots.get(agentProfileKey(this.sub, notebook, name))?.slot as AgentProfile) ?? null
    );
  }

  async listAgentProfiles(notebook: NotebookId): Promise<AgentProfile[]> {
    const prefix = `${notebookKey(this.sub, notebook)}#PROFILE#`;
    return [...this.db.slots.entries()]
      .filter(([key]) => key.startsWith(prefix))
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([, entry]) => entry.slot as AgentProfile);
  }

  async save(slot: ContentSlot): Promise<Result<void, ConcurrencyError>> {
    const key =
      slot instanceof AgentProfile
        ? agentProfileKey(this.sub, slot.notebookId, slot.name)
        : slot.folderId
          ? templateKey(this.sub, slot.notebookId, slot.folderId)
          : guidanceKey(this.sub, slot.notebookId);
    const stored = this.db.slots.get(key);
    if (stored && stored.version !== slot.version) {
      return { ok: false, error: new ConcurrencyError() };
    }
    // The first write claims the key: a second one that never read it finds
    // the key taken, which is what `attribute_not_exists` answers in DynamoDB.
    if (!stored && slot.version > 0) {
      return { ok: false, error: new ConcurrencyError() };
    }

    const events = slot.pullEvents();
    slot.markPersisted();
    // Deleting takes the slot out; the content it pointed at stays in the
    // store, as it does in production (INV-08).
    if (slot.isDeleted) this.db.slots.delete(key);
    else this.db.slots.set(key, { slot, version: slot.version });
    await this.events.publish(events);
    return ok();
  }
}

export class InMemoryContentStore implements ContentStore {
  constructor(
    private readonly sub: SubscriptionContext,
    private readonly db: InMemoryDatabase,
  ) {}

  /** The same opaque key shape the S3 adapter builds. */
  private keyOf(contentId: ContentId): string {
    return `s/${this.sub.subscriptionId.value}/c/${contentId.value}.md`;
  }

  async create(markdown: string): Promise<ContentRef> {
    return this.write(ContentId.generate(), markdown);
  }

  async overwrite(slot: ContentId, markdown: string): Promise<ContentRef> {
    return this.write(slot, markdown);
  }

  async read(ref: ContentRef): Promise<string> {
    const slot = this.db.content.get(this.keyOf(ref.contentId));
    const revision = slot?.revisions.get(ref.versionId);
    if (revision === undefined) {
      throw new Error(`No such revision: ${ref.contentId.value}@${ref.versionId}`);
    }
    return revision;
  }

  private write(contentId: ContentId, markdown: string): ContentRef {
    const key = this.keyOf(contentId);
    const slot = this.db.content.get(key) ?? { revisions: new Map<string, string>(), latest: '' };
    const versionId = `v${slot.revisions.size + 1}-${Instant.now().epochMillis}`;
    slot.revisions.set(versionId, markdown);
    slot.latest = versionId;
    this.db.content.set(key, slot);

    const bytes = Buffer.byteLength(markdown, 'utf8');
    const sha256 = createHash('sha256').update(markdown, 'utf8').digest('hex');
    const ref = ContentRef.create({ contentId, versionId, sha256, bytes });
    if (!ref.ok) throw new Error(ref.error.message);
    return ref.value;
  }
}

/**
 * The files of a notebook, in memory (#166). One map, keyed the way the table
 * keys them, and the guard of the name asked as a question of what is stored —
 * which is what the conditional write of the adapter does for real.
 */
export class InMemoryFileRepository implements FileRepository {
  private readonly files = new Map<string, NotebookFile>();

  /**
   * The publisher is not decoration (#175). The adapter of the table writes
   * every event of a file into the outbox in the same transaction, and a
   * double that pulled them and dropped them made the whole downstream of a
   * file — the trail, and therefore the history an archive carries —
   * invisible to every test that runs against it.
   */
  constructor(
    private readonly sub: SubscriptionContext,
    private readonly events: EventPublisher,
  ) {}

  private key(notebook: NotebookId, fileId: string): string {
    return `${notebookKey(this.sub, notebook)}#FILE#${fileId}`;
  }

  async findById(notebook: NotebookId, file: FileId): Promise<NotebookFile | null> {
    const found = this.files.get(this.key(notebook, file.value));
    return found && !found.isDeleted ? found : null;
  }

  async findByName(notebook: NotebookId, name: string): Promise<NotebookFile | null> {
    const wanted = name.normalize('NFC').trim();
    return (await this.list(notebook)).find((file) => file.name === wanted) ?? null;
  }

  async list(notebook: NotebookId): Promise<NotebookFile[]> {
    const prefix = `${notebookKey(this.sub, notebook)}#FILE#`;
    return [...this.files.entries()]
      .filter(([key]) => key.startsWith(prefix))
      .map(([, file]) => file)
      .filter((file) => !file.isDeleted);
  }

  async save(file: NotebookFile): Promise<Result<void, DomainError>> {
    const held = await this.findByName(file.notebookId, file.name);
    if (!file.isDeleted && held && !held.id.equals(file.id)) {
      return {
        ok: false,
        error: DomainError.conflict(
          `This notebook already keeps a file called "${file.name}"`,
          held.id.value,
        ),
      };
    }
    const events = file.pullEvents();
    this.files.set(this.key(file.notebookId, file.id.value), file);
    await this.events.publish(events);
    return { ok: true, value: undefined };
  }
}

/** The bytes of a file, in memory, keyed the way the object store keys them. */
export class InMemoryFileStore implements FileStore {
  private readonly bytes = new Map<string, Uint8Array>();
  /** What an upload in parts assembled, by key and version, which a case stages. */
  readonly assembled = new Map<string, Uint8Array>();

  constructor(private readonly sub: SubscriptionContext) {}

  /** Whose assembled uploads this store adopts: its own, unless a share says otherwise. */
  protected get uploads(): Map<string, Uint8Array> {
    return this.assembled;
  }

  /**
   * This store, adopting what another subscription's upload assembled: a person
   * writing through a share keeps a file of the owner's (#347).
   */
  withUploadsOf(other: InMemoryFileStore): InMemoryFileStore {
    const view = Object.create(this) as InMemoryFileStore;
    Object.defineProperty(view, 'uploads', { get: () => other.assembled });
    return view;
  }

  private keyOf(contentId: ContentId, versionId: string): string {
    return `s/${this.sub.subscriptionId.value}/f/${contentId.value}@${versionId}`;
  }

  async put(bytes: Uint8Array, _mimeType: string): Promise<ContentRef> {
    const contentId = ContentId.generate();
    const versionId = `v1-${Instant.now().epochMillis}`;
    this.bytes.set(this.keyOf(contentId, versionId), bytes);
    const ref = ContentRef.create({
      contentId,
      versionId,
      sha256: createHash('sha256').update(bytes).digest('hex'),
      bytes: bytes.byteLength,
    });
    if (!ref.ok) throw new Error(ref.error.message);
    return ref.value;
  }

  async read(ref: ContentRef): Promise<Uint8Array> {
    return this.bytes.get(this.keyOf(ref.contentId, ref.versionId)) ?? new Uint8Array();
  }

  /** The bytes in chunks of 64 KiB, as a body of the store arrives. */
  async stream(ref: ContentRef): Promise<AsyncIterable<Uint8Array>> {
    const whole = await this.read(ref);
    return (async function* () {
      for (let at = 0; at < whole.byteLength; at += 64 * 1024) {
        yield whole.subarray(at, at + 64 * 1024);
      }
    })();
  }

  async peekAssembled(key: string, versionId: string, bytes: number): Promise<Uint8Array | null> {
    return this.uploads.get(`${key}@${versionId}`)?.slice(0, bytes) ?? null;
  }

  async adoptAssembled(input: {
    key: string;
    versionId: string;
    mimeType: string;
    sha256: string;
    bytes: number;
  }): Promise<ContentRef | 'mismatch' | 'size-mismatch' | null> {
    const whole = this.uploads.get(`${input.key}@${input.versionId}`);
    if (!whole) return null;
    if (whole.byteLength !== input.bytes) return 'size-mismatch';
    if (createHash('sha256').update(whole).digest('hex') !== input.sha256) return 'mismatch';
    return this.put(whole, input.mimeType);
  }

  async signedUrl(
    ref: ContentRef,
    downloadName: string,
    _mimeType: string,
    disposition: FileDisposition,
  ): Promise<SignedFile> {
    const expiresAt = Instant.fromEpochMillis(Date.now() + 3_600_000);
    if (!expiresAt.ok) throw new Error(expiresAt.error.message);
    return {
      // The disposition is in the address so a case can read it: what the
      // real store puts in a signed query, this one puts in the path (#171).
      url: `memory://files/${ref.contentId.value}/${disposition}/${encodeURIComponent(downloadName)}`,
      expiresAt: expiresAt.value,
    };
  }
}

/**
 * The Tables of a notebook, in memory (#366). The table is kept as it was
 * saved and handed back as a copy, so a version moves the way the conditioned
 * write of the adapter moves it, and rows are kept by generation.
 */
export class InMemoryTableRepository implements TableRepository {
  private readonly tables = new Map<string, Table>();
  private readonly rowsByTable = new Map<string, Map<string, Row>>();

  constructor(
    private readonly sub: SubscriptionContext,
    private readonly events: EventPublisher,
  ) {}

  private key(notebook: NotebookId, tableId: string): string {
    return `${notebookKey(this.sub, notebook)}#TABLE#${tableId}`;
  }

  private rowsKey(table: Table, generation = table.generation): string {
    return `${this.key(table.notebookId, table.id.value)}#ROW#${generation}`;
  }

  private copy(
    table: Table,
    overrides: { version?: number; lockedUntil?: Instant | null } = {},
  ): Table {
    return Table.rehydrate({
      id: table.id,
      subscriptionId: table.subscriptionId,
      notebookId: table.notebookId,
      name: table.name,
      description: table.description,
      columns: table.columns,
      key: table.key,
      nextColumn: table.nextColumn,
      generation: table.generation,
      createdBy: table.createdBy,
      updatedBy: table.updatedBy,
      deletedAt: table.deletedAt,
      version: overrides.version ?? table.version,
      lockedUntil: overrides.lockedUntil === undefined ? table.lockedUntil : overrides.lockedUntil,
    });
  }

  async findById(notebook: NotebookId, table: TableId): Promise<Table | null> {
    const found = this.tables.get(this.key(notebook, table.value));
    return found && !found.isDeleted ? this.copy(found) : null;
  }

  async findByName(notebook: NotebookId, name: string): Promise<Table | null> {
    const wanted = name.normalize('NFC').trim().toLowerCase();
    return (await this.list(notebook)).find((table) => table.name.toLowerCase() === wanted) ?? null;
  }

  async list(notebook: NotebookId): Promise<Table[]> {
    const prefix = `${notebookKey(this.sub, notebook)}#TABLE#`;
    return [...this.tables.entries()]
      .filter(([key, table]) => key.startsWith(prefix) && !table.isDeleted)
      .map(([, table]) => this.copy(table))
      .sort((a, b) => a.name.localeCompare(b.name));
  }

  async usage(table: Table): Promise<TableUsage> {
    const rows = [...(this.rowsByTable.get(this.rowsKey(table))?.values() ?? [])];
    return { rows: rows.length, bytes: rows.reduce((sum, row) => sum + rowBytes(row.values), 0) };
  }

  async save(table: Table): Promise<Result<void, DomainError>> {
    const key = this.key(table.notebookId, table.id.value);
    const held = this.tables.get(key);
    if ((held?.version ?? 0) !== table.version || (!held && table.version !== 0)) {
      return {
        ok: false,
        error: DomainError.conflict('The table changed while this write was in flight'),
      };
    }
    const named = await this.findByName(table.notebookId, table.name);
    if (!table.isDeleted && named && !named.id.equals(table.id)) {
      return {
        ok: false,
        error: DomainError.conflict(
          `This notebook already has a table called "${table.name}"`,
          named.id.value,
        ),
      };
    }
    const events = table.pullEvents();
    this.tables.set(key, this.copy(table, { version: table.nextVersion(), lockedUntil: null }));
    await this.events.publish(events);
    return { ok: true, value: undefined };
  }

  async rows(table: Table): Promise<Row[]> {
    return [...(this.rowsByTable.get(this.rowsKey(table))?.values() ?? [])].sort((a, b) =>
      a.seq < b.seq ? -1 : a.seq > b.seq ? 1 : 0,
    );
  }

  async findRows(table: Table, rowIds: readonly string[]): Promise<Row[]> {
    const rows = this.rowsByTable.get(this.rowsKey(table));
    return rowIds.map((id) => rows?.get(id)).filter((row): row is Row => row !== undefined);
  }

  async writeRows(
    table: Table,
    writes: readonly RowWrite[],
    events: readonly DomainEvent[],
  ): Promise<Result<void, DomainError>> {
    const held = this.tables.get(this.key(table.notebookId, table.id.value));
    const conflict = {
      ok: false as const,
      error: DomainError.conflict(
        'The table or one of these rows changed while this write was in flight: read them and write again',
      ),
    };
    if (!held || held.isDeleted || held.version !== table.version || held.isLocked(Instant.now()))
      return conflict;
    const key = this.rowsKey(table);
    const rows = new Map(this.rowsByTable.get(key) ?? []);
    for (const write of writes) {
      const id = write.kind === 'delete' ? write.rowId : write.row.rowId;
      const existing = rows.get(id);
      if (
        write.kind === 'insert'
          ? existing !== undefined
          : existing?.version !== write.expectedVersion
      ) {
        return conflict;
      }
      if (write.kind === 'delete') rows.delete(id);
      else rows.set(id, { ...write.row, version: write.row.version + 1 });
    }
    this.rowsByTable.set(key, rows);
    await this.events.publish([...events]);
    return { ok: true, value: undefined };
  }

  async lock(table: Table): Promise<Result<Table, DomainError>> {
    const key = this.key(table.notebookId, table.id.value);
    const held = this.tables.get(key);
    const now = Instant.now();
    if (!held || held.version !== table.version || held.isLocked(now)) {
      return {
        ok: false,
        error: DomainError.conflict(
          'The table is being altered, or changed meanwhile: alter it again in a moment',
        ),
      };
    }
    const until = Instant.fromEpochMillis(Date.parse(now.toISOString()) + 120_000);
    const locked = this.copy(held, {
      version: held.version + 1,
      lockedUntil: until.ok ? until.value : null,
    });
    this.tables.set(key, locked);
    return { ok: true, value: this.copy(locked) };
  }

  async unlock(table: Table): Promise<void> {
    const key = this.key(table.notebookId, table.id.value);
    const held = this.tables.get(key);
    if (held && held.version === table.version) {
      this.tables.set(key, this.copy(held, { version: held.version + 1, lockedUntil: null }));
    }
  }

  async replaceRows(next: Table, rows: readonly Row[]): Promise<Result<void, DomainError>> {
    const written = new Map(rows.map((row) => [row.rowId, { ...row, version: row.version + 1 }]));
    this.rowsByTable.set(this.rowsKey(next), written);
    const saved = await this.save(next);
    if (!saved.ok) {
      this.rowsByTable.delete(this.rowsKey(next));
      return saved;
    }
    const prefix = `${this.key(next.notebookId, next.id.value)}#ROW#`;
    for (const key of [...this.rowsByTable.keys()]) {
      if (key.startsWith(prefix) && key !== this.rowsKey(next)) this.rowsByTable.delete(key);
    }
    return { ok: true, value: undefined };
  }
}

/** The Dashboards of a notebook, in memory (#368), kept as saved and handed back as copies. */
export class InMemoryDashboardRepository implements DashboardRepository {
  private readonly dashboards = new Map<string, Dashboard>();

  constructor(
    private readonly sub: SubscriptionContext,
    private readonly events: EventPublisher,
  ) {}

  private key(notebook: NotebookId, id: string): string {
    return `${notebookKey(this.sub, notebook)}#DASH#${id}`;
  }

  private copy(dashboard: Dashboard, version = dashboard.version): Dashboard {
    return Dashboard.rehydrate({
      id: dashboard.id,
      subscriptionId: dashboard.subscriptionId,
      notebookId: dashboard.notebookId,
      name: dashboard.name,
      description: dashboard.description,
      definition: dashboard.definition,
      createdBy: dashboard.createdBy,
      updatedBy: dashboard.updatedBy,
      version,
    });
  }

  async findById(notebook: NotebookId, dashboard: DashboardId): Promise<Dashboard | null> {
    const found = this.dashboards.get(this.key(notebook, dashboard.value));
    return found ? this.copy(found) : null;
  }

  async findByName(notebook: NotebookId, name: string): Promise<Dashboard | null> {
    const wanted = name.normalize('NFC').trim().toLowerCase();
    return (await this.list(notebook)).find((each) => each.name.toLowerCase() === wanted) ?? null;
  }

  async list(notebook: NotebookId): Promise<Dashboard[]> {
    const prefix = `${notebookKey(this.sub, notebook)}#DASH#`;
    return [...this.dashboards.entries()]
      .filter(([key]) => key.startsWith(prefix))
      .map(([, each]) => this.copy(each))
      .sort((a, b) => a.name.localeCompare(b.name));
  }

  async save(dashboard: Dashboard): Promise<Result<void, DomainError>> {
    const key = this.key(dashboard.notebookId, dashboard.id.value);
    const held = this.dashboards.get(key);
    if ((held?.version ?? 0) !== dashboard.version) {
      return {
        ok: false,
        error: DomainError.conflict('The dashboard changed while this write was in flight'),
      };
    }
    const events = dashboard.pullEvents();
    if (dashboard.isDeleted) this.dashboards.delete(key);
    else this.dashboards.set(key, this.copy(dashboard, dashboard.nextVersion()));
    await this.events.publish(events);
    return { ok: true, value: undefined };
  }
}

/** The Work sessions of a subscription (#577), kept as snapshots with their version. */
export class InMemoryWorkSessionRepository implements WorkSessionRepository {
  private readonly sessions = new Map<string, WorkSessionSnapshot>();

  constructor(private readonly sub: SubscriptionContext) {}

  private key(sessionId: string): string {
    return `${this.sub.subscriptionId.value}#WORK#${sessionId}`;
  }

  async find(sessionId: string): Promise<WorkSession | null> {
    const found = this.sessions.get(this.key(sessionId));
    return found ? WorkSession.restore(found) : null;
  }

  async save(session: WorkSession): Promise<Result<void, DomainError | ConcurrencyError>> {
    const snapshot = session.snapshot();
    const stored = this.sessions.get(this.key(snapshot.sessionId));
    if ((stored?.version ?? 0) !== snapshot.version) return err(new ConcurrencyError());
    this.sessions.set(this.key(snapshot.sessionId), {
      ...snapshot,
      version: snapshot.version + 1,
    });
    return ok(undefined);
  }

  /** As DynamoDB does it: on the item as it stands, bumping its version, never refused by one. */
  async addRead(session: WorkSession, read: string, at: Instant): Promise<void> {
    const key = this.key(session.sessionId);
    const stored = this.sessions.get(key);
    if (!stored || stored.finishedAt || stored.reads.includes(read)) return;
    this.sessions.set(key, {
      ...stored,
      reads: [...stored.reads, read],
      lastCallAt: at,
      version: stored.version + 1,
    });
  }

  async addRan(session: WorkSession, intents: readonly number[], tool: string): Promise<void> {
    const key = this.key(session.sessionId);
    const stored = this.sessions.get(key);
    if (!stored) return;
    const credited = stored.intents.map((intent, at) =>
      intents.includes(at) && !intent.ran.includes(tool)
        ? { ...intent, ran: [...intent.ran, tool] }
        : intent,
    );
    if (credited.every((intent, at) => intent === stored.intents[at])) return;
    this.sessions.set(key, { ...stored, intents: credited, version: stored.version + 1 });
  }

  async touch(session: WorkSession, at: Instant): Promise<void> {
    const key = this.key(session.sessionId);
    const stored = this.sessions.get(key);
    if (!stored || stored.finishedAt || stored.lastCallAt.epochMillis >= at.epochMillis) return;
    this.sessions.set(key, { ...stored, lastCallAt: at });
  }

  async unclosedOf(userId: string): Promise<WorkSession[]> {
    return this.mine()
      .filter((each) => each.userId.value === userId && each.finishedAt === null)
      .map((each) => WorkSession.restore(each));
  }

  async ofNotebook(notebookId: string, limit: number): Promise<WorkSession[]> {
    return this.mine()
      .map((each) => WorkSession.restore(each))
      .filter((each) => each.notebooks.includes(notebookId))
      .sort((a, b) => b.sessionId.localeCompare(a.sessionId))
      .slice(0, limit);
  }

  private mine(): WorkSessionSnapshot[] {
    const prefix = `${this.sub.subscriptionId.value}#WORK#`;
    return [...this.sessions.entries()]
      .filter(([key]) => key.startsWith(prefix))
      .map(([, each]) => each);
  }
}

/**
 * The personal tags of a subscription's people (#601), on notebooks and on
 * models of the community (#653), as `DynamoPersonalTagStore` keeps them.
 */
export class InMemoryPersonalTagStore implements PersonalTagStore {
  private readonly byPerson = new Map<string, Map<string, string[]>>();
  private readonly onModelsByPerson = new Map<string, Map<string, string[]>>();

  async listOf(userId: string): Promise<{ notebookId: string; tags: string[] }[]> {
    return [...(this.byPerson.get(userId) ?? new Map<string, string[]>())].map(
      ([notebookId, tags]) => ({ notebookId, tags: [...tags] }),
    );
  }

  async put(userId: string, notebookId: string, tags: readonly string[]): Promise<void> {
    InMemoryPersonalTagStore.set(this.byPerson, userId, notebookId, tags);
  }

  async listModelsOf(userId: string): Promise<{ publicId: string; tags: string[] }[]> {
    return [...(this.onModelsByPerson.get(userId) ?? new Map<string, string[]>())].map(
      ([publicId, tags]) => ({ publicId, tags: [...tags] }),
    );
  }

  async putOnModel(userId: string, publicId: string, tags: readonly string[]): Promise<void> {
    InMemoryPersonalTagStore.set(this.onModelsByPerson, userId, publicId, tags);
  }

  private static set(
    held: Map<string, Map<string, string[]>>,
    userId: string,
    id: string,
    tags: readonly string[],
  ): void {
    const mine = held.get(userId) ?? new Map<string, string[]>();
    if (tags.length === 0) mine.delete(id);
    else mine.set(id, [...tags]);
    held.set(userId, mine);
  }
}
