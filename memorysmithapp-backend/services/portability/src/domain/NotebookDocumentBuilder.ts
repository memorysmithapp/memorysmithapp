/**
 * A notebook as one document (RN-PRT-009).
 *
 * **This is where file names used to come back into existence**, and they do
 * not any more. The export was a tree of `.md` files: the guidance became
 * `GUIDANCE.md`, the template `TEMPLATE.md`, the slug of a note a file name,
 * the order a numeric prefix, and the annotated tree a `STRUCTURE.md` that
 * nothing could read back. Every one of those was a **derivation**, and a
 * derivation on the way out is a second source of truth for what the notebook
 * says — which is exactly what this cycle exists to end.
 *
 * So the document stores what the notebook holds and nothing else: the note
 * bodies byte for byte, the positions as written, the identifiers as they are.
 * The name of a note is read from its body wherever it is needed (RN-PRT-010),
 * and the link destinations are never touched — which used to be a rewrite,
 * correct while a link addressed a file and corruption now that it addresses a
 * name (RN-PRT-010).
 *
 * Deleted notes do not enter the export (RN-PRT-006).
 */

import type { ParameterDeclaration } from './NotebookModel.js';

/**
 * The shape is declared here and VALIDATED at the edge, against the schema the
 * contracts package publishes: `domain/` imports only the kernel, and a zod
 * schema is not the kernel. The composition root is what serialises a document
 * through that schema, so what reaches the archive is what the specification
 * of the format describes and nothing else (RN-PRT-011).
 */
export const NOTEBOOK_DOCUMENT_VERSION = '1.11';

/**
 * One version of a model, as a `1.4` document carried it (#397): its meta and
 * its snapshot. A model has no versions since #431, so one is read and left
 * out, and never written.
 */
export interface DocumentModelVersion {
  readonly number: number;
  readonly changelog: string;
  readonly createdAt: string;
  readonly objective: string;
  readonly description: string;
  readonly audience: string;
  readonly parameters: readonly ParameterDeclaration[];
  readonly basedOn: string | null;
  /** The notebook the version froze, without history and without a model of its own. */
  readonly document: NotebookSnapshot;
}

/** The model a notebook is declared as, as a document carries it (#397, RN-PRT-073). */
export interface DocumentModel {
  readonly objective: string;
  readonly description: string;
  readonly audience: string;
  readonly parameters: readonly ParameterDeclaration[];
  readonly basedOn: string | null;
  /** What a `1.4` document carried, read and left out (#431). */
  readonly versions?: readonly DocumentModelVersion[] | undefined;
}

/**
 * One entry of the trail, as the archive carries it, and the revisions those
 * entries name (RN-PRT-022). A history whose content cannot be read says that
 * something was written and never what, which is the state this exists to
 * avoid.
 */
export interface DocumentHistory {
  readonly entries: ReadonlyArray<{
    readonly eventId: string;
    readonly type: string;
    readonly subject: string;
    readonly subjectId: string;
    readonly occurredAt: string;
    readonly authorship: {
      readonly userId: string;
      readonly agent: { readonly clientId: string; readonly clientName: string } | null;
      readonly at: string;
    };
    readonly contentRef: {
      readonly contentId: string;
      readonly versionId: string;
      readonly sha256: string;
      readonly bytes: number;
    } | null;
    readonly payload: Record<string, unknown>;
  }>;
  /** Keyed by the pair the entry carries, `{contentId}#{versionId}`. */
  readonly revisions: Record<string, string>;
}

/**
 * One file the notebook keeps, as a document carries it (RN-PRT-025).
 *
 * From `1.6` its bytes are an entry of their own in the archive, which
 * `entry` names, with how many there are and their SHA-256 (RN-PRT-092); a
 * document up to `1.5` carries them base64 in `bytes`, and is read as it was.
 * A file carries one of the two.
 *
 * No identifier: an import mints its own, and nothing addresses a file by one.
 * A note reaches a file by NAME, which is what makes the `![[name]]` of an
 * imported note find the picture it always found.
 */
export interface DocumentFile {
  readonly name: string;
  readonly description: string;
  readonly mimeType: string;
  readonly tags: readonly string[];
  readonly path: string;
  /** The bytes base64, in a document up to `1.5`; never written since `1.6`. */
  readonly bytes?: string | undefined;
  /** The entry of the archive that holds the bytes, from `1.6`. */
  readonly entry?: string | undefined;
  /** How many bytes the entry holds, from `1.6`. */
  readonly size?: number | undefined;
  /** Their SHA-256, in hex, from `1.6`. */
  readonly sha256?: string | undefined;
}

/**
 * One file the notebook keeps, as the Knowledge context hands it over for an
 * export (#481): what it is, how large and its hash, and how to read its
 * bytes as a stream. `read` is called once, when the entry of the file is
 * written, so the bytes go from the store into the archive without being held.
 */
export interface ExportFile {
  readonly name: string;
  readonly description: string;
  readonly mimeType: string;
  readonly tags: readonly string[];
  readonly path: string;
  readonly size: number;
  readonly sha256: string;
  readonly read: () => Promise<AsyncIterable<Uint8Array>>;
}

/**
 * The entry of the archive the `n`th file of a document is written under
 * (RN-PRT-092), counting from 1: `files/{n}/{name}`. The number makes it
 * unique whatever the name becomes once made safe; the name is there so that
 * unzipping the archive gives each file under its own name. The import never
 * reads it as a path: it finds the entry by the exact name the document gives.
 */
export function fileEntryOf(n: number, name: string): string {
  const safe = name
    .normalize('NFC')
    // What no file system takes in a name, control characters included.
    // eslint-disable-next-line no-control-regex
    .replace(/[\u0000-\u001f\u007f\\/:*?"<>|]/g, '-')
    .trim()
    .slice(0, 200);
  return `files/${n}/${/^\.*$/.test(safe) ? 'file' : safe}`;
}

/**
 * One Table of the notebook (#366): its schema in JSON Schema, its key by
 * column name, and its rows by column name — or no rows, when the transfer
 * chose to carry the schema alone. No identifier travels, as none of a file
 * does: an import mints its own, and a note names a table by its name.
 */
export interface DocumentTable {
  readonly name: string;
  readonly description: string;
  readonly schema: Record<string, unknown>;
  readonly key: readonly string[] | null;
  readonly rows?: ReadonlyArray<Record<string, unknown>>;
}

/**
 * One Dashboard of the notebook (#368): its definition, each component naming
 * its table by name, which is what an import finds it by. No identifier
 * travels, and no data: a dashboard holds none.
 */
export interface DocumentDashboard {
  readonly name: string;
  readonly description: string;
  readonly definition: Record<string, unknown>;
}

/** The tables a dashboard draws from, by name. */
export function tablesOfDashboard(dashboard: DocumentDashboard): string[] {
  const components = (dashboard.definition['components'] ?? []) as Array<{
    source?: { table?: string | null };
  }>;
  return [
    ...new Set(components.flatMap((each) => (each.source?.table ? [each.source.table] : []))),
  ];
}

/**
 * The dashboards that can go (RN-PRT-072): those whose every table goes, with
 * its rows or with its schema alone. One that lost a table cannot be read
 * where it lands, so it stays behind.
 */
/** The names the system tables of every notebook keep for themselves (RN-KNW-094). */
const SYSTEM_TABLE_PREFIX = 'system-';

export function dashboardsCarried(
  dashboards: readonly DocumentDashboard[],
  tables: ReadonlyArray<{ readonly name: string }>,
): DocumentDashboard[] {
  const kept = new Set(tables.map((table) => table.name.normalize('NFC').toLowerCase()));
  return dashboards.filter((dashboard) => {
    // A component whose table is gone already names none, and cannot be read anywhere.
    const components = (dashboard.definition['components'] ?? []) as Array<{
      source?: { table?: string | null };
    }>;
    if (components.some((each) => each.source && !each.source.table)) return false;
    // A system table never travels and is always there: the notebook that
    // receives the notes has its own (#517, RN-KNW-094).
    return tablesOfDashboard(dashboard).every((name) => {
      const folded = name.normalize('NFC').toLowerCase();
      return kept.has(folded) || folded.startsWith(SYSTEM_TABLE_PREFIX);
    });
  });
}

/** What a transfer carries of one table, by name (RN-PRT-057). */
export interface TableChoice {
  readonly name: string;
  readonly rows: boolean;
}

export interface NotebookDocument {
  readonly documentVersion: string;
  readonly exportedAt: string;
  readonly notebook: {
    readonly name: string;
    readonly description: string;
    readonly guidance: string | null;
    /** How its notes are drawn and printed (#493), validated at the edge; absent before `1.7`. */
    readonly style?: DocumentStyle | undefined;
    /** Its agent profiles (#586); absent before `1.9`, and when it declares none. */
    readonly agentProfiles?: readonly DocumentAgentProfile[] | undefined;
    /** Its own tags (#601); absent before `1.10`, and when it carries none. */
    readonly tags?: readonly string[] | undefined;
  };
  readonly folders: ReadonlyArray<{
    readonly folderId: string;
    readonly parentFolderId: string | null;
    readonly name: string;
    readonly description: string;
    readonly position: string;
    readonly template: string | null;
    readonly lastNumber?: number;
    readonly noteOrder?: 'alphabetical';
  }>;
  readonly notes: ReadonlyArray<{
    readonly noteId: string;
    readonly folderId: string;
    readonly position: string;
    readonly createdAt: string;
    readonly updatedAt: string;
    /** Set only on an archived note, and absent up to `1.10` (#740). */
    readonly archived?: boolean | undefined;
    readonly body: string;
  }>;
  /** Absent unless the export was asked to carry it (RN-PRT-022). */
  readonly history?: DocumentHistory;
  /** Absent from every document written before `1.2` (RN-PRT-025). */
  readonly files?: readonly DocumentFile[];
  /** Absent from every document written before `1.3` (#366). */
  readonly tables?: readonly DocumentTable[];
  /** Absent from every document written before `1.3` (#368). */
  readonly dashboards?: readonly DocumentDashboard[];
  /** The model the notebook is declared as; absent from every document written before `1.4` (#397). */
  readonly model?: DocumentModel;
}

/**
 * The document of an export as a stream of its pieces (#728): what is small
 * whole, whole, and what grows with the notebook as something read while it
 * is written. The writer at the edge turns it into the text of the document,
 * piece by piece, validating each against the published schema (RN-PRT-011).
 */
export interface StreamedDocument {
  readonly documentVersion: string;
  readonly exportedAt: string;
  readonly notebook: NotebookDocument['notebook'];
  readonly folders: NotebookDocument['folders'];
  readonly notes: AsyncIterable<NotebookDocument['notes'][number]>;
  readonly history?:
    | {
        readonly entries: DocumentHistory['entries'];
        /** Each revision as its key and its body. */
        readonly revisions: AsyncIterable<readonly [string, string]>;
      }
    | undefined;
  readonly files?: readonly DocumentFile[] | undefined;
  /** Each table and its rows, read when the table is written; `null` is a table carried without rows. */
  readonly tables?:
    | ReadonlyArray<{
        readonly table: Omit<DocumentTable, 'rows'>;
        readonly rows: AsyncIterable<DocumentRow> | null;
      }>
    | undefined;
  readonly dashboards?: readonly DocumentDashboard[] | undefined;
  readonly model?: DocumentModel | undefined;
}

/** A notebook as a `1.4` version of a model froze it: a document with no model of its own. */
export type NotebookSnapshot = Omit<NotebookDocument, 'model'>;

/** What the Knowledge context hands over, with nothing computed. */
export interface ExportFolder {
  readonly folderId: string;
  readonly parentFolderId: string | null;
  readonly name: string;
  readonly description: string;
  readonly position: string;
  readonly templateContent: string | null;
  /** The last number the folder issued, or nothing when it issued none (RN-PRT-016). */
  readonly lastNumber?: number;
  /** How the folder orders its notes (RN-KNW-056). */
  readonly noteOrder: 'manual' | 'alphabetical';
}

export interface ExportNoteMeta {
  readonly noteId: string;
  readonly folderId: string;
  readonly position: string;
  readonly createdAt: string;
  readonly updatedAt: string;
  /** Set only on an archived note (#740). */
  readonly archived?: true | undefined;
}

export interface ExportNote extends ExportNoteMeta {
  readonly content: string;
}

/**
 * One note whose body is read when its line of the document is written
 * (#728): an export reads each body as it writes it, so the bodies of a
 * notebook are never held together.
 */
export interface LazyNote extends ExportNoteMeta {
  readonly read: () => Promise<string>;
}

/** One row of a table, by column name. */
export type DocumentRow = Readonly<Record<string, unknown>>;

/**
 * One table as the Knowledge context hands it over: with its rows, or with a
 * way to read them when the table is written (#728), so the rows of one table
 * at a time are held and never those of every table together.
 */
export type ExportTable = DocumentTable & {
  readonly readRows?: (() => Promise<readonly DocumentRow[]>) | undefined;
};

/**
 * The history as the Audit context hands it over for an export (#728): the
 * entries, and each revision they name with a way to read it when its line
 * of the document is written. A revision that cannot be read answers `null`,
 * and is left out as it always was.
 */
export interface LazyHistory {
  readonly entries: DocumentHistory['entries'];
  readonly revisionsToRead: ReadonlyArray<{
    readonly key: string;
    readonly read: () => Promise<string | null>;
  }>;
}

/** A history whose revisions were read, or one whose revisions are read as they are written. */
export type ExportHistory = DocumentHistory | LazyHistory;

/**
 * A notebook's style as the document carries it (#493): each setting by its
 * name and value, validated against the published schema at the edge.
 */
export type DocumentStyle = Readonly<Record<string, unknown>>;

/** An agent profile as a document carries it (#586): the whole of it, by name. */
export interface DocumentAgentProfile {
  readonly name: string;
  readonly description: string;
  readonly content: string;
}

/**
 * The notebook an export reads, with each body, row and revision read
 * already: what a whole document is built from.
 */
export type ExportInput = NotebookToExport<ExportNote, DocumentTable, DocumentHistory>;

/**
 * The notebook as the Knowledge context hands it over (#728): a body, the
 * rows of a table and a revision of the history may each be read already, or
 * read when the document is written. An export writes it as a stream; a
 * reader of the whole document reads it whole first (`materialized`).
 */
export type LoadedNotebook = NotebookToExport<ExportNote | LazyNote, ExportTable, ExportHistory>;

export interface NotebookToExport<
  Note extends ExportNoteMeta = ExportNote,
  Table extends DocumentTable = DocumentTable,
  History extends ExportHistory = DocumentHistory,
> {
  readonly notebookName: string;
  readonly notebookDescription: string;
  readonly guidance: string | null;
  /**
   * The agent profiles of the notebook (#586). They are the notebook's
   * context beside its Guidance, and a selection carries them with it.
   */
  readonly agentProfiles?: readonly DocumentAgentProfile[] | undefined;
  /** How its notes are drawn and printed (#493). */
  readonly style?: DocumentStyle | undefined;
  /** Its own tags (#601); a person's tags never travel. */
  readonly tags?: readonly string[] | undefined;
  readonly folders: ExportFolder[];
  readonly notes: Note[];
  /** What the trail says about this notebook, when it was asked for. */
  readonly history?: History | undefined;
  /**
   * The files the notebook keeps. They are outside the selection on purpose: a
   * file belongs to the notebook rather than to a folder, and an embed that
   * lands pending because the picture was left behind is a worse default than
   * a larger archive (RN-PRT-025).
   */
  readonly files?: readonly ExportFile[] | undefined;
  /** The tables of the notebook, each with its rows, or a way to read them (#366, #728). */
  readonly tables?: readonly Table[] | undefined;
  /** The dashboards of the notebook (#368). */
  readonly dashboards?: readonly DocumentDashboard[] | undefined;
}

/**
 * What an export carries, under a selection (RN-PRT-024).
 *
 * It is the same shape a selection takes on the way IN (RN-PRT-017), and for
 * the same reason: a folder that holds something chosen travels **as a path**
 * — its name and its description and nothing else of its own — so a note never
 * arrives without the folder it lives in, and a Template is only ever carried
 * on a folder that is carried.
 *
 * `null` is the whole notebook, which is what almost everyone wants.
 */
export function carried<I extends NotebookToExport<ExportNoteMeta, DocumentTable, ExportHistory>>(
  input: I,
  selection: {
    guidance: boolean;
    folders: readonly string[];
    templates: readonly string[];
    notes: readonly string[];
    /**
     * The files, **by name** and never by identifier: no identifier of a file
     * travels in a document, so a name is the only address the two sides
     * share (#176, RN-PRT-025). Absent is every file, which is what an
     * archive written before this carried.
     */
    files?: readonly string[] | undefined;
    /**
     * The tables, by name, each with or without its rows (RN-PRT-057). Absent
     * is every table with its rows; a table not named is left out.
     */
    tables?: readonly TableChoice[] | undefined;
    /** The dashboards, by name (#399). Absent is every dashboard whose tables go. */
    dashboards?: readonly string[] | undefined;
  } | null,
): I {
  if (!selection) return input;

  const parentOf = new Map(input.folders.map((folder) => [folder.folderId, folder.parentFolderId]));
  const carriedFolders = new Set<string>();
  const withAncestors = (folderId: string | null): void => {
    let at = folderId;
    while (at !== null && !carriedFolders.has(at)) {
      carriedFolders.add(at);
      at = parentOf.get(at) ?? null;
    }
  };

  for (const folderId of selection.folders) withAncestors(folderId);
  // A Template belongs to its folder, so choosing one carries that folder.
  for (const folderId of selection.templates) withAncestors(folderId);
  const notes = new Set(selection.notes);
  for (const note of input.notes) if (notes.has(note.noteId)) withAncestors(note.folderId);

  const templates = new Set(selection.templates.filter((id) => carriedFolders.has(id)));

  return {
    ...input,
    guidance: selection.guidance ? input.guidance : null,
    agentProfiles: selection.guidance ? input.agentProfiles : [],
    folders: input.folders
      .filter((folder) => carriedFolders.has(folder.folderId))
      .map((folder) =>
        templates.has(folder.folderId) ? folder : { ...folder, templateContent: null },
      ),
    notes: input.notes.filter((note) => notes.has(note.noteId)),
    /**
     * A file belongs to the notebook and not to a folder, so nothing above it
     * takes it out: it travels because it was chosen, and that is the whole
     * rule. Absent means every file.
     */
    ...(selection.files === undefined
      ? {}
      : { files: (input.files ?? []).filter((file) => selection.files?.includes(file.name)) }),
    ...(selection.tables === undefined
      ? {}
      : { tables: tablesChosen(input.tables ?? [], selection.tables) }),
    ...(selection.dashboards === undefined
      ? {}
      : { dashboards: dashboardsNamed(input.dashboards ?? [], selection.dashboards) }),
  };
}

/** The dashboards a choice names (#399), by name; the tables they draw from still decide whether they go. */
export function dashboardsNamed<T extends { readonly name: string }>(
  dashboards: readonly T[],
  names: readonly string[],
): T[] {
  const named = new Set(names.map((name) => name.normalize('NFC').toLowerCase()));
  return dashboards.filter((dashboard) => named.has(dashboard.name.normalize('NFC').toLowerCase()));
}

/**
 * The tables a transfer carries (RN-PRT-057): those it names, each with its
 * rows or with its schema alone. The choice is made at each transfer and
 * stored on nothing; what is stored is the archive.
 */
export function tablesChosen<
  T extends {
    readonly name: string;
    readonly rows?: unknown;
    readonly readRows?: unknown;
  },
>(tables: readonly T[], choices: readonly TableChoice[]): T[] {
  const wanted = new Map(
    choices.map((choice) => [choice.name.normalize('NFC').toLowerCase(), choice.rows]),
  );
  return tables.flatMap((table) => {
    const rows = wanted.get(table.name.normalize('NFC').toLowerCase());
    if (rows === undefined) return [];
    if (rows) return [table];
    // Its rows go, and so does any way of reading them.
    const { rows: _left, readRows: _unread, ...schema } = table;
    return [schema as T];
  });
}

/**
 * What an archive carries, as the filter of the history has to ask it
 * (RN-PRT-022, #161).
 *
 * An import already leaves out an entry about something the selection left out
 * (RN-PRT-023). An export used to carry the trail of the whole notebook
 * whatever was selected, so a partial archive arrived full of entries naming
 * folders and notes that were not in it — and, worse, carrying the BODY of
 * every revision those entries named, which is how a Guidance nobody asked for
 * travelled inside the history of an archive that had left it out.
 */
export interface CarriedSubjects {
  readonly guidance: boolean;
  readonly folders: ReadonlySet<string>;
  readonly templates: ReadonlySet<string>;
  readonly notes: ReadonlySet<string>;
}

/**
 * The notebook as its model shows and copies it: an archived note was set
 * aside in this notebook, and no notebook made from it starts with one
 * (RN-PRT-102). A link to it is pending there, as any note not carried is.
 */
export function withoutArchived<
  I extends NotebookToExport<ExportNoteMeta, DocumentTable, ExportHistory>,
>(input: I): I {
  return { ...input, notes: input.notes.filter((note) => !note.archived) };
}

/** What a document carries, read off the document itself and not the request. */
export function subjectsOf(
  input: NotebookToExport<ExportNoteMeta, DocumentTable, ExportHistory>,
): CarriedSubjects {
  return {
    guidance: input.guidance !== null,
    folders: new Set(input.folders.map((folder) => folder.folderId)),
    templates: new Set(
      input.folders
        .filter((folder) => folder.templateContent !== null)
        .map((folder) => folder.folderId),
    ),
    notes: new Set(input.notes.map((note) => note.noteId)),
  };
}

/**
 * The entries about the Guidance, which is content of the notebook, and about
 * its agent profiles, which travel with it (#586).
 */
const GUIDANCE_EVENTS: ReadonlySet<string> = new Set([
  'GuidanceUpdated',
  'GuidanceDeleted',
  'GuidancePurged',
  'AgentProfileUpdated',
  'AgentProfileDeleted',
  'AgentProfilePurged',
]);

/** The entries about a Template, which is content of its folder. */
const TEMPLATE_EVENTS: ReadonlySet<string> = new Set([
  'TemplateUpdated',
  'TemplateDeleted',
  'TemplatePurged',
]);

/**
 * Whether an entry of the trail belongs in the archive (RN-PRT-022).
 *
 * `null` is the whole notebook, which carries the trail whole — the entries
 * about notes that were DELETED included, since a deleted note travels nowhere
 * else (RN-PRT-006) and deleting the notebook takes its trail with it
 * (RN-AUD-011). That is the one place such an entry survives, so a selection
 * is what drops it and never the default.
 *
 * Under a selection, the subject of an entry is not enough: a `GuidanceUpdated`
 * is about the notebook and a `TemplateUpdated` is about a folder, so each is
 * asked against the thing it is really about.
 */
export function carriesEntry(
  entry: { readonly type: string; readonly subject: string; readonly subjectId: string },
  carried: CarriedSubjects | null,
): boolean {
  if (carried === null) return true;
  if (entry.subject === 'NOTE') return carried.notes.has(entry.subjectId);
  if (entry.subject === 'FOLDER') {
    if (!carried.folders.has(entry.subjectId)) return false;
    return TEMPLATE_EVENTS.has(entry.type) ? carried.templates.has(entry.subjectId) : true;
  }
  if (entry.subject === 'NOTEBOOK') {
    // The life of the notebook always travels: it is what an import reads the
    // old identifier of the notebook off, so that it can re-key the rest.
    return GUIDANCE_EVENTS.has(entry.type) ? carried.guidance : true;
  }
  return false;
}

/** The notebook as the document describes it: its name, its Guidance, its style, tags and profiles. */
function notebookOf(input: LoadedNotebook): NotebookDocument['notebook'] {
  return {
    name: input.notebookName,
    description: input.notebookDescription,
    guidance: input.guidance,
    ...(input.style ? { style: input.style } : {}),
    ...(input.tags && input.tags.length > 0 ? { tags: [...input.tags] } : {}),
    ...(input.agentProfiles && input.agentProfiles.length > 0
      ? { agentProfiles: input.agentProfiles.map((profile) => ({ ...profile })) }
      : {}),
  };
}

function foldersOf(input: LoadedNotebook): NotebookDocument['folders'] {
  return input.folders.map((folder) => ({
    folderId: folder.folderId,
    parentFolderId: folder.parentFolderId,
    name: folder.name,
    description: folder.description,
    position: folder.position,
    template: folder.templateContent,
    ...(folder.lastNumber ? { lastNumber: folder.lastNumber } : {}),
    // Only where it is not the default, as `lastNumber` is said only where
    // the folder issued one: a reader that knows nothing of it reads the
    // document it always read.
    ...(folder.noteOrder === 'alphabetical' ? { noteOrder: 'alphabetical' as const } : {}),
  }));
}

/** A note as the document carries it, its body byte for byte. */
function documentNoteOf(note: ExportNoteMeta, body: string): NotebookDocument['notes'][number] {
  return {
    noteId: note.noteId,
    folderId: note.folderId,
    position: note.position,
    createdAt: note.createdAt,
    updatedAt: note.updatedAt,
    ...(note.archived ? { archived: true } : {}),
    // Byte for byte. Nothing here reads it and nothing here rewrites it.
    body,
  };
}

/**
 * The files, whenever the notebook keeps any (RN-PRT-025): what each one is
 * and the entry its bytes are written under, never the bytes themselves
 * (RN-PRT-092).
 */
function filesOf(input: LoadedNotebook): DocumentFile[] {
  return (input.files ?? []).map((file, index): DocumentFile => ({
    name: file.name,
    description: file.description,
    mimeType: file.mimeType,
    tags: file.tags,
    path: file.path,
    entry: fileEntryOf(index + 1, file.name),
    size: file.size,
    sha256: file.sha256,
  }));
}

/** Whether a history still has revisions to read. */
function isLazy(history: ExportHistory): history is LazyHistory {
  return 'revisionsToRead' in history;
}

/**
 * How many bodies, revisions or tables are read from the store at once while
 * a document is written (#728): enough that the latency of the store is not
 * paid one read at a time, few enough that what is held is a handful of
 * pieces and never the notebook.
 */
export const READ_AHEAD = 24;

/**
 * The results of `read` over `items`, in their order, with up to `limit`
 * reads in flight: each is handed over as soon as it and every one before it
 * arrived. A reader that stops early leaves the reads already started to end
 * on their own, their failures ignored.
 */
export async function* readAhead<T, U>(
  items: readonly T[],
  limit: number,
  read: (item: T) => Promise<U>,
): AsyncGenerator<U> {
  const inFlight: Array<Promise<U>> = [];
  let next = 0;
  const start = (): void => {
    const item = items[next++] as T;
    const reading = read(item);
    // A read nobody waits for any more must not end as an unhandled rejection.
    reading.catch(() => undefined);
    inFlight.push(reading);
  };
  while (next < items.length && inFlight.length < limit) start();
  while (inFlight.length > 0) {
    const value = await (inFlight.shift() as Promise<U>);
    if (next < items.length) start();
    yield value;
  }
}

/**
 * Notes in the order a person reads them: by their position, and in the
 * order the notebook listed them where two say the same (#728). An import
 * writes the notes of a folder in this order, so a document written in it is
 * read straight through.
 */
export function byPositionStable<T extends { readonly position: string }>(
  items: readonly T[],
): T[] {
  return [...items].sort((a, b) =>
    a.position < b.position ? -1 : a.position > b.position ? 1 : 0,
  );
}

/**
 * The document of an export as a stream of its pieces (#728): what is small
 * whole — the notebook, its folders, its files, dashboards and model, the
 * entries of its history — and what grows with the notebook — the bodies of
 * its notes, the revisions of its history, the rows of its tables — read
 * from the store as each line of the document is written, a few at a time.
 *
 * The notes are written in the order a person reads them, the order an import
 * writes them in (`byPositionStable`). `report` is told as each body is read.
 */
export function buildStreamedDocument(
  input: LoadedNotebook,
  now: string,
  model: DocumentModel | null = null,
  report?: ((readNotes: number, totalNotes: number) => void) | undefined,
): StreamedDocument {
  const notes = byPositionStable(input.notes);
  const history = input.history;
  const tables = input.tables ?? [];
  const dashboards = dashboardsCarried(input.dashboards ?? [], tables);
  return {
    documentVersion: NOTEBOOK_DOCUMENT_VERSION,
    exportedAt: now,
    notebook: notebookOf(input),
    folders: foldersOf(input),
    notes: (async function* () {
      let read = 0;
      for await (const note of readAhead(notes, READ_AHEAD, async (each) => {
        const body = 'content' in each ? each.content : await each.read();
        read += 1;
        report?.(read, notes.length);
        return documentNoteOf(each, body);
      })) {
        yield note;
      }
    })(),
    ...(history
      ? {
          history: {
            entries: history.entries,
            revisions: (async function* () {
              if (!isLazy(history)) {
                yield* Object.entries(history.revisions);
                return;
              }
              for await (const [key, body] of readAhead(
                history.revisionsToRead,
                READ_AHEAD,
                async (each) => [each.key, await each.read()] as const,
              )) {
                if (body !== null) yield [key, body] as const;
              }
            })(),
          },
        }
      : {}),
    ...(input.files && input.files.length > 0 ? { files: filesOf(input) } : {}),
    ...(tables.length > 0
      ? {
          tables: tables.map((table) => {
            const { rows, readRows, ...header } = table;
            return {
              table: header,
              rows:
                rows !== undefined
                  ? (async function* () {
                      yield* rows;
                    })()
                  : readRows
                    ? (async function* () {
                        yield* await readRows();
                      })()
                    : null,
            };
          }),
        }
      : {}),
    ...(dashboards.length > 0 ? { dashboards } : {}),
    ...(model ? { model } : {}),
  };
}

/**
 * The same notebook with every body, row and revision read (#728): what a
 * reader of the whole document needs, as reading a model does. An export
 * never asks for it.
 */
export async function materialized(input: LoadedNotebook): Promise<ExportInput> {
  const notes: ExportNote[] = [];
  for await (const note of readAhead(input.notes, READ_AHEAD, async (each) =>
    'content' in each ? each : { ...metaOf(each), content: await each.read() },
  )) {
    notes.push(note);
  }
  const tables: DocumentTable[] = [];
  for (const table of input.tables ?? []) {
    const { readRows, ...rest } = table;
    tables.push(readRows && rest.rows === undefined ? { ...rest, rows: await readRows() } : rest);
  }
  let history: DocumentHistory | undefined;
  if (input.history && isLazy(input.history)) {
    const revisions: Record<string, string> = {};
    for await (const [key, body] of readAhead(
      input.history.revisionsToRead,
      READ_AHEAD,
      async (each) => [each.key, await each.read()] as const,
    )) {
      if (body !== null) revisions[key] = body;
    }
    history = { entries: input.history.entries, revisions };
  } else {
    history = input.history;
  }
  const { history: _history, tables: _tables, notes: _notes, ...rest } = input;
  return {
    ...rest,
    notes,
    ...(input.tables ? { tables } : {}),
    ...(history ? { history } : {}),
  };
}

function metaOf(note: ExportNoteMeta): ExportNoteMeta {
  return {
    noteId: note.noteId,
    folderId: note.folderId,
    position: note.position,
    createdAt: note.createdAt,
    updatedAt: note.updatedAt,
    ...(note.archived ? { archived: true as const } : {}),
  };
}

/**
 * The whole document at once, as one object: what reading a model, a test and
 * a serializer of the whole document read. Every body, row and revision must
 * have been read (`materialized`): an export writes the document as a stream
 * instead (`buildStreamedDocument`).
 */
export function buildNotebookDocument(
  input: ExportInput,
  now: string,
  /** The model the notebook is declared as, when it is one and the export carries it (#397). */
  model: DocumentModel | null = null,
): NotebookDocument {
  const tables = input.tables ?? [];
  return {
    documentVersion: NOTEBOOK_DOCUMENT_VERSION,
    exportedAt: now,
    notebook: notebookOf(input),
    folders: foldersOf(input),
    notes: input.notes.map((note) => documentNoteOf(note, note.content)),
    // Absent unless it was asked for: a document without history is a `1.0`
    // document in every way that matters (RN-PRT-022).
    ...(input.history ? { history: input.history } : {}),
    ...(input.files && input.files.length > 0 ? { files: filesOf(input) } : {}),
    // And the tables, whenever it has any (#366).
    ...(tables.length > 0 ? { tables } : {}),
    // And the dashboards whose tables travel with them (#368).
    ...(() => {
      const dashboards = dashboardsCarried(input.dashboards ?? [], tables);
      return dashboards.length > 0 ? { dashboards } : {};
    })(),
    // And the model, whenever the notebook is declared as one (#397).
    ...(model ? { model } : {}),
  };
}

/** The name the archive is saved as, safe on every file system. */
export function archiveNameOf(notebookName: string): string {
  const safe = notebookName.replace(/[\\/:*?"<>|]/g, '-').trim();
  return `${safe.length > 0 ? safe : 'notebook'}.notebook`;
}
