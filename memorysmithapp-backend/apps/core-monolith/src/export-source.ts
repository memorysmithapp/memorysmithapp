/**
 * What the Knowledge context hands over for an export. It lives HERE, in the
 * composition root, for the same reason the note catalogue does: the notebook and
 * its notes belong to Knowledge, and having Portability query them directly
 * would invert the one-way arrow between the contexts.
 *
 * Deleted notes never reach here: `listByNotebook` already leaves them out, which
 * is what RN-PRT-006 asks for.
 */

import { NotebookId } from '@memorysmithapp/kernel';
import type {
  ContentSlotRepository,
  ContentStore,
  FileRepository,
  FileStore,
  FolderNumbers,
  NoteRepository,
  NotebookRepository,
  TableRepository,
  DashboardRepository,
} from '@memorysmithapp/svc-knowledge/domain';
import {
  isSystemTable,
  NotebookStyle,
  presentCell,
  presentDefinition,
  tableSchema,
} from '@memorysmithapp/svc-knowledge/domain';
import type { ExportSource } from '@memorysmithapp/svc-portability/application';
import type { LoadedNotebook } from '@memorysmithapp/svc-portability/domain';

/**
 * How many blobs are read from the object store at once. One at a time makes
 * a six-hundred-note notebook take longer than the request is allowed to live;
 * all at once opens six hundred sockets and gets throttled. This is the middle.
 */
const READ_CONCURRENCY = 24;

async function mapWithConcurrency<T, U>(
  items: T[],
  limit: number,
  map: (item: T) => Promise<U>,
): Promise<U[]> {
  const results: U[] = new Array<U>(items.length);
  let next = 0;

  const workers = Array.from({ length: Math.min(limit, items.length) }, async () => {
    for (let index = next++; index < items.length; index = next++) {
      results[index] = await map(items[index] as T);
    }
  });

  await Promise.all(workers);
  return results;
}

interface KnowledgeSide {
  readonly notebooks: NotebookRepository;
  readonly notes: NoteRepository;
  /** The Guidance and the Templates, each an aggregate of its own. */
  readonly slots: ContentSlotRepository;
  readonly content: ContentStore;
  /** The last number each folder issued, which the export carries (RN-PRT-016). */
  readonly numbers: FolderNumbers;
  /** The files the notebook keeps, which travel with it (RN-PRT-025). */
  readonly files: FileRepository;
  readonly fileStore: FileStore;
  /** The tables of the notebook and their rows, which travel with it (#366). */
  readonly tables: TableRepository;
  /** Its dashboards, each naming its tables by name, which travel beside them (#368). */
  readonly dashboards: DashboardRepository;
}

export class KnowledgeExportSource implements ExportSource {
  constructor(private readonly knowledge: KnowledgeSide) {}

  /**
   * What the notebook is and where every part of it is, without reading a
   * body or a row (#728): the export reads each as it writes its line, and
   * says how far it got as it does (RN-PRT-019), so the bodies of a notebook
   * are never held together.
   */
  async load(notebookId: string): Promise<LoadedNotebook | null> {
    const parsed = NotebookId.create(notebookId);
    if (!parsed.ok) return null;

    const notebook = await this.knowledge.notebooks.findById(parsed.value);
    // A notebook of another subscription never even reaches here: the key the
    // repository builds carries the subscription of the token (RN-SUB-004).
    if (!notebook) return null;

    const folders = notebook.folders.all();
    const notes = await this.knowledge.notes.listByNotebook(parsed.value);

    // Every Template of the notebook in one Query, rather than one read per
    // folder: they live in the same partition (RN-KNW-044).
    const templateOf = new Map(
      (await this.knowledge.slots.listTemplates(parsed.value)).map((template) => [
        template.folderId.value,
        template.ref,
      ]),
    );
    const guidanceSlot = await this.knowledge.slots.findGuidance(parsed.value);
    // Its agent profiles, each read whole (#586).
    const profileSlots = await this.knowledge.slots.listAgentProfiles(parsed.value);
    const agentProfiles = await Promise.all(
      profileSlots.map(async (profile) => ({
        name: profile.name,
        description: profile.description,
        content: await this.knowledge.content.read(profile.ref),
      })),
    );
    const lastNumbers = await this.knowledge.numbers.lastIssued(parsed.value);
    const kept = await this.knowledge.files.list(parsed.value);
    const listed = await this.knowledge.tables.list(parsed.value);
    // The system table travels as nothing: the notebook that receives the
    // notes has its own, built from them, and a dashboard drawn from it names
    // it as any other table (#517).
    const tables = listed.filter((table) => !isSystemTable(table));
    const dashboards = await this.knowledge.dashboards.list(parsed.value);
    const shapes = listed.map((table) => ({
      tableId: table.id.value,
      name: table.name,
      columns: table.columns,
    }));
    const [guidance, templates] = await Promise.all([
      guidanceSlot ? this.knowledge.content.read(guidanceSlot.ref) : Promise.resolve(null),
      mapWithConcurrency(folders, READ_CONCURRENCY, async (folder) => {
        const ref = templateOf.get(folder.id.value);
        return ref ? this.knowledge.content.read(ref) : null;
      }),
    ]);

    return {
      notebookName: notebook.name.value,
      notebookDescription: notebook.description.value,
      guidance,
      ...(agentProfiles.length > 0 ? { agentProfiles } : {}),
      // Its own tags (#601); the exporter's personal ones are theirs, and stay.
      ...(notebook.tags.length > 0 ? { tags: [...notebook.tags] } : {}),
      // Only a style that differs from the default is carried (#493).
      ...(NotebookStyle.same(notebook.style, NotebookStyle.DEFAULT)
        ? {}
        : { style: { ...notebook.style } }),
      folders: folders.map((folder, index) => ({
        folderId: folder.id.value,
        parentFolderId: folder.parentFolderId?.value ?? null,
        name: folder.name.value,
        description: folder.description.value,
        position: folder.position.value,
        noteOrder: folder.noteOrder,
        templateContent: templates[index] ?? null,
        ...(lastNumbers.get(folder.id.value)
          ? { lastNumber: lastNumbers.get(folder.id.value) as number }
          : {}),
      })),
      // Nothing derived travels: no name and no slug, because the name is
      // read from the body wherever it is needed (RN-PRT-010). Each body is
      // read when its line of the document is written (#728).
      notes: notes.map((note) => ({
        noteId: note.id.value,
        folderId: note.folderId.value,
        position: note.position.value,
        createdAt: note.createdBy.at.toISOString(),
        updatedAt: note.updatedBy.at.toISOString(),
        ...(note.isArchived ? { archived: true as const } : {}),
        read: () => this.knowledge.content.read(note.bodyRef),
      })),
      /**
       * The files, with no identifier of their own: an import mints one, and
       * nothing addresses a file by id. A note reaches one by NAME, which is
       * what makes the `![[name]]` of an imported note find its picture.
       *
       * No byte is read here (#481): the archive opens each file as a stream
       * when it writes its entry, because an archive whose pictures live
       * somewhere else is not an archive (RN-PRT-025), and one that held them
       * all in memory stopped at the memory of the worker (RN-PRT-093). A
       * model read whole never opens one (#431).
       */
      files: kept.map((file) => ({
        name: file.name,
        description: file.description,
        mimeType: file.mimeType,
        tags: [...file.tags],
        path: file.path,
        size: file.contentRef.bytes,
        sha256: file.contentRef.sha256,
        read: () => this.knowledge.fileStore.stream(file.contentRef),
      })),
      /**
       * The tables, as JSON Schema and rows by column name, in the order they
       * were inserted: what an agent wrote is what an import writes back, and
       * no identifier travels (#366). The rows of a table are read when the
       * table is written, one table at a time (#728).
       */
      tables: tables.map((table) => ({
        name: table.name,
        description: table.description,
        schema: tableSchema(table.columns),
        key: table.keyNames,
        readRows: async () =>
          (await this.knowledge.tables.rows(table)).map((row) =>
            Object.fromEntries(
              table.columns
                .filter((column) => row.values[column.id] !== undefined)
                .map((column) => [
                  column.name,
                  presentCell(column, row.values[column.id] as never),
                ]),
            ),
          ),
      })),
      dashboards: dashboards.map((dashboard) => ({
        name: dashboard.name,
        description: dashboard.description,
        definition: presentDefinition(dashboard.definition, shapes),
      })),
    };
  }
}
