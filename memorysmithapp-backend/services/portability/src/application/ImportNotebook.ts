/**
 * Import use case: the product takes a `.notebook` document and writes the notebook
 * it describes.
 *
 * A `.notebook` file that nothing can read back is a backup nobody has tested.
 * The export became one document precisely so the door swings both ways, and
 * three decisions keep this half small enough to build and safe enough to run.
 *
 * **An import always creates a new notebook** (RN-PRT-012). No merge, no
 * conflict, no question of what wins: a failed import leaves a notebook somebody
 * can delete, and importing the same file twice gives two notebooks rather than a
 * mess in one. Everything that makes import hard elsewhere comes from writing
 * into something already there.
 *
 * **Identifiers are minted here, never restored** (RN-PRT-013). The ones in
 * the document are internal references — this note sits in that folder — and
 * they are resolved as the notebook is written. A `NoteId` addresses a note
 * inside a subscription and carries a timeline in the audit trail; bringing an
 * old one back would resurrect a history that did not happen, and it would
 * collide the moment somebody imports a file into the subscription it came
 * from.
 *
 * **It is refused whole, before the first write** (RN-PRT-014): a document
 * that does not match the schema and a version of the format this build does
 * not read are each answered with the reason and nothing is created.
 *
 * **It may write PART of a document** (RN-PRT-017). A notebook is often wanted
 * for its design rather than for its notes, or for one folder of it, and the
 * only way used to be importing everything and deleting by hand. A folder that
 * is not selected but holds something that is is written as a PATH: its name
 * and its description and nothing else of its own, so a note never arrives
 * without the folder it lives in.
 *
 * **And it is a job with a status** (RN-PRT-018): writing a notebook of several
 * hundred notes does not fit in the 29 seconds of the API, so it reports its
 * progress, and a cancel takes the notebook back down exactly as a failure does.
 */

import {
  DomainError,
  err,
  noteName,
  ok,
  ulid,
  type Authorship,
  type Result,
} from '@memorysmithapp/kernel';
import {
  type DocumentDashboard,
  type DocumentFile,
  type DocumentHistory,
  type DocumentModel,
  type DocumentRow,
  type DocumentStyle,
  type DocumentTable,
  type NotebookDocument,
  dashboardsCarried,
  dashboardsNamed,
  tablesChosen,
} from '../domain/NotebookDocumentBuilder.js';
import type { TransferStore } from '../domain/Transfer.js';
import type { ParameterDeclaration, ParameterValue } from '../domain/NotebookModel.js';
import {
  fillDashboard,
  fillFolder,
  fillMarkdown,
  fillNotebook,
  fillTable,
  resolveValues,
  type FilledValues,
} from '../domain/ParameterFilling.js';

/**
 * The versions of the document format this build reads. `1.1` added the
 * history an export may carry and changed nothing else, so a `1.0` document is
 * read exactly as it always was (RN-PRT-022).
 */
/** The parameters a creation from a model fills in, and the values supplied (#354). */
export interface ModelFill {
  readonly declarations: readonly ParameterDeclaration[];
  readonly values: Readonly<Record<string, ParameterValue>>;
}

/** Declares again the model a document carried, in the subscription of the import (#397). */
export interface ModelRestorer {
  restore(input: {
    notebookId: string;
    notebookName: string;
    model: DocumentModel;
  }): Promise<Result<{ declared: boolean }, DomainError>>;
}

export const READABLE_DOCUMENT_VERSIONS: readonly string[] = [
  '1.0',
  '1.1',
  '1.2',
  '1.3',
  '1.4',
  '1.5',
  '1.6',
  '1.7',
  '1.8',
  '1.9',
  '1.10',
  '1.11',
];

/**
 * Why an import was refused, as a CODE and not as a sentence (RN-PRT-018).
 *
 * The refusal used to be the message of an HTTP error, in en-US, and an import
 * is a job now: what reaches the person is the record of the transfer, read by
 * an interface that speaks two languages. A code is what an interface can turn
 * into words; a sentence is what it ends up showing raw.
 */
export const IMPORT_REFUSALS = {
  notAnArchive: 'NOT_AN_ARCHIVE',
  noDocument: 'NO_DOCUMENT',
  badFormat: 'BAD_FORMAT',
  unreadableVersion: 'UNREADABLE_VERSION',
  twinNames: 'TWIN_NAMES',
  danglingFolder: 'DANGLING_FOLDER',
  cancelled: 'CANCELLED',
} as const;

/** The code of a refusal, when it carries one. */
export function refusalOf(error: DomainError): string {
  const details = error.details as { reason?: string; code?: string } | undefined;
  return details?.reason ?? details?.code ?? error.code;
}

/**
 * An object a file of the archive was copied into, without its bytes passing
 * through the function, for the door an upload in parts uses to adopt it
 * (RN-PRT-092): its key, the revision written and how many bytes it holds.
 */
export interface StagedEntry {
  readonly key: string;
  readonly versionId: string;
  readonly size: number;
}

/**
 * An uploaded archive, read where it is (RN-PRT-093): its central directory
 * once, then each entry by its range, so a file of the archive is never held
 * whole by whoever imports it.
 */
export interface UploadedArchive {
  /**
   * The names of its entries, in the order of its central directory, read a
   * piece at a time as they are asked for: never the whole directory at once.
   */
  names(): AsyncIterable<string>;
  /** Which of `names` its central directory lists, by one reading of it. */
  holds(names: ReadonlySet<string>): Promise<ReadonlySet<string>>;
  /** One entry whole, as text, which nothing of an import reads any more (#728). */
  text(name: string): Promise<string>;
  /**
   * The bytes of one entry as they are read, inflated and never past the size
   * the archive declares for it (#728). Each iteration reads the entry again
   * from its start, which is how an import reads the document more than once.
   */
  stream(name: string): AsyncIterable<Uint8Array>;
  /**
   * Copies the bytes of one entry into an object at `key`, inside the store;
   * `null` when the archive has no such entry, or one it cannot read.
   */
  stage(name: string, key: string): Promise<StagedEntry | null>;
}

/**
 * A document that does not match the format (RN-PRT-014): what the reader of
 * the document throws, for a text that is not JSON, a piece the schema
 * refuses or a part missing or of the wrong kind.
 */
export class MalformedDocument extends Error {}

/** The kinds of piece the document is read in (#728). */
export type DocumentPieceKind =
  | 'notebook'
  | 'folder'
  | 'note'
  | 'historyEntry'
  | 'revision'
  | 'file'
  | 'table'
  | 'row'
  | 'dashboard'
  | 'model';

type DocumentFolder = NotebookDocument['folders'][number];
type DocumentNote = NotebookDocument['notes'][number];
type DocumentHistoryEntry = DocumentHistory['entries'][number];

/**
 * One piece of the document, validated against the published schema
 * (RN-PRT-014), as the reader hands it over. A table is said at its start, by
 * each of its rows and at its end, with its header and how many rows it
 * carried (`null` for none at all); a part of the document that holds pieces
 * of one kind says when it ends, so a reader that wants nothing after it
 * stops there.
 */
export type DocumentPiece =
  | { readonly kind: 'version'; readonly value: string }
  | { readonly kind: 'notebook'; readonly value: NotebookDocument['notebook'] }
  | { readonly kind: 'folder'; readonly value: DocumentFolder }
  | { readonly kind: 'note'; readonly value: DocumentNote }
  | { readonly kind: 'historyEntry'; readonly value: DocumentHistoryEntry }
  | { readonly kind: 'revision'; readonly key: string; readonly value: string }
  | { readonly kind: 'file'; readonly index: number; readonly value: DocumentFile }
  | { readonly kind: 'tableStart'; readonly index: number }
  | { readonly kind: 'row'; readonly table: number; readonly value: DocumentRow }
  | {
      readonly kind: 'table';
      readonly index: number;
      readonly value: Omit<DocumentTable, 'rows'>;
      readonly rows: number | null;
    }
  | { readonly kind: 'dashboard'; readonly value: DocumentDashboard }
  | { readonly kind: 'model'; readonly value: DocumentModel }
  | { readonly kind: 'end'; readonly section: DocumentPieceKind };

/**
 * Reads the document as a stream of its pieces (#728), validating each
 * against the published schema as it arrives. It is injected because the
 * schema lives in the contracts package, which this layer may not import.
 */
export interface DocumentReader {
  /**
   * The pieces of the kinds `wanted`, as the chunks of the document arrive;
   * the version is always said. Throws `MalformedDocument` when the document
   * does not match the format.
   */
  read(
    chunks: AsyncIterable<Uint8Array>,
    wanted: ReadonlySet<DocumentPieceKind>,
  ): AsyncIterable<DocumentPiece>;
}

/** Where an uploaded document is read from, and what happens to it after. */
export interface UploadStore {
  /** A short-lived address the client uploads to, under the subscription. */
  presignUpload(key: string, expiresInSeconds: number): Promise<string>;
  /**
   * The archive at `key`, its directory read; `null` when nothing is there,
   * and `'not-an-archive'` when what is there is not a zip.
   */
  open(key: string): Promise<UploadedArchive | null | 'not-an-archive'>;
  /** Destroys what `stage` wrote, once its file was kept or refused. */
  discardStaged(staged: StagedEntry): Promise<void>;
  /** The upload is discarded once the import ends, whichever way it ended. */
  discard(key: string): Promise<void>;
  /**
   * Makes an upload out of an object the store already holds, without the
   * bytes leaving it: the copy is written at `key` and worn exactly as an
   * upload is, so it is discarded like one (RN-PRT-014). Answers false when
   * there is nothing at `source`.
   */
  copyFrom(source: string, key: string): Promise<boolean>;
}

/**
 * What writes the notebook. The Knowledge context owns every one of these
 * operations, and Portability may not import it, so it arrives as a port the
 * composition root fills — the same arrangement the export already uses to
 * read a notebook.
 */
export interface NotebookWriter {
  createNotebook(input: {
    name: string;
    description: string;
    by: Authorship;
    /** The model the notebook is created from, by its name, which its creation records (#446). */
    fromModel?: { name: string } | undefined;
  }): Promise<Result<{ notebookId: string }, DomainError>>;
  setGuidance(input: {
    notebookId: string;
    content: string;
    by: Authorship;
  }): Promise<Result<void, DomainError>>;
  /**
   * One agent profile of the notebook being created (#586), as the document
   * carries it; the notebook is new, so there is nothing to conflict with.
   */
  setAgentProfile(input: {
    notebookId: string;
    name: string;
    description: string;
    content: string;
    by: Authorship;
  }): Promise<Result<void, DomainError>>;
  /** Its own tags (#601), as the document carries them. */
  setTags(input: {
    notebookId: string;
    tags: readonly string[];
    by: Authorship;
  }): Promise<Result<void, DomainError>>;
  /** How its notes are drawn and printed (#493), as the document carries it. */
  setStyle(input: {
    notebookId: string;
    style: DocumentStyle;
    by: Authorship;
  }): Promise<Result<void, DomainError>>;
  createFolder(input: {
    notebookId: string;
    parentFolderId: string | null;
    name: string;
    description: string;
    /** How it orders its notes (RN-KNW-056); a document that says nothing means by hand. */
    noteOrder: 'manual' | 'alphabetical';
    by: Authorship;
  }): Promise<Result<{ folderId: string }, DomainError>>;
  setTemplate(input: {
    notebookId: string;
    folderId: string;
    content: string;
    by: Authorship;
  }): Promise<Result<void, DomainError>>;
  createNote(input: {
    notebookId: string;
    folderId: string;
    content: string;
    by: Authorship;
  }): Promise<Result<{ noteId: string }, DomainError>>;
  /** Archives a note this import wrote, which the document says was (#740, RN-PRT-101). */
  archiveNote(input: {
    notebookId: string;
    noteId: string;
    by: Authorship;
  }): Promise<Result<void, DomainError>>;
  /**
   * Keeps one file of the archive under the notebook it created (RN-PRT-025).
   *
   * It goes through the same door an upload does, so a file that arrives with
   * a type its bytes do not support is refused here exactly as it would be at
   * the door — an archive is not a way around the check that decides what a
   * file IS.
   */
  keepFile(input: {
    notebookId: string;
    name: string;
    description: string;
    mimeType: string;
    tags: readonly string[];
    path: string;
    bytes: Uint8Array;
    by: Authorship;
  }): Promise<Result<void, DomainError>>;
  /**
   * Keeps one file of a `1.6` archive (RN-PRT-092): its entry, copied into an
   * object of this subscription, adopted through the door an upload in parts
   * goes through, so its type is checked against its first bytes and the
   * whole is held to the SHA-256 the document declares before it is kept.
   */
  keepStagedFile(input: {
    notebookId: string;
    name: string;
    description: string;
    mimeType: string;
    tags: readonly string[];
    path: string;
    staged: StagedEntry & { readonly sha256: string };
    by: Authorship;
  }): Promise<Result<void, DomainError>>;
  /**
   * Creates one table of the archive, and writes its rows in calls of up to 50
   * (#366): through the same doors an agent uses, so a row the schema refuses
   * is refused here exactly as it would be there.
   */
  createTable(input: {
    notebookId: string;
    name: string;
    description: string;
    schema: Record<string, unknown>;
    key: readonly string[] | null;
    by: Authorship;
  }): Promise<Result<void, DomainError>>;
  insertRows(input: {
    notebookId: string;
    table: string;
    rows: ReadonlyArray<Record<string, unknown>>;
    by: Authorship;
  }): Promise<Result<void, DomainError>>;
  /** Creates one dashboard of the archive, once its tables are written (#368). */
  createDashboard(input: {
    notebookId: string;
    name: string;
    description: string;
    definition: Record<string, unknown>;
    by: Authorship;
  }): Promise<Result<void, DomainError>>;
  /** Brings the counter of a folder up to the last number it had issued (RN-PRT-016). */
  restoreNumber(input: {
    notebookId: string;
    folderId: string;
    lastNumber: number;
    by: Authorship;
  }): Promise<Result<void, DomainError>>;
  /** Undoes a half-written import, which is why an import creates a notebook. */
  deleteNotebook(input: { notebookId: string; by: Authorship }): Promise<Result<void, DomainError>>;
  /**
   * Stores one body of the past and answers where it landed (RN-PRT-023). A
   * revision the history names is content of this subscription from here on:
   * the pair it was addressed by belonged to the subscription it came from,
   * and reading it back is what makes `asOf` answer on an imported notebook.
   */
  storeRevision(input: {
    content: string;
  }): Promise<
    Result<{ contentId: string; versionId: string; sha256: string; bytes: number }, DomainError>
  >;
}

/**
 * Where a reproduced entry of the trail is written (RN-PRT-023).
 *
 * It appends and does nothing else, which is the whole contract of the trail:
 * nothing here alters an entry, and removing one belongs to the purge alone
 * (RN-AUD-001). What it writes are ENTRIES OF THIS SUBSCRIPTION, keeping the
 * person and the instant the archive carried, and each one records the transfer
 * that brought it in, so the trail can always answer where a line came from.
 */
export interface TrailWriter {
  append(
    entries: ReadonlyArray<{
      eventId: string;
      /** The id the entry had in the archive (#698). */
      importedEventId: string;
      type: string;
      subject: string;
      subjectId: string;
      occurredAt: string;
      authorship: {
        userId: string;
        agent: { clientId: string; clientName: string } | null;
        at: string;
      };
      contentRef: { contentId: string; versionId: string; sha256: string; bytes: number } | null;
      payload: Record<string, unknown>;
      /** The transfer that brought this entry in. */
      importedBy: string;
    }>,
  ): Promise<void>;
}

export interface ImportJob {
  readonly importId: string;
  readonly notebookId: string;
  readonly status: 'imported';
  readonly folderCount: number;
  readonly noteCount: number;
  /** Whether the Guidance was among what the selection asked for. */
  readonly guidance: boolean;
  readonly templateCount: number;
}

/**
 * What part of the document to write (RN-PRT-017), by the identifiers the
 * document carries. `null` is the whole document.
 */
export interface ImportSelection {
  readonly guidance: boolean;
  /**
   * Whether the history the archive carries comes back with it (RN-PRT-023).
   * It is one more item of the selection, like the Guidance: a person may want
   * the notebook and not its past, or the past and not every note of it.
   */
  readonly history?: boolean;
  readonly folders: readonly string[];
  readonly templates: readonly string[];
  readonly notes: readonly string[];
  /**
   * The files, **by name** (#176, RN-PRT-025). No identifier of a file travels
   * in a document — an import mints its own, and a note reaches one by name —
   * so a name is the only address both sides of a transfer share, and it is
   * what the two chooser tabs tick. Absent is every file the archive holds.
   */
  readonly files?: readonly string[] | undefined;
  /**
   * The tables, by name, each with or without its rows (RN-PRT-057). Absent is
   * every table the archive holds, with the rows it carries.
   */
  readonly tables?: ReadonlyArray<{ readonly name: string; readonly rows: boolean }> | undefined;
  /** The dashboards, by name (#399). Absent is every dashboard whose tables come. */
  readonly dashboards?: readonly string[] | undefined;
}

/** How an import says where it got to, and whether it should still be running. */
export interface ImportProgress {
  /**
   * The notebook the import created, said the moment it exists (#728), so a
   * run that dies before it ends leaves the transfer knowing what to take
   * down.
   */
  started?(notebookId: string): Promise<void>;
  /** Notes written so far, out of the notes the selection asked for. */
  wrote(written: number, total: number): Promise<void>;
  /** Answers true when somebody cancelled it: the notebook goes back down. */
  cancelled(): Promise<boolean>;
}

const UPLOAD_TTL_SECONDS = 900;

/**
 * A fresh upload key: under the subscription prefix, like everything else this
 * product stores (INV-01), and under `imports/`, which is the
 * one prefix an import reads from and the one its worker may discard.
 */
export function freshUploadKey(subscriptionId: string): string {
  return `s/${subscriptionId}/imports/${ulid()}.notebook`;
}

/** The address a client uploads a document to, before asking for it. */
export class PrepareImport {
  constructor(
    private readonly uploads: UploadStore,
    private readonly subscriptionId: string,
  ) {}

  async execute(): Promise<Result<{ uploadKey: string; uploadUrl: string }, DomainError>> {
    const uploadKey = freshUploadKey(this.subscriptionId);
    return ok({
      uploadKey,
      uploadUrl: await this.uploads.presignUpload(uploadKey, UPLOAD_TTL_SECONDS),
    });
  }
}

/**
 * An upload made of a kept export, without its bytes passing through the
 * person's device (#207, RN-PRT-020).
 *
 * A kept export is the way back from a deletion by mistake, and the way back
 * used to go through the disk of whoever made it: download the archive, then
 * choose that file to import it — which on a phone is often impossible, and
 * which sends up again exactly what was just brought down. The archive is
 * already where the product keeps it, so it is copied there, to a fresh upload
 * key, and answered the way `PrepareImport` answers: what applies it is the
 * same `POST /imports/apply`, unchanged.
 *
 * Only the requester's own ready export qualifies, because a kept export is
 * seen by whoever generated it and by nobody else (RN-PRT-020): anything else —
 * somebody else's, one still running or failed, an import, one gone — answers
 * `404` alike, since telling them apart would say what exists (INV-09). The
 * export is read and never consumed: it stays kept, with its space, and may be
 * imported again.
 */
export class ImportFromExport {
  constructor(
    private readonly transfers: TransferStore,
    private readonly uploads: UploadStore,
    private readonly subscriptionId: string,
    private readonly userId: string,
  ) {}

  async execute(transferId: string): Promise<Result<{ uploadKey: string }, DomainError>> {
    // The store answers only the transfers of this person in this
    // subscription, so somebody else's is a key that does not exist here.
    const found = await this.transfers.get(this.userId, transferId);
    if (
      !found ||
      found.kind !== 'export' ||
      found.status !== 'ready' ||
      !found.key ||
      // A key the worker wrote is always under this prefix; one that is not
      // is not copied, whatever the record says (INV-01).
      !(
        found.key.startsWith(`s/${this.subscriptionId}/exports/`) ||
        found.key.startsWith(`s/${this.subscriptionId}/models/`)
      )
    ) {
      return err(DomainError.notFound('Export not found'));
    }

    const uploadKey = freshUploadKey(this.subscriptionId);
    const copied = await this.uploads.copyFrom(found.key, uploadKey);
    if (!copied) return err(DomainError.notFound('Export not found'));
    return ok({ uploadKey });
  }
}

export class ImportNotebook {
  constructor(
    private readonly uploads: UploadStore,
    private readonly writer: NotebookWriter,
    /**
     * Reads and validates the document against the published schema, a piece
     * at a time (#728). It is injected for the same reason the export's
     * writer is: the schema lives in the contracts package, which this layer
     * may not import.
     */
    private readonly reader: DocumentReader,
    private readonly subscriptionId: string,
    /**
     * Where a reproduced entry is written (RN-PRT-023). Absent where no trail
     * can be reached, and an archive carrying a history is then written
     * without it rather than refused: the notebook is what was asked for.
     */
    private readonly trail: TrailWriter | null = null,
    /** The transfer this import is, recorded on every entry it reproduces. */
    private readonly transferId: string = '',
    /**
     * Where the model a document carries is declared again (#397). Absent where
     * no model can be written; the notebook is then imported alone.
     */
    private readonly models: ModelRestorer | null = null,
    /**
     * How many characters of note bodies an import holds at once, waiting for
     * the note before them in their folder (#728). A document written since
     * #728 lists the notes in the order they are written, and holds none.
     */
    private readonly reorderBudget: number = REORDER_BUDGET_CHARS,
  ) {}

  /**
   * Takes down a notebook this import wrote (#153). It is what a cancel the
   * run of the job discovered after the importer had finished needs: the
   * notebook is written, the transfer says cancelled, and a cancel leaves
   * nothing (RN-PRT-014, RN-KNW-033).
   */
  async undo(notebookId: string, by: Authorship): Promise<void> {
    await this.writer.deleteNotebook({ notebookId, by });
  }

  async execute(input: {
    uploadKey: string;
    /**
     * What to call the notebook this import creates. The document carries a name
     * and the subscription holds each name once (RN-KNW-032), so importing a
     * document into the subscription it came from needs one — and giving one
     * is how "the same file twice gives two notebooks" is true without the server
     * inventing a suffix nobody asked for.
     */
    name: string | null;
    by: Authorship;
    selection?: ImportSelection | null | undefined;
    /** The parameters of a model, filled in before anything is written (#354). */
    fill?: ModelFill | undefined;
    /** The name of the model the notebook is created from, which its creation records (#446). */
    fromModel?: string | undefined;
    progress?: ImportProgress | undefined;
  }): Promise<Result<ImportJob, DomainError>> {
    // A key of another subscription is not readable and not addressable: the
    // prefix is checked before the store is asked (INV-01, INV-02).
    if (!input.uploadKey.startsWith(`s/${this.subscriptionId}/imports/`)) {
      return err(DomainError.notFound('Upload not found'));
    }

    try {
      const archive = await this.uploads.open(input.uploadKey);
      if (!archive) return err(DomainError.notFound('Upload not found'));
      if (archive === 'not-an-archive') {
        return err(
          DomainError.validation('That file is not a .notebook archive', {
            reason: IMPORT_REFUSALS.notAnArchive,
          }),
        );
      }
      const selection = input.selection ?? null;
      const indexed = await this.indexDocument(archive, selection);
      if (!indexed.ok) return indexed;
      let values: FilledValues | null = null;
      if (input.fill) {
        // The values were checked when the creation was asked for, and are
        // checked again here, against the declarations the version froze.
        const resolved = resolveValues(input.fill.declarations, input.fill.values);
        if (!resolved.ok) return resolved;
        values = resolved.value;
      }
      return await this.write(
        new DocumentPasses(archive, indexed.value.entry, this.reader),
        input.uploadKey,
        indexed.value,
        values,
        input.name,
        input.by,
        selection,
        input.progress,
        input.fromModel,
      );
    } finally {
      // The upload is discarded whichever way the import ended: it was the
      // means of getting the bytes here and it is not a copy of the notebook.
      //
      // A discard that fails is not a failed import. This runs in a `finally`,
      // so throwing here REPLACES the verdict of the import with the accident
      // of its cleanup — which is how an import that wrote a whole notebook
      // was reported as failed, over a file the bucket was going to expire
      // anyway: the upload wears the lifecycle tag, and the rule of the bucket
      // is what guarantees it goes (RN-PRT-014).
      await this.uploads.discard(input.uploadKey).catch(() => undefined);
    }
  }

  /**
   * The first reading of the document (#728): every piece of it validated
   * against the schema, and what the writing needs to know before it starts
   * kept — the notebook, its folders, where each note goes and how long it
   * is, what each file, table and dashboard is — but no body, no row and no
   * revision. A document refused is refused here, whole, before the first
   * write (RN-PRT-014).
   */
  private async indexDocument(
    archive: UploadedArchive,
    selection: ImportSelection | null,
  ): Promise<Result<DocumentIndex, DomainError>> {
    // The first entry the directory lists as JSON, which an export writes first.
    let entry: string | undefined;
    try {
      for await (const name of archive.names()) {
        if (!name.endsWith('.json')) continue;
        entry = name;
        break;
      }
    } catch {
      return notAnArchive();
    }
    if (entry === undefined) {
      return err(
        DomainError.validation('That archive carries no notebook document', {
          reason: IMPORT_REFUSALS.noDocument,
        }),
      );
    }

    const index: DocumentIndex = {
      entry,
      version: null,
      notebook: null,
      folders: [],
      notes: [],
      files: [],
      tables: [],
      dashboards: [],
      history: null,
      model: null,
    };
    const wantedNotes = selection ? new Set(selection.notes) : null;
    /** The entries the document names for its files, looked up in the directory once it is read. */
    const named = new Map<string, string>();
    /**
     * A folder holds one live note of each name (RN-KNW-042), and a document
     * that says otherwise is refused here, whole, before anything is written:
     * finding it on the second note of the pair would mean undoing a notebook
     * half written (RN-PRT-014). The name is read by the same function
     * Knowledge reads it with, so the two cannot disagree. Only among the
     * notes the selection asked for: two notes of one name in one folder are
     * a conflict a person resolves by leaving one out (RN-PRT-017).
     */
    const seen = new Set<string>();
    let twin: string | null = null;
    let missing: string | null = null;
    let ordinal = 0;

    try {
      for await (const piece of this.reader.read(readable(archive.stream(entry)), EVERY_PIECE)) {
        switch (piece.kind) {
          case 'version':
            index.version = piece.value;
            break;
          case 'notebook':
            index.notebook = piece.value;
            break;
          case 'folder':
            index.folders.push(piece.value);
            break;
          case 'note': {
            const note = piece.value;
            const at = ordinal++;
            if (wantedNotes && !wantedNotes.has(note.noteId)) break;
            index.notes.push({
              ordinal: at,
              noteId: note.noteId,
              folderId: note.folderId,
              position: note.position,
              ...(note.archived ? { archived: true } : {}),
              chars: note.body.length,
            });
            const name = noteName(note.body);
            if (name === null || twin !== null) break;
            const key = JSON.stringify([note.folderId, name]);
            if (seen.has(key)) twin = name;
            seen.add(key);
            break;
          }
          case 'file': {
            const { bytes, ...file } = piece.value;
            // Every file the document names an entry for is in the archive, or
            // the archive is refused here, whole, before the first write:
            // finding it missing at the file would mean undoing a notebook
            // half written (RN-PRT-014, RN-PRT-092).
            if (file.entry !== undefined && !named.has(file.entry))
              named.set(file.entry, file.name);
            index.files.push({ index: piece.index, file, embedded: bytes !== undefined });
            break;
          }
          case 'table':
            index.tables.push({ index: piece.index, header: piece.value, rows: piece.rows });
            break;
          case 'dashboard':
            index.dashboards.push(piece.value);
            break;
          case 'historyEntry': {
            const history = (index.history ??= {
              entries: 0,
              oldNotebookId: null,
              fromPayload: null,
            });
            history.entries += 1;
            const entryOf = piece.value;
            if (history.oldNotebookId === null && entryOf.subject === 'NOTEBOOK') {
              history.oldNotebookId = entryOf.subjectId;
            }
            const named = entryOf.payload['notebookId'];
            if (history.fromPayload === null && typeof named === 'string') {
              history.fromPayload = named;
            }
            break;
          }
          case 'revision':
            index.history ??= { entries: 0, oldNotebookId: null, fromPayload: null };
            break;
          case 'model':
            index.model = piece.value;
            break;
          default:
            break;
        }
      }
    } catch (error) {
      if (error instanceof UnreadableEntry) return notAnArchive();
      if (error instanceof MalformedDocument) {
        return err(
          DomainError.validation('That notebook document does not match the format', {
            reason: IMPORT_REFUSALS.badFormat,
          }),
        );
      }
      throw error;
    }

    const version = index.version ?? '';
    if (!READABLE_DOCUMENT_VERSIONS.includes(version)) {
      return err(
        DomainError.validation(
          `This build reads notebook documents of version ${READABLE_DOCUMENT_VERSIONS.join(', ')}, and that one is ${version}`,
          { reason: IMPORT_REFUSALS.unreadableVersion, version },
        ),
      );
    }
    if (named.size > 0) {
      let held: ReadonlySet<string>;
      try {
        held = await archive.holds(new Set(named.keys()));
      } catch {
        return notAnArchive();
      }
      for (const [name, file] of named) {
        if (held.has(name)) continue;
        missing = file;
        break;
      }
    }
    if (missing !== null) {
      return err(
        DomainError.validation(
          `That archive names an entry for the file "${missing}" that it does not hold`,
          { reason: IMPORT_REFUSALS.badFormat, name: missing },
        ),
      );
    }
    if (twin !== null) {
      return err(
        DomainError.validation(
          `That notebook document has two notes named "${twin}" in one folder, and a folder holds one note of each name`,
          { reason: IMPORT_REFUSALS.twinNames, name: twin },
        ),
      );
    }
    return ok(index);
  }

  /**
   * Writes the notebook, in the order the tree requires: a folder before the
   * folders under it, and a folder before the notes in it. Every write carries
   * the authorship of whoever imported (INV-07), and the first
   * failure — a quota refusal included — takes the whole notebook back down,
   * because an import that stopped halfway is not a notebook anybody asked for.
   *
   * What grows with the notebook is read again from the document as it is
   * written (#728): the notes, the rows of the tables, the files a `1.5`
   * document carries inside it and the history, each a pass over the
   * document that holds the piece at hand and nothing else.
   */
  private async write(
    passes: DocumentPasses,
    uploadKey: string,
    index: DocumentIndex,
    values: FilledValues | null,
    name: string | null,
    by: Authorship,
    selection: ImportSelection | null,
    progress: ImportProgress | undefined,
    fromModel?: string | undefined,
  ): Promise<Result<ImportJob, DomainError>> {
    const notebook = index.notebook;
    if (!notebook) throw new Error('unreachable: a document read whole carries its notebook');
    const chosen = plan(index, selection);
    // A notebook created from a model depends on no model (RN-PRT-088), and its
    // text is filled in as each piece is written (#354).
    const filled = values ? fillNotebook(notebook, values) : notebook;
    const created = await this.writer.createNotebook({
      name: name ?? filled.name,
      description: filled.description,
      by,
      ...(fromModel ? { fromModel: { name: fromModel } } : {}),
    });
    if (!created.ok) return created;
    const notebookId = created.value.notebookId;
    await progress?.started?.(notebookId);

    try {
      return await this.writeInto(
        notebookId,
        passes,
        uploadKey,
        index,
        values,
        name,
        by,
        selection,
        progress,
        chosen,
        filled,
      );
    } catch (error) {
      // An import that stopped on something nobody foresaw leaves no notebook
      // either: what was written of it goes back down before the error goes on.
      await this.writer.deleteNotebook({ notebookId, by }).catch(() => undefined);
      throw error;
    }
  }

  private async writeInto(
    notebookId: string,
    passes: DocumentPasses,
    uploadKey: string,
    index: DocumentIndex,
    values: FilledValues | null,
    name: string | null,
    by: Authorship,
    selection: ImportSelection | null,
    progress: ImportProgress | undefined,
    chosen: Plan,
    notebook: NotebookDocument['notebook'],
  ): Promise<Result<ImportJob, DomainError>> {
    const undo = async (failure: Result<never, DomainError>) => {
      await this.writer.deleteNotebook({ notebookId, by });
      return failure;
    };
    const cancelled = (): Result<never, DomainError> =>
      err(
        DomainError.validation('The import was cancelled', { reason: IMPORT_REFUSALS.cancelled }),
      );

    /** A cancel takes the notebook down whole, exactly as a failure does. */
    const stopped = async (): Promise<boolean> => {
      if (!(await progress?.cancelled())) return false;
      await this.writer.deleteNotebook({ notebookId, by });
      return true;
    };

    // The style comes with the notebook whatever the selection: it is how the
    // notes it holds are drawn, and no part of what a selection chooses (#493).
    if (notebook.style) {
      const styled = await this.writer.setStyle({ notebookId, style: notebook.style, by });
      if (!styled.ok) return undo(styled);
    }

    // Its own tags come with the notebook as its style does (#601): they say
    // what the notebook is, and no part of what a selection chooses.
    if (notebook.tags && notebook.tags.length > 0) {
      const tagged = await this.writer.setTags({ notebookId, tags: notebook.tags, by });
      if (!tagged.ok) return undo(tagged);
    }

    if (notebook.guidance !== null && chosen.guidance) {
      const guidance = await this.writer.setGuidance({
        notebookId,
        content: notebook.guidance,
        by,
      });
      if (!guidance.ok) return undo(guidance);
    }

    // Its agent profiles travel with its Guidance, chosen with it (#586).
    if (chosen.guidance) {
      for (const profile of notebook.agentProfiles ?? []) {
        const declared = await this.writer.setAgentProfile({ notebookId, ...profile, by });
        if (!declared.ok) return undo(declared);
      }
    }

    // The identifiers of the document are internal references, and this is the
    // map that resolves them to the ones this subscription mints (RN-PRT-013).
    const minted = new Map<string, string>();
    for (const document of orderedFolders(index.folders)) {
      // A folder nothing selected, with nothing selected under it, is not
      // written at all.
      if (!chosen.folders.has(document.folderId)) continue;
      const folder = values ? fillFolder(document, values) : document;
      const parentFolderId =
        folder.parentFolderId === null ? null : (minted.get(folder.parentFolderId) ?? null);
      const written = await this.writer.createFolder({
        notebookId,
        parentFolderId,
        name: folder.name,
        description: folder.description,
        noteOrder: folder.noteOrder ?? 'manual',
        by,
      });
      if (!written.ok) return undo(written);
      minted.set(folder.folderId, written.value.folderId);

      if (folder.template !== null && chosen.templates.has(folder.folderId)) {
        const template = await this.writer.setTemplate({
          notebookId,
          folderId: written.value.folderId,
          content: folder.template,
          by,
        });
        if (!template.ok) return undo(template);
      }

      if (folder.lastNumber !== undefined) {
        const restored = await this.writer.restoreNumber({
          notebookId,
          folderId: written.value.folderId,
          lastNumber: folder.lastNumber,
          by,
        });
        if (!restored.ok) return undo(restored);
      }
    }

    // The notes, each folder's in the order a person reads them (#728).
    const notes = await this.writeNotes(
      passes,
      index,
      values,
      notebookId,
      minted,
      by,
      progress,
      stopped,
    );
    if (notes === 'cancelled') return cancelled();
    if (!notes.ok) return undo(notes);

    if (await stopped()) return cancelled();

    /**
     * The files, before the history and after the notes: a note that
     * references one is already written by the time its picture arrives.
     *
     * A file belongs to the notebook rather than to a folder, so nothing the
     * selection left out takes one with it — a file travels because it was
     * **chosen**, by name, and a selection that names none carries every file
     * the archive holds, which is what almost everyone wants (RN-PRT-025,
     * #176).
     */
    const wantedFiles = selection?.files;
    const files = index.files.filter(
      (each) => wantedFiles === undefined || wantedFiles.includes(each.file.name),
    );
    const keptFiles = await this.keepFiles(passes, uploadKey, files, notebookId, by, stopped);
    if (keptFiles === 'cancelled') return cancelled();
    if (!keptFiles.ok) return undo(keptFiles);

    // The tables, after the files: a note that shows one is already written
    // by the time it arrives (#366, RN-PRT-057).
    const offeredTables = index.tables.map((each) => ({
      ...(values ? fillTable(each.header, values) : each.header),
      index: each.index,
      ...(each.rows !== null ? { rows: each.rows } : {}),
    }));
    const tables = selection?.tables
      ? tablesChosen(offeredTables, selection.tables)
      : offeredTables;
    const wroteTables = await this.writeTables(passes, tables, notebookId, by, stopped);
    if (wroteTables === 'cancelled') return cancelled();
    if (!wroteTables.ok) return undo(wroteTables);

    // The dashboards last: each one is checked against the tables it draws
    // from, and goes only when all of them came (#368, RN-PRT-072).
    const dashboards = values
      ? index.dashboards.map((dashboard) => fillDashboard(dashboard, values))
      : index.dashboards;
    const offered = selection?.dashboards
      ? dashboardsNamed(dashboards, selection.dashboards)
      : dashboards;
    for (const dashboard of dashboardsCarried(offered, tables)) {
      const created = await this.writer.createDashboard({
        notebookId,
        name: dashboard.name,
        description: dashboard.description,
        definition: dashboard.definition,
        by,
      });
      if (!created.ok) return undo(created);
    }

    // The notes the document says are archived, once everything else is there
    // (RN-PRT-101): a dashboard over `system-notes` is checked against what the
    // notes declare, and an archived note is no row of it.
    for (const note of index.notes) {
      const noteId = note.archived ? minted.get(note.noteId) : undefined;
      if (noteId === undefined) continue;
      if (await stopped()) return cancelled();
      const archived = await this.writer.archiveNote({ notebookId, noteId, by });
      if (!archived.ok) return undo(archived);
    }

    if (chosen.history && index.history && this.trail) {
      const replayed = await this.replay(passes, index.history, notebookId, minted);
      if (!replayed.ok) return undo(replayed);
    }

    // The model last, once the notebook it describes is whole (#397). A
    // notebook created from a model depends on no model (RN-PRT-088).
    if (index.model && this.models && !values) {
      const restored = await this.models.restore({
        notebookId,
        notebookName: name ?? notebook.name,
        model: index.model,
      });
      if (!restored.ok) return undo(restored);
    }

    // What was actually WRITTEN under the selection, and not what the document
    // carries (RN-PRT-015).
    return ok({
      importId: ulid(),
      notebookId,
      status: 'imported',
      folderCount: chosen.folders.size,
      noteCount: index.notes.length,
      guidance: notebook.guidance !== null && chosen.guidance,
      templateCount: [...chosen.templates].filter((folderId) =>
        index.folders.some((folder) => folder.folderId === folderId && folder.template !== null),
      ).length,
    });
  }

  /**
   * Writes the notes the selection asked for, each folder's in the order a
   * person reads them, which is the order a folder keeps them in once each is
   * written after the one before it (#728).
   *
   * A document written since #728 lists them in that order, and is read
   * once, straight through. One written before lists them in the order they
   * were created: a note that arrives before the one it follows in its folder
   * is held, up to a budget of characters, the nearest to being written kept
   * first, and the document is read again from the top for whatever did not
   * fit. Every reading writes at least the first note left of each folder,
   * so it ends; and what is held is never more than the budget.
   */
  private async writeNotes(
    passes: DocumentPasses,
    index: DocumentIndex,
    values: FilledValues | null,
    notebookId: string,
    minted: Map<string, string>,
    by: Authorship,
    progress: ImportProgress | undefined,
    stopped: () => Promise<boolean>,
  ): Promise<Result<void, DomainError> | 'cancelled'> {
    const total = index.notes.length;
    if (total === 0) return ok(undefined);

    // Where each note goes in its folder, by its position and then by where
    // the document lists it, as the notes were always written (RN-PRT-013).
    const byOrdinal = new Map<number, IndexedNote & { rank: number }>();
    const queues = new Map<string, number>();
    const sizes = new Map<string, number>();
    for (const note of [...index.notes].sort(byPositionThenOrdinal)) {
      const rank = sizes.get(note.folderId) ?? 0;
      sizes.set(note.folderId, rank + 1);
      byOrdinal.set(note.ordinal, { ...note, rank });
      queues.set(note.folderId, 0);
    }

    let written = 0;
    const done = new Set<number>();
    const write = async (
      note: IndexedNote & { rank: number },
      body: string,
    ): Promise<Result<void, DomainError> | 'cancelled'> => {
      if (await stopped()) return 'cancelled';
      const folderId = minted.get(note.folderId);
      if (folderId === undefined) {
        return err(
          DomainError.validation('A note points at a folder the document does not carry', {
            reason: IMPORT_REFUSALS.danglingFolder,
          }),
        );
      }
      // The body is written as it was, so the name, the links and the facets
      // of the imported notebook are read from it by the same rules (#96, #97).
      const wrote = await this.writer.createNote({
        notebookId,
        folderId,
        content: values ? fillMarkdown(body, values) : body,
        by,
      });
      if (!wrote.ok) return wrote;
      minted.set(note.noteId, wrote.value.noteId);
      done.add(note.ordinal);
      queues.set(note.folderId, note.rank + 1);
      written += 1;
      await progress?.wrote(written, total);
      return ok(undefined);
    };

    while (written < total) {
      const before = written;
      const held = new HeldNotes(this.reorderBudget);
      let ordinal = 0;
      for await (const piece of passes.read(NOTES)) {
        if (piece.kind === 'end') break;
        if (piece.kind !== 'note') continue;
        const note = byOrdinal.get(ordinal++);
        if (!note || done.has(note.ordinal)) continue;
        if (queues.get(note.folderId) !== note.rank) {
          held.offer(note, piece.value.body, note.rank - (queues.get(note.folderId) ?? 0));
          continue;
        }
        let next: { note: IndexedNote & { rank: number }; body: string } | undefined = {
          note,
          body: piece.value.body,
        };
        // The note, and then each held note that follows it in its folder.
        while (next) {
          const result = await write(next.note, next.body);
          if (result !== 'cancelled' && result.ok) {
            next = held.take(next.note.folderId, next.note.rank + 1);
          } else {
            return result;
          }
        }
      }
      if (written === before) {
        throw new Error('unreachable: every reading of the notes writes at least one');
      }
    }
    return ok(undefined);
  }

  /** Keeps the files chosen, in the order the document lists them. */
  private async keepFiles(
    passes: DocumentPasses,
    uploadKey: string,
    files: readonly IndexedFile[],
    notebookId: string,
    by: Authorship,
    stopped: () => Promise<boolean>,
  ): Promise<Result<void, DomainError> | 'cancelled'> {
    let staging = 0;
    const keep = async (
      file: Omit<DocumentFile, 'bytes'>,
      bytes: string | undefined,
    ): Promise<Result<void, DomainError> | 'cancelled'> => {
      if (await stopped()) return 'cancelled';
      return file.entry !== undefined && file.sha256 !== undefined
        ? this.keepEntry(passes.archive, uploadKey, (staging += 1), {
            notebookId,
            name: file.name,
            description: file.description,
            mimeType: file.mimeType,
            tags: file.tags,
            path: file.path,
            entry: file.entry,
            sha256: file.sha256,
            by,
          })
        : // A file of a document up to `1.5` carries its bytes base64, and
          // is kept as it always was (RN-PRT-092).
          this.writer.keepFile({
            notebookId,
            name: file.name,
            description: file.description,
            mimeType: file.mimeType,
            tags: file.tags,
            path: file.path,
            bytes: new Uint8Array(Buffer.from(bytes ?? '', 'base64')),
            by,
          });
    };

    // A document up to `1.5` carries the bytes of its files inside it, which
    // are read again from it, one file at a time, as each is kept.
    if (!files.some((each) => each.embedded)) {
      for (const each of files) {
        const kept = await keep(each.file, undefined);
        if (kept === 'cancelled' || !kept.ok) return kept;
      }
      return ok(undefined);
    }
    const wanted = new Set(files.map((each) => each.index));
    for await (const piece of passes.read(FILES)) {
      if (piece.kind === 'end') break;
      if (piece.kind !== 'file' || !wanted.has(piece.index)) continue;
      const { bytes, ...file } = piece.value;
      const kept = await keep(file, bytes);
      if (kept === 'cancelled' || !kept.ok) return kept;
    }
    return ok(undefined);
  }

  /**
   * Creates the tables chosen, in the order the document lists them, and
   * writes the rows each carries in calls of up to 50 as they are read (#366,
   * #728): the rows of a table are never held together.
   */
  private async writeTables(
    passes: DocumentPasses,
    tables: ReadonlyArray<Omit<DocumentTable, 'rows'> & { index: number; rows?: number }>,
    notebookId: string,
    by: Authorship,
    stopped: () => Promise<boolean>,
  ): Promise<Result<void, DomainError> | 'cancelled'> {
    const create = async (
      table: Omit<DocumentTable, 'rows'>,
    ): Promise<Result<void, DomainError> | 'cancelled'> => {
      if (await stopped()) return 'cancelled';
      return this.writer.createTable({
        notebookId,
        name: table.name,
        description: table.description,
        schema: table.schema,
        key: table.key,
        by,
      });
    };
    if (!tables.some((table) => (table.rows ?? 0) > 0)) {
      for (const table of tables) {
        const created = await create(table);
        if (created === 'cancelled' || !created.ok) return created;
      }
      return ok(undefined);
    }

    const byIndex = new Map(tables.map((table) => [table.index, table]));
    let rows: DocumentRow[] = [];
    let into: string | null = null;
    const flush = async (): Promise<Result<void, DomainError>> => {
      if (rows.length === 0 || into === null) return ok(undefined);
      const batch = rows;
      rows = [];
      return this.writer.insertRows({ notebookId, table: into, rows: batch, by });
    };
    for await (const piece of passes.read(TABLES)) {
      if (piece.kind === 'end') break;
      if (piece.kind === 'tableStart') {
        const table = byIndex.get(piece.index);
        into = null;
        if (!table) continue;
        const created = await create(table);
        if (created === 'cancelled' || !created.ok) return created;
        into = table.rows !== undefined ? table.name : null;
      } else if (piece.kind === 'row') {
        if (into === null) continue;
        rows.push(piece.value);
        if (rows.length >= ROWS_PER_CALL) {
          const wrote = await flush();
          if (!wrote.ok) return wrote;
        }
      } else if (piece.kind === 'table') {
        const wrote = await flush();
        if (!wrote.ok) return wrote;
        into = null;
      }
    }
    return ok(undefined);
  }

  /**
   * Keeps the file of one entry of a `1.6` archive (RN-PRT-092, RN-PRT-093).
   *
   * The entry is copied into an object beside the uploads in parts of the
   * subscription, inside the store, and adopted as one of them is: its first
   * bytes say whether it is the type declared, the whole is hashed as it is
   * read and held to the SHA-256 the document declares, and only then is it
   * copied where a file lives. What was staged is destroyed whichever way the
   * keep went, since it was only the means of getting the bytes there.
   */
  private async keepEntry(
    archive: UploadedArchive,
    uploadKey: string,
    n: number,
    file: {
      notebookId: string;
      name: string;
      description: string;
      mimeType: string;
      tags: readonly string[];
      path: string;
      entry: string;
      sha256: string;
      by: Authorship;
    },
  ): Promise<Result<void, DomainError>> {
    // Under the uploads of the subscription, which is the prefix a file is
    // adopted from (INV-01), and named after the upload of the import.
    const upload =
      uploadKey
        .split('/')
        .pop()
        ?.replace(/\.notebook$/, '') ?? ulid();
    const staged = await archive.stage(
      file.entry,
      `s/${this.subscriptionId}/uploads/${upload}/entries/${n}`,
    );
    if (!staged) {
      return err(
        DomainError.validation(
          `That archive names an entry for the file "${file.name}" that it does not hold`,
          { reason: IMPORT_REFUSALS.badFormat, name: file.name },
        ),
      );
    }
    try {
      return await this.writer.keepStagedFile({
        notebookId: file.notebookId,
        name: file.name,
        description: file.description,
        mimeType: file.mimeType,
        tags: file.tags,
        path: file.path,
        staged: { ...staged, sha256: file.sha256 },
        by: file.by,
      });
    } finally {
      // Like the upload itself, a discard that fails is not a failed import.
      await this.uploads.discardStaged(staged).catch(() => undefined);
    }
  }

  /**
   * Brings the history back as entries of THIS subscription (RN-PRT-023).
   *
   * Two things are re-keyed, and both for the same reason: an import mints
   * every identifier anew (RN-PRT-013), so nothing the archive carried
   * addresses anything here.
   *
   *   - **The identifiers.** Every note, folder and notebook of the archive is
   *     replaced by what this import wrote. An entry about something the
   *     selection left out is left out with it: it would name a note that does
   *     not exist.
   *   - **The content.** A revision is stored here first, which mints a pair of
   *     this subscription, and the entry is pointed at that. An entry whose
   *     body did not travel keeps saying who wrote and when, and points at
   *     nothing — the archive of a purged notebook may well carry entries whose
   *     bytes were already gone.
   *
   * Every notebook an entry names becomes the notebook this import created,
   * and an entry that names any other is left out: the trail files an entry
   * under the notebook it names, and an archive may name any notebook of this
   * subscription. Nothing already in the trail is touched (INV-06).
   *
   * The revisions are stored as they are read, and the entries appended in
   * batches as they are read after them (#728): neither is held whole.
   */
  private async replay(
    passes: DocumentPasses,
    history: IndexedHistory,
    notebookId: string,
    minted: Map<string, string>,
  ): Promise<Result<void, DomainError>> {
    const stored = new Map<
      string,
      { contentId: string; versionId: string; sha256: string; bytes: number }
    >();
    for await (const piece of passes.read(REVISIONS)) {
      if (piece.kind === 'end' && piece.section === 'revision') break;
      if (piece.kind !== 'revision') continue;
      const written = await this.writer.storeRevision({ content: piece.value });
      if (!written.ok) return written;
      stored.set(piece.key, written.value);
    }

    /**
     * The notebook the archive came from, which its entries address. The
     * document carries no identifier of its own — nothing derived is stored
     * (RN-PRT-010) — so it is read from the entries that are about it.
     */
    const oldNotebookId = history.oldNotebookId ?? history.fromPayload ?? undefined;
    const address = new Map(minted);
    if (oldNotebookId) address.set(oldNotebookId, notebookId);

    let reproduced: Parameters<TrailWriter['append']>[0][number][] = [];
    const append = async (): Promise<void> => {
      if (reproduced.length === 0) return;
      const batch = reproduced;
      reproduced = [];
      await this.trail?.append(batch);
    };
    for await (const piece of passes.read(ENTRIES)) {
      if (piece.kind === 'end' && piece.section === 'historyEntry') break;
      if (piece.kind !== 'historyEntry') continue;
      const entry = piece.value;
      if (!namesOnly(entry, oldNotebookId)) continue;
      const subjectId = address.get(entry.subjectId);
      // Something the selection left out, or an entry about something this
      // document does not carry at all.
      if (subjectId === undefined) continue;

      const ref = entry.contentRef
        ? (stored.get(`${entry.contentRef.contentId}#${entry.contentRef.versionId}`) ?? null)
        : null;

      reproduced.push({
        // An id of its own, the archive's kept beside it: a notebook exported
        // and imported again shares no id with the one it came from (#698).
        eventId: ulid(),
        importedEventId: entry.eventId,
        type: entry.type,
        subject: entry.subject,
        subjectId,
        occurredAt: entry.occurredAt,
        authorship: entry.authorship,
        contentRef: ref,
        payload: readdress(entry.payload, address),
        importedBy: this.transferId,
      });
      if (reproduced.length >= ENTRIES_PER_APPEND) await append();
    }
    await append();
    return ok(undefined);
  }
}

/** How many rows go in one call, as an agent writes them (#366). */
const ROWS_PER_CALL = 50;

/** How many entries of the history are appended to the trail at once (#728). */
const ENTRIES_PER_APPEND = 100;

/**
 * How many characters of note bodies an import holds while they wait for the
 * note before them in their folder (#728): a few tens of megabytes at most,
 * whatever the size of the document.
 */
export const REORDER_BUDGET_CHARS = 16 * 1024 * 1024;

const EVERY_PIECE: ReadonlySet<DocumentPieceKind> = new Set<DocumentPieceKind>([
  'notebook',
  'folder',
  'note',
  'historyEntry',
  'revision',
  'file',
  'table',
  'row',
  'dashboard',
  'model',
]);
const NOTES: ReadonlySet<DocumentPieceKind> = new Set<DocumentPieceKind>(['note']);
const FILES: ReadonlySet<DocumentPieceKind> = new Set<DocumentPieceKind>(['file']);
const TABLES: ReadonlySet<DocumentPieceKind> = new Set<DocumentPieceKind>(['table', 'row']);
const REVISIONS: ReadonlySet<DocumentPieceKind> = new Set<DocumentPieceKind>(['revision']);
const ENTRIES: ReadonlySet<DocumentPieceKind> = new Set<DocumentPieceKind>(['historyEntry']);

/** The refusal of an archive whose directory or document cannot be read (RN-PRT-014). */
function notAnArchive(): Result<never, DomainError> {
  return err(
    DomainError.validation('That file is not a .notebook archive', {
      reason: IMPORT_REFUSALS.notAnArchive,
    }),
  );
}

/** A failure reading the bytes of the document out of the archive, rather than of what they say. */
class UnreadableEntry extends Error {}

/** The bytes of an entry, a failure to read them told apart from what they say. */
async function* readable(chunks: AsyncIterable<Uint8Array>): AsyncGenerator<Uint8Array> {
  const iterator = chunks[Symbol.asyncIterator]();
  try {
    for (;;) {
      let next: IteratorResult<Uint8Array>;
      try {
        next = await iterator.next();
      } catch (error) {
        throw new UnreadableEntry('The entry could not be read', { cause: error });
      }
      if (next.done) return;
      yield next.value;
    }
  } finally {
    await iterator.return?.();
  }
}

/** The readings of the document an import makes after the first, each from its start. */
class DocumentPasses {
  constructor(
    readonly archive: UploadedArchive,
    private readonly entry: string,
    private readonly reader: DocumentReader,
  ) {}

  read(wanted: ReadonlySet<DocumentPieceKind>): AsyncIterable<DocumentPiece> {
    return this.reader.read(this.archive.stream(this.entry), wanted);
  }
}

/** What the first reading of the document keeps (#728). */
interface DocumentIndex {
  readonly entry: string;
  version: string | null;
  notebook: NotebookDocument['notebook'] | null;
  readonly folders: DocumentFolder[];
  /** The notes the selection asked for, without their bodies. */
  readonly notes: IndexedNote[];
  readonly files: IndexedFile[];
  readonly tables: Array<{
    readonly index: number;
    readonly header: Omit<DocumentTable, 'rows'>;
    readonly rows: number | null;
  }>;
  readonly dashboards: DocumentDashboard[];
  history: IndexedHistory | null;
  model: DocumentModel | null;
}

interface IndexedNote {
  /** Where the document lists it, counting every note it carries. */
  readonly ordinal: number;
  readonly noteId: string;
  readonly folderId: string;
  readonly position: string;
  /** Set only on a note the document says is archived (#740). */
  readonly archived?: true;
  /** How long its body is, which is what holding it costs. */
  readonly chars: number;
}

interface IndexedFile {
  readonly index: number;
  readonly file: Omit<DocumentFile, 'bytes'>;
  /** Whether its bytes are inside the document, as up to `1.5`. */
  readonly embedded: boolean;
}

interface IndexedHistory {
  entries: number;
  /** The subject of the first entry about a notebook. */
  oldNotebookId: string | null;
  /** The first notebook an entry's payload names, when none is about one. */
  fromPayload: string | null;
}

function byPositionThenOrdinal(a: IndexedNote, b: IndexedNote): number {
  return a.position < b.position ? -1 : a.position > b.position ? 1 : a.ordinal - b.ordinal;
}

/**
 * The notes an import holds while each waits for the one before it in its
 * folder (#728), within a budget of characters. When one more does not fit,
 * the farthest from being written go first, so what stays is what the next
 * notes written need.
 */
class HeldNotes {
  private readonly held = new Map<
    string,
    { note: IndexedNote & { rank: number }; body: string; chars: number }
  >();
  /** A max-heap of what is held, by distance; an entry taken meanwhile is skipped. */
  private readonly heap: Array<{ key: string; distance: number }> = [];
  private chars = 0;

  constructor(private readonly budget: number) {}

  offer(note: IndexedNote & { rank: number }, body: string, distance: number): void {
    const key = `${note.folderId}#${note.rank}`;
    while (this.chars + body.length > this.budget && this.heap.length > 0) {
      const top = this.heap[0] as { key: string; distance: number };
      if (!this.held.has(top.key)) {
        this.pop();
        continue;
      }
      if (top.distance <= distance) break;
      this.pop();
      this.release(top.key);
    }
    if (this.chars + body.length > this.budget) return;
    this.held.set(key, { note, body, chars: body.length });
    this.chars += body.length;
    this.push({ key, distance });
  }

  /** The note held at `rank` in its folder, no longer held, if it is. */
  take(
    folderId: string,
    rank: number,
  ): { note: IndexedNote & { rank: number }; body: string } | undefined {
    const key = `${folderId}#${rank}`;
    const found = this.held.get(key);
    if (!found) return undefined;
    this.release(key);
    return { note: found.note, body: found.body };
  }

  private release(key: string): void {
    const found = this.held.get(key);
    if (!found) return;
    this.held.delete(key);
    this.chars -= found.chars;
  }

  private push(item: { key: string; distance: number }): void {
    const heap = this.heap;
    heap.push(item);
    let at = heap.length - 1;
    while (at > 0) {
      const parent = (at - 1) >> 1;
      if ((heap[parent] as { distance: number }).distance >= item.distance) break;
      heap[at] = heap[parent] as { key: string; distance: number };
      at = parent;
    }
    heap[at] = item;
  }

  private pop(): void {
    const heap = this.heap;
    const last = heap.pop();
    if (!last || heap.length === 0) return;
    let at = 0;
    for (;;) {
      const left = 2 * at + 1;
      if (left >= heap.length) break;
      const right = left + 1;
      const child =
        right < heap.length &&
        (heap[right] as { distance: number }).distance >
          (heap[left] as { distance: number }).distance
          ? right
          : left;
      if ((heap[child] as { distance: number }).distance <= last.distance) break;
      heap[at] = heap[child] as { key: string; distance: number };
      at = child;
    }
    heap[at] = last;
  }
}

/**
 * Whether every notebook an entry names is the archive's own: its subject, when
 * it is about a notebook, and every field of its payload that holds one
 * (`notebookId`, and `fromNotebookId` and `toNotebookId` of a move), which is
 * where the trail reads the notebook it files an entry under.
 */
function namesOnly(
  entry: { subject: string; subjectId: string; payload: Record<string, unknown> },
  own: string | undefined,
): boolean {
  if (entry.subject === 'NOTEBOOK' && entry.subjectId !== own) return false;
  return Object.entries(entry.payload).every(
    ([key, value]) =>
      !(key === 'notebookId' || key.endsWith('NotebookId')) ||
      value === null ||
      value === undefined ||
      value === own,
  );
}

/**
 * Every identifier of the archive, wherever it sits in a payload, replaced by
 * what this import minted for it. A value nothing minted is left as it was:
 * the payload of an entry carries names, slugs and positions beside the
 * identifiers, and none of those is addressed by anything.
 */
function readdress(
  payload: Record<string, unknown>,
  address: Map<string, string>,
): Record<string, unknown> {
  const mapped: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(payload)) {
    mapped[key] = typeof value === 'string' ? (address.get(value) ?? value) : value;
  }
  return mapped;
}

interface Plan {
  guidance: boolean;
  history: boolean;
  folders: Set<string>;
  templates: Set<string>;
}

/**
 * What the selection resolves to, over the document (RN-PRT-017).
 *
 * A folder that holds something selected is written even when it was not
 * selected itself, **as a path**: its name and its description, and no Template
 * of its own. So the set of folders is the closure of the selection upwards,
 * and the set of Templates is not. The notes are those the first reading kept,
 * which are the ones the selection asked for.
 */
function plan(index: DocumentIndex, selection: ImportSelection | null): Plan {
  if (!selection) {
    return {
      guidance: true,
      history: true,
      folders: new Set(index.folders.map((folder) => folder.folderId)),
      templates: new Set(index.folders.map((folder) => folder.folderId)),
    };
  }

  const parentOf = new Map(index.folders.map((folder) => [folder.folderId, folder.parentFolderId]));
  const folders = new Set<string>();
  const withAncestors = (folderId: string | null): void => {
    let at = folderId;
    while (at !== null && !folders.has(at)) {
      folders.add(at);
      at = parentOf.get(at) ?? null;
    }
  };

  for (const folderId of selection.folders) withAncestors(folderId);
  /**
   * A Template belongs to its folder, so choosing one carries that folder —
   * as a path, if nothing else of it was chosen. Without this, the design of a
   * notebook could be chosen and would arrive empty: the Templates had nowhere
   * to be written (#156).
   */
  for (const folderId of selection.templates) withAncestors(folderId);
  for (const note of index.notes) withAncestors(note.folderId);
  // A Template is only ever written on a folder that is being written.
  const templates = new Set(selection.templates.filter((folderId) => folders.has(folderId)));

  return {
    guidance: selection.guidance,
    history: selection.history ?? false,
    folders,
    templates,
  };
}

/** Parents before children, and siblings in the order the document states. */
function orderedFolders(folders: readonly DocumentFolder[]): DocumentFolder[] {
  const byParent = new Map<string | null, DocumentFolder[]>();
  for (const folder of folders) {
    byParent.set(folder.parentFolderId, [...(byParent.get(folder.parentFolderId) ?? []), folder]);
  }

  const ordered: DocumentFolder[] = [];
  const walk = (parentFolderId: string | null): void => {
    for (const folder of [...(byParent.get(parentFolderId) ?? [])].sort(byPosition)) {
      ordered.push(folder);
      walk(folder.folderId);
    }
  };
  walk(null);
  return ordered;
}

function byPosition(a: { position: string }, b: { position: string }): number {
  return a.position < b.position ? -1 : a.position > b.position ? 1 : 0;
}
