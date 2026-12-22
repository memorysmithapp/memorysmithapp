/**
 * Export use case.
 *
 * A notebook leaves as **one document**, zipped, with the extension `.notebook`
 * (RN-PRT-009). It is built from the Notebook aggregate and its notes; the bodies
 * come from the ContentStore through the CURRENT ContentRef of each one, and
 * they are copied and never processed.
 *
 * Nothing derived is written (RN-PRT-010): no name, no slug, no numeric
 * prefix. What used to derive them was the materialised tree, and it is gone
 * with the file names it existed to invent.
 *
 * Deleted notes do not enter the export (RN-PRT-006).
 *
 * **It is written as a stream** (RN-PRT-093). The document is written piece
 * by piece into its entry, each body, revision and row read from the store as
 * its line is written, and deflated as it goes (#728): no string of the whole
 * notebook exists, so the size of a notebook is not bounded by the memory of
 * the worker. Each kept file follows the document as an entry of its own,
 * read from the store as it is written into the archive, which goes to the
 * store in parts as it is made (RN-PRT-092, #481).
 *
 * **It runs in a worker and not in a request** (RN-PRT-019). Building the
 * archive means reading every note of the notebook, and the function behind the
 * API stops at 29 seconds: a notebook large enough could not be exported at
 * all, and the button said only that it had failed. What this answers is where
 * the archive landed; the link that reaches it is issued at the moment of each
 * download, and never stored.
 */

import { DomainError, err, ok, ulid, type Instant, type Result } from '@memorysmithapp/kernel';
import {
  archiveNameOf,
  buildNotebookDocument,
  buildStreamedDocument,
  carried,
  materialized,
  withoutArchived,
  subjectsOf,
  type CarriedSubjects,
  type DocumentModel,
  type ExportHistory,
  type LoadedNotebook,
  type NotebookDocument,
  type StreamedDocument,
  type TableChoice,
  tablesChosen,
} from '../domain/NotebookDocumentBuilder.js';
import type { ImportSelection } from './ImportNotebook.js';

/** What the Knowledge context hands over for an export. */
export interface ExportSource {
  /**
   * `report` is called as the bodies are read, which is the only part of an
   * export whose length depends on the notebook. It is what the progress of
   * the job is made of (RN-PRT-019).
   */
  load(
    notebookId: string,
    report?: (readNotes: number, totalNotes: number) => void,
  ): Promise<LoadedNotebook | null>;
}

/**
 * What the Audit context hands over when an export was asked for the history
 * of the notebook (RN-PRT-022).
 *
 * It answers the entries AND the revisions they name, because a history whose
 * content cannot be read says only that something was written. Each revision is
 * fetched by the exact pair its entry carries, never by listing: listing the
 * versions of an object belongs to the purge and to nothing else (INV-08).
 *
 * `carried` is what the archive holds, and `null` is the whole notebook, which
 * carries the trail whole. It is passed IN rather than applied to the answer,
 * because filtering afterwards would pay a read of the object store for every
 * revision the archive then threw away (#161).
 */
export interface HistorySource {
  /**
   * The revisions may come read, or each with a way to read it as its line
   * of the document is written, which is how an export gets them (#728).
   */
  of(notebookId: string, carried: CarriedSubjects | null): Promise<ExportHistory>;
}

/** The model a notebook is declared as, which its export carries (#397, RN-PRT-073). */
export interface ModelCarrier {
  of(notebookId: string): Promise<DocumentModel | null>;
}

/**
 * One entry of the archive (RN-PRT-092): the document, from a string in
 * memory, or a kept file, from a stream of its bytes opened when its entry is
 * written.
 */
export type ArchiveEntry =
  | { readonly path: string; readonly content: string }
  /** The document as a stream of its text, deflated as it arrives (#728). */
  | { readonly path: string; readonly text: () => AsyncIterable<string> }
  | {
      readonly path: string;
      readonly size: number;
      readonly open: () => Promise<AsyncIterable<Uint8Array>>;
    };

/**
 * Writes the document as the text of the one entry of the archive, piece by
 * piece, validating each piece against the published schema on the way
 * (RN-PRT-011, #728). It is injected because the schema lives in the
 * contracts package, which neither the domain nor this layer may import.
 */
export interface DocumentWriter {
  /** The name of the entry the document is written under. */
  readonly entry: string;
  write(document: StreamedDocument): AsyncIterable<string>;
}

/**
 * A serializer of the whole document at once, as one string: what the
 * harness of a test that does not exercise the document hands over. The
 * export then reads every body first, as it did before #728.
 */
export type WholeDocumentSerializer = (document: NotebookDocument) => {
  entry: string;
  content: string;
};

/** Where the archive lands, and how the caller reaches it. */
export interface ArchiveStore {
  /**
   * Writes the archive as its chunks arrive, in parts (RN-PRT-093), and
   * answers the revision it wrote and how many bytes it holds. An export is
   * written once and never overwritten, so that revision IS the object:
   * deleting it by version destroys the bytes without listing anything and
   * without leaving a delete marker behind (RN-PRT-020). An archive that
   * failed midway leaves nothing.
   *
   * `temporary` marks an archive made to be read once and thrown away, the
   * copy of a model an import reads (#431): it wears the tag the bucket
   * expires on, so the revision its import's delete leaves behind is
   * expired too (#729). A kept export never is (RN-PRT-020).
   */
  write(
    key: string,
    archive: AsyncIterable<Uint8Array>,
    options?: { readonly temporary?: boolean },
  ): Promise<{ versionId: string | null; bytes: number }>;
  /**
   * A short-lived URL for that one object. `filename` is what the browser
   * saves it as: the identifier addresses the object, the name of the notebook
   * is what the person recognizes in their downloads folder.
   */
  presign(key: string, expiresInSeconds: number, filename: string): Promise<string>;
  /** Destroys one revision of one archive, and nothing else can be reached. */
  destroy(key: string, versionId: string): Promise<void>;
}

/** Where the archive of one export landed, and what it holds. */
export interface StoredArchive {
  readonly key: string;
  readonly versionId: string | null;
  readonly notebookName: string;
  readonly noteCount: number;
  readonly bytes: number;
}

export class ExportNotebook {
  constructor(
    private readonly source: ExportSource,
    private readonly archives: ArchiveStore,
    /** Writes the entries as the chunks of one zip, each file streamed into its own. */
    private readonly zip: (
      entries: readonly ArchiveEntry[],
      now: Date,
    ) => AsyncIterable<Uint8Array>,
    private readonly subscriptionId: string,
    /**
     * Writes the document as the text of the one entry of the archive, and
     * validates it against the published schema on the way (RN-PRT-011):
     * piece by piece in production (#728), or whole, where a harness says so.
     */
    private readonly serialize: DocumentWriter | WholeDocumentSerializer,
    /**
     * Absent where no history can be reached — the harness of a test that does
     * not exercise it. An export that asks for one without it carries none.
     */
    private readonly history: HistorySource | null = null,
    /** Absent where no model can be reached; the export then carries the notebook alone. */
    private readonly models: ModelCarrier | null = null,
  ) {}

  async execute(input: {
    notebookId: string;
    now: Instant;
    /**
     * What the archive carries, or nothing for the whole notebook
     * (RN-PRT-024). The history is one item of it: it is what makes an archive
     * survive the deletion of the notebook it describes (RN-PRT-022), what
     * makes it larger, and it counts in the storage of the plan like any kept
     * export (RN-SUB-021).
     */
    selection?: ImportSelection | null | undefined;
    /** What the archive carries of each table, by name (#366, RN-PRT-057). */
    tables?: readonly TableChoice[] | undefined;
    report?: ((readNotes: number, totalNotes: number) => void) | undefined;
    /**
     * A copy of a notebook model for a notebook created from it (#431): the
     * whole notebook WITHOUT its history and without its model, which a
     * notebook created from a model never carries, written at this key — an
     * upload of the subscription the notebook is created in, which its import
     * discards once it ends.
     */
    modelCopyAt?: string | undefined;
  }): Promise<Result<StoredArchive, DomainError>> {
    const loadedSource = await this.source.load(input.notebookId, input.report);
    if (!loadedSource) return err(DomainError.notFound('Notebook not found'));
    // A copy of a model starts with none of its archived notes (RN-PRT-102).
    const source = input.modelCopyAt ? withoutArchived(loadedSource) : loadedSource;

    const selected = carried(source, input.selection ?? null);
    // The tables are chosen apart from the rest, and a choice made either way
    // narrows them (#366, RN-PRT-057).
    const wanted = input.tables
      ? { ...selected, tables: tablesChosen(selected.tables ?? [], input.tables) }
      : selected;
    /**
     * The WHOLE notebook carries its history: a selection of nothing is the
     * whole notebook, and the whole notebook is the context, the notes and the
     * history (RN-PRT-024). A selection says so item by item.
     */
    const wantsHistory = input.modelCopyAt
      ? false
      : input.selection
        ? (input.selection.history ?? false)
        : true;
    /**
     * And it carries the history OF WHAT IT CARRIES. Without a selection that
     * is everything, entries about notes that were deleted included — the one
     * place such an entry survives, since deleting a notebook takes its trail
     * with it (RN-PRT-006, RN-AUD-011). With one, an entry about something the
     * archive left out is left out with it, which is the rule the way in has
     * always followed (RN-PRT-023, #161).
     */
    const history =
      wantsHistory && this.history
        ? await this.history.of(input.notebookId, input.selection ? subjectsOf(wanted) : null)
        : undefined;

    // Validated against the published schema before it is written: the export
    // writes nothing the schema does not describe, which is what makes the
    // format a specification rather than whatever this function happened to
    // produce (RN-PRT-011).
    // A model travels with its notebook (#397), and a copy made to create a
    // notebook from it, which is the notebook alone, never carries one.
    const model = !input.modelCopyAt && this.models ? await this.models.of(input.notebookId) : null;
    const exportedAt = input.now.toISOString();
    const loaded = { ...wanted, history };
    let entry: ArchiveEntry;
    let named: ReadonlyArray<{ readonly entry?: string | undefined }>;
    if (typeof this.serialize === 'function') {
      const document = buildNotebookDocument(await materialized(loaded), exportedAt, model);
      const written = this.serialize(document);
      entry = { path: written.entry, content: written.content };
      named = document.files ?? [];
    } else {
      // Piece by piece: each body is read as its line is written (#728).
      const document = buildStreamedDocument(loaded, exportedAt, model, input.report);
      const writer = this.serialize;
      entry = { path: writer.entry, text: () => writer.write(document) };
      named = document.files ?? [];
    }
    // The document first, then each file under the entry the document names
    // for it, in the same order (RN-PRT-092).
    const files = wanted.files ?? [];
    const entries: ArchiveEntry[] = [
      entry,
      ...named.map((file, index): ArchiveEntry => {
        const kept = files[index];
        if (!kept || file.entry === undefined) {
          throw new Error('unreachable: the document names an entry for every file it carries');
        }
        return { path: file.entry, size: kept.size, open: kept.read };
      }),
    ];
    const archive = this.zip(entries, new Date(input.now.epochMillis));

    // The archive lives under the same subscription prefix as everything else.
    const key = input.modelCopyAt ?? `s/${this.subscriptionId}/exports/${ulid()}.notebook`;
    // A copy of a model is an upload its import discards (#729); an export is kept.
    const stored = await this.archives.write(
      key,
      archive,
      input.modelCopyAt ? { temporary: true } : undefined,
    );

    return ok({
      key,
      versionId: stored.versionId,
      notebookName: archiveNameOf(source.notebookName),
      noteCount: wanted.notes.length,
      bytes: stored.bytes,
    });
  }
}
