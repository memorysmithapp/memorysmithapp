/**
 * Key builders for mv-knowledge.
 *
 * EVERY key starts with the subscription, and the builder accepts only a
 * SubscriptionId value object, which can only be produced from a verified
 * token claim. That is what turns "we always scope by subscription" from a
 * code-review rule into a compiler rule (INV-01, PE2).
 *
 * The lexicographic order of the sort keys is CHOSEN, not accidental:
 * FSTAT#, FTPL#, GUIDANCE and LIMIT# fall between FOLDER# and META, so the
 * whole aggregate, the counters, the two kinds of Content Slot AND the role
 * ceilings come back in a single Query over a single partition. EVENT# sorts
 * before that range; NOTE#, SEEN#, SEQ# and SLUG# sort after it.
 */

import {
  sha256Hex,
  type FileId,
  type FolderId,
  type NoteId,
  type Position,
  type SubscriptionId,
  type NotebookId,
  type TableId,
} from '@memorysmithapp/kernel';

/** The sort key of the notebook item itself. */
export const META = 'META';
/** Lower bound of the single-Query range that loads the whole aggregate. */
export const AGGREGATE_RANGE_START = 'FOLDER#';
/** Upper bound: META itself, inclusive. */
export const AGGREGATE_RANGE_END = META;
/** The sort key prefix of the agent profiles of a notebook (#586). */
export const AGENT_PROFILE_PREFIX = 'PROFILE#';
/** The sort key prefix of the counters of one notebook, in `S#{s}#NOTEBOOKS`. */
export const NOTEBOOK_USAGE_PREFIX = 'NBUSAGE#';

export class KnowledgeKeys {
  constructor(private readonly subscriptionId: SubscriptionId) {}

  /** Every item of a notebook lives in this one partition. */
  notebook(notebookId: NotebookId): string {
    return `S#${this.subscriptionId.value}#NOTEBOOK#${notebookId.value}`;
  }

  /**
   * A file of the notebook (#166). `FILE#` sorts BEFORE `FOLDER#`, which is
   * the lower bound of the Query that loads the aggregate, so the files of a
   * notebook are never read by anything that reads its tree.
   */
  file(fileId: FileId): string {
    return `FILE#${fileId.value}`;
  }

  /**
   * The name a live file of the notebook holds (RN-KNW-049). It carries the
   * HASH of the name for the reason the guard of a note name does: a name has
   * no length limit and a sort key holds 1,024 bytes. `FNAME#` also sorts
   * before `FOLDER#`.
   */
  fileNameGuard(name: string): string {
    return `FNAME#${sha256Hex(name.normalize('NFC'))}`;
  }

  /**
   * A Table of the notebook (#366): its schema, in the notebook's partition.
   * `TABLE#` and `TNAME#` sort after `META`, outside the range that loads the
   * tree, so a notebook with tables loads as fast as one with none.
   */
  table(tableId: TableId | string): string {
    return `TABLE#${typeof tableId === 'string' ? tableId : tableId.value}`;
  }

  /** The name a live table holds, compared regardless of case (RN-KNW-066). */
  tableNameGuard(name: string): string {
    return `TNAME#${sha256Hex(name.normalize('NFC').toLowerCase())}`;
  }

  /**
   * The rows of a table live in a partition of their own, so writing a row
   * never contends with a write of the notebook, and reading a table reads
   * its rows and nothing else.
   */
  tableRows(tableId: TableId | string): string {
    return `S#${this.subscriptionId.value}#TABLE#${typeof tableId === 'string' ? tableId : tableId.value}`;
  }

  /**
   * A row, under the generation of rows it belongs to. An alteration that
   * rewrites the rows writes the next generation beside this one and moves the
   * table to it in one write, so the generation is part of the key.
   */
  row(generation: number, rowId: string): string {
    return `${this.rowsOf(generation)}${rowId}`;
  }

  rowsOf(generation: number): string {
    return `ROW#${String(generation).padStart(6, '0')}#`;
  }

  /**
   * A Dashboard of the notebook (#368) and the guard of its name, after `META`
   * like a table, so the tree never reads them.
   */
  /**
   * The Work sessions of the subscription (#577), in a partition of their own:
   * each session under `SESSION#`, and under `NOTEBOOK#{v}#SESSION#` a pointer
   * from every notebook it touches, so a notebook lists its sessions with one
   * Query and a session of a notebook another subscription holds stays here.
   */
  /**
   * The personal tags of one person (#601), in a partition of their own in
   * the person's subscription: one item per notebook they tagged, under
   * `NOTEBOOK#{v}`, and one per model of the community they tagged, under
   * `MODEL#{publicId}` (#653), so each listing is one Query on its prefix.
   */
  personalTags(userId: string): string {
    return `S#${this.subscriptionId.value}#PTAGS#${userId}`;
  }

  personalTagsOf(notebookId: string): string {
    return `NOTEBOOK#${notebookId}`;
  }

  personalTagsOfModel(publicId: string): string {
    return `MODEL#${publicId}`;
  }

  work(): string {
    return `S#${this.subscriptionId.value}#WORK`;
  }

  workSession(sessionId: string): string {
    return `SESSION#${sessionId}`;
  }

  workPointer(notebookId: string, sessionId: string): string {
    return `NOTEBOOK#${notebookId}#SESSION#${sessionId}`;
  }

  dashboard(dashboardId: { value: string } | string): string {
    return `DASH#${typeof dashboardId === 'string' ? dashboardId : dashboardId.value}`;
  }

  dashboardNameGuard(name: string): string {
    return `DNAME#${sha256Hex(name.normalize('NFC').toLowerCase())}`;
  }

  /** What the relay counted of a table, in the partition of its rows (ADR-010). */
  tableStat(): string {
    return 'TSTAT';
  }

  folder(folderId: FolderId): string {
    return `FOLDER#${folderId.value}`;
  }

  /** Note counter of one folder, maintained by the outbox relay. */
  folderStat(folderId: FolderId): string {
    return `FSTAT#${folderId.value}`;
  }

  /** Note counter of the whole notebook, projected into GSI1 as NBSTAT#. */
  notebookStat(): string {
    return 'FSTAT';
  }

  /**
   * The Template of a folder, one item and therefore at most one Template
   * (RN-KNW-044). It deliberately does NOT start with `FOLDER#`: the tree
   * loader reads every key that does as a folder, and this is not one. It
   * still falls inside the aggregate range, so the tree learns which folders
   * carry a Template without a second query.
   */
  template(folderId: FolderId): string {
    return `FTPL#${folderId.value}`;
  }

  /** The Guidance of the notebook: one notebook, one key, at most one item. */
  guidance(): string {
    return 'GUIDANCE';
  }

  /**
   * An agent profile of the notebook (#586, RN-KNW-105), keyed by its name in
   * lower case, so two profiles never share one whatever their case. It sorts
   * after `META`, outside the range that loads the aggregate: the tree never
   * reads the profiles, and a Query on the prefix lists them.
   */
  agentProfile(name: string): string {
    return `${AGENT_PROFILE_PREFIX}${name.trim().toLowerCase()}`;
  }

  limit(userId: string): string {
    return `LIMIT#${userId}`;
  }

  note(noteId: NoteId): string {
    return `NOTE#${noteId.value}`;
  }

  /**
   * The name a live note of a folder holds (RN-KNW-037, RN-KNW-042). The key
   * carries the HASH of the name and not the name: a name has no length limit
   * (RN-KNW-035) and a sort key holds 1,024 bytes. It sorts after `META`, so
   * the Query that loads the tree never reads it.
   */
  noteNameGuard(folderId: FolderId, name: string): string {
    return `NAME#${folderId.value}#${sha256Hex(name)}`;
  }

  /**
   * The counter of the numbers a folder issues (RN-KNW-043). It sorts after
   * `META`, outside the range that loads the aggregate, so loading a notebook
   * reads exactly what it read before the counter existed.
   */
  folderNumbers(folderId: FolderId): string {
    return `SEQ#${folderId.value}`;
  }

  /** I1 in the database: unique among siblings (RN-KNW-002). */
  folderSlugGuard(parentFolderId: FolderId | null, slug: string): string {
    return `SLUG#${parentFolderId?.value ?? 'ROOT'}#${slug}`;
  }

  /** Outbox item; the ULID orders publication by generation time. */
  event(eventId: string): string {
    return `EVENT#${eventId}`;
  }

  /** Dedup marker that makes a counter update exactly-once (ADR-010). */
  seen(eventId: string): string {
    return `SEEN#${eventId}`;
  }

  // ---- GSI1: notebooks of the subscription, already carrying the count --------

  /**
   * One partition per subscription, which is what listing notebooks asks for now
   * that nothing sits between the subscription and the notebook. It doubles as
   * the table partition of the slug guard below: same string, different table
   * attribute, and both start with the subscription (INV-01).
   */
  subscriptionNotebooks(): string {
    return `S#${this.subscriptionId.value}#NOTEBOOKS`;
  }

  gsi1Notebook(notebookId: NotebookId): string {
    return `NOTEBOOK#${notebookId.value}`;
  }

  gsi1NotebookStat(notebookId: NotebookId): string {
    return `NBSTAT#${notebookId.value}`;
  }

  /**
   * The Guidance item, projected into GSI1 so that LISTING the notebooks
   * answers which of them have one. The listing reads one partition of the
   * index and never loads a notebook, so without this entry the flag would be
   * a guess.
   */
  gsi1NotebookGuidance(notebookId: NotebookId): string {
    return `NBGUID#${notebookId.value}`;
  }

  /**
   * Stored bytes of the whole subscription, maintained by the outbox relay
   * (RN-SUB-021). It lives in the subscription's partition and not in a
   * notebook's, because a plan limits the subscription, and a notebook waiting
   * for the purge is still holding what it holds.
   */
  storageUsage(): string {
    return 'USAGE';
  }

  /**
   * What one notebook holds, as counters (#197, RN-SUB-024): bytes, notes,
   * folders and files, kept by the relay beside `USAGE`. It lives in the
   * subscription's partition and not in the notebook's, for two reasons: the
   * answer that lists every notebook reads them with ONE Query, and a counter
   * in the notebook's partition would be what a note transaction contends with
   * (INV-10). It goes when the purge of its notebook ends.
   */
  notebookUsage(notebookId: NotebookId | string): string {
    return `${NOTEBOOK_USAGE_PREFIX}${typeof notebookId === 'string' ? notebookId : notebookId.value}`;
  }

  /**
   * Unique WITHIN THE SUBSCRIPTION (RN-KNW-032). It lives in the notebooks
   * partition of the TABLE, not in GSI1, because a transaction cannot condition
   * on an index: the guard has to be an item the write can lock against.
   */
  notebookSlugGuard(slug: string): string {
    return `NBSLUG#${slug}`;
  }

  // ---- GSI2: notes of a folder, in the defined order -----------------------

  folderPartition(folderId: FolderId): string {
    return `S#${this.subscriptionId.value}#FOLDER#${folderId.value}`;
  }

  /**
   * Sparse on purpose: these attributes only exist while deletedAt does not,
   * so a deleted note leaves every listing without a filter anywhere (INV-08).
   */
  gsi2Note(position: Position, noteId: NoteId): string {
    return `NOTE#${position.value}#${noteId.value}`;
  }
}
