/**
 * The purge: what a deletion left behind stops existing (INV-08, RN-KNW-047).
 *
 * Deleting is one write on the unit deleted, and everything under it becomes
 * invalid in the same instant without being written (RN-KNW-046). Invalid is a
 * transitory state by design: this worker is what ends it. It reads a deletion
 * event off a queue, walks what that deletion invalidated, and for each unit
 * destroys **every revision of its content first and its item second**.
 *
 * That order is chosen. A retry after a failure between the two finds the item
 * and does the work again; the reverse order would leave bytes nothing in any
 * table can name, which is the one outcome nothing later could repair. And an
 * item whose content is gone is already invalid, so the window between the two
 * writes shows nobody anything.
 *
 * **The subscription comes from the envelope of the event**, which is the case
 * INV-02 makes for a consumer of the outbox: the worker serves no request, so
 * there is no claim to take it from, and the envelope is the only thing that
 * carries it. The authorship comes from the deletion event, so the trail
 * records the purge under whoever asked for it (INV-07, RN-AUD-010).
 *
 * Delivery is at least once and a second pass changes nothing: destroying a
 * revision that is gone destroys nothing, and deleting an item that is gone
 * deletes nothing.
 */

import {
  type Authorship,
  ContentId,
  type ContentRef,
  createEvent,
  type DomainEvent,
  type DomainEventType,
  type EventSubject,
  Instant,
  sha256Hex,
  SubscriptionId,
} from '@memorysmithapp/kernel';
import {
  BatchWriteCommand,
  GetCommand,
  QueryCommand,
  TransactWriteCommand,
  type DynamoDBDocumentClient,
} from '@aws-sdk/lib-dynamodb';
import type { ContentPurger } from '../outbound/s3/S3ContentPurger.js';
import {
  outboxItem,
  parseAuthorship,
  parseContentRef,
  type Item,
} from '../outbound/dynamodb/items.js';

export interface PurgeDependencies {
  readonly db: DynamoDBDocumentClient;
  readonly tableName: string;
  /** Built per subscription, from the envelope, like every repository (PE2). */
  readonly purgerFor: (subscriptionId: SubscriptionId) => ContentPurger;
  /**
   * Closes the trail of a notebook this purge destroyed (RN-AUD-011). It is a
   * port of its own for the same reason destroying a revision is one (INV-08):
   * this worker is the ONE principal in the system that removes an entry, and
   * a capability that lives in one place is one nothing else reaches by
   * accident. What is behind it belongs to Audit, and this context never names
   * it — it is handed a function by the composition root.
   */
  readonly closeTrailOf: (subscriptionId: SubscriptionId, notebookId: string) => Promise<void>;
}

/**
 * How many units one invocation takes before handing the rest to a new
 * message. A notebook of two thousand notes is four thousand writes, which is
 * more than one Lambda should hold open; the continuation costs one message.
 */
export const UNITS_PER_RUN = 200;

/** What the worker answers, so the handler knows whether to continue. */
export interface PurgeOutcome {
  /** Units destroyed in this pass: notes, Templates, Guidances, files. */
  readonly purged: number;
  /** False when a new message has to carry on where this one stopped. */
  readonly done: boolean;
}

/** The envelope as the worker reads it, narrowed to what it uses. */
export interface DeletionEnvelope {
  readonly type: string;
  readonly subscriptionId: string;
  readonly authorship: unknown;
  readonly contentRef: unknown;
  readonly payload: Record<string, unknown>;
}

export class ContentPurge {
  constructor(private readonly deps: PurgeDependencies) {}

  async run(envelope: DeletionEnvelope): Promise<PurgeOutcome> {
    const subscriptionId = SubscriptionId.fromClaim(envelope.subscriptionId);
    if (!subscriptionId.ok) return { purged: 0, done: true };

    /**
     * Bytes of a file that no item names (#377): a keep that failed after its
     * bytes were written. There is no item to delete, no notebook it belongs
     * to and nothing in the trail to close, so only its revisions go; the
     * job that found them chose only what is older than a keep in flight.
     */
    if (envelope.type === 'FileUnnamed') {
      const contentId = ContentId.create(String(envelope.payload['contentId'] ?? ''));
      if (!contentId.ok) return { purged: 0, done: true };
      await this.deps.purgerFor(subscriptionId.value).purge(contentId.value, 'file');
      return { purged: 1, done: true };
    }

    const context: Context = {
      subscriptionId: subscriptionId.value,
      by: parseAuthorship(envelope.authorship),
      purger: this.deps.purgerFor(subscriptionId.value),
      notebookId: String(envelope.payload['notebookId'] ?? ''),
      budget: UNITS_PER_RUN,
      purged: 0,
    };
    if (!context.notebookId) return { purged: 0, done: true };

    switch (envelope.type) {
      case 'NoteDeleted':
        // One note, read by its key: walking the partition to find it would
        // make deleting a note cost a scan of the notebook.
        await this.purgeOneNote(context, String(envelope.payload['noteId'] ?? ''));
        break;

      case 'GuidanceDeleted':
      case 'TemplateDeleted':
      case 'AgentProfileDeleted':
        // Its item went at the deletion (RN-KNW-044), so what is left of it is
        // the content, named by the reference the event carries. The bytes
        // left the count then, so this event declares none.
        await this.purgeOrphanContent(context, envelope);
        break;

      /**
       * A file of the notebook (#166, RN-KNW-051). Its item stays at the
       * deletion as a tombstone, so nothing answers it while the bytes are
       * still there; here both go, bytes first and item second, which is the
       * order everything in this worker takes.
       */
      case 'FileDeleted':
        await this.purgeOneFile(context, envelope);
        break;

      /**
       * A table deleted on its own (#366). Its item stays at the deletion as a
       * tombstone, so nothing answers it while its rows are still there; here
       * the rows go, and then the item.
       */
      case 'TableDeleted': {
        const tableId = String(envelope.payload['tableId'] ?? '');
        if (!tableId) break;
        const emptied = await this.purgeRows(context, tableId);
        if (emptied) {
          await this.deps.db.send(
            new TransactWriteCommand({
              TransactItems: [
                {
                  Delete: {
                    TableName: this.deps.tableName,
                    Key: { PK: this.partitionOf(context), SK: `TABLE#${tableId}` },
                  },
                },
              ],
            }),
          );
        }
        break;
      }

      case 'FolderRemoved': {
        const removed = new Set((envelope.payload['removedFolderIds'] as string[]) ?? []);
        await this.purgeTemplates(context, (folderId) => removed.has(folderId));
        await this.purgeNotes(context, (note) => removed.has(note.folderId));
        break;
      }

      case 'NotebookDeleted':
        await this.purgeNotes(context, () => true);
        await this.purgeTemplates(context, () => true);
        await this.purgeGuidance(context);
        // And its agent profiles, each a slot like the Guidance (#586).
        await this.purgeAgentProfiles(context);
        // Its files, which no `FileDeleted` will ever name otherwise (#202).
        await this.purgeFiles(context);
        // And its tables with their rows, for the same reason (#366).
        await this.purgeTables(context);
        // And the Work sessions that worked in it alone, with its pointers (#577).
        await this.purgeWorkSessions(context);
        // The tree itself goes last, and only once nothing under it is left:
        // what is above a unit is what says the unit is invalid, so taking it
        // away first would leave a live note nothing marked.
        if (context.budget > 0) {
          await this.purgeTree(context);
          /**
           * And the trail of the notebook goes with it, keeping its life
           * (RN-AUD-011). It is closed AFTER the tree, so a run that ran out
           * of budget and continues in another message does not close a trail
           * that is still receiving the purge of what is left.
           */
          await this.deps.closeTrailOf(context.subscriptionId, context.notebookId);
        }
        break;

      default:
        break;
    }

    return { purged: context.purged, done: context.budget > 0 };
  }

  /** The one note a `NoteDeleted` named, when its item is still there. */
  private async purgeOneNote(context: Context, noteId: string): Promise<void> {
    if (!noteId) return;
    const found = await this.deps.db.send(
      new GetCommand({
        TableName: this.deps.tableName,
        Key: { PK: this.partitionOf(context), SK: `NOTE#${noteId}` },
        ConsistentRead: true,
      }),
    );
    const item = found.Item as Item | undefined;
    // Already purged, by this message delivered twice or by the deletion of
    // something above it. Destroying nothing is the right outcome.
    if (!item) return;
    await this.purgeNoteItem(context, item);
    context.purged += 1;
    context.budget -= 1;
  }

  /** The bytes of one file, and then the item that named them. */
  private async purgeOneFile(context: Context, envelope: DeletionEnvelope): Promise<void> {
    const ref = parseContentRef(envelope.contentRef);
    const fileId = String(envelope.payload['fileId'] ?? '');
    if (ref) await context.purger.purge(ref.contentId, 'file');
    if (!fileId) return;
    await this.deps.db.send(
      new TransactWriteCommand({
        TransactItems: [
          {
            Delete: {
              TableName: this.deps.tableName,
              Key: {
                PK: `S#${context.subscriptionId.value}#NOTEBOOK#${context.notebookId}`,
                SK: `FILE#${fileId}`,
              },
            },
          },
        ],
      }),
    );
  }

  /**
   * Every file of a deleted notebook (#202, RN-KNW-051), each the way
   * `purgeOneFile` takes one: its bytes first and its item second.
   *
   * A file deleted on its own already said so: its `FileDeleted` released its
   * bytes and its name, and is what put its item here as a tombstone, so only
   * the bytes and the item are left to go. A file that was live when its
   * notebook went never said anything, so its item leaves in the same
   * transaction as the `FileDeleted` a deletion of that one file would have
   * written — the same event, with the same negative `storageDelta`, so the
   * stored bytes and the counters of the space (RN-SUB-021, RN-SUB-024) fall
   * through the relay exactly as they do for a single file, and nothing new
   * has to be taught to anything that listens. The purge hears that event
   * again and finds nothing left to destroy.
   */
  private async purgeFiles(context: Context): Promise<void> {
    await this.walk(context, 'FILE#', async (item) => {
      const ref = parseContentRef(item['contentRef']);
      if (ref) await context.purger.purge(ref.contentId, 'file');

      if (item['deletedAt']) {
        await this.deps.db.send(
          new TransactWriteCommand({
            TransactItems: [
              {
                Delete: {
                  TableName: this.deps.tableName,
                  Key: { PK: this.partitionOf(context), SK: String(item['SK']) },
                },
              },
            ],
          }),
        );
        return true;
      }

      const fileId = String(item['fileId'] ?? '');
      const name = String(item['name'] ?? '');
      await this.record(context, {
        type: 'FileDeleted',
        subject: 'FILE',
        subjectId: fileId,
        payload: {
          notebookId: context.notebookId,
          fileId,
          name,
          mimeType: String(item['mimeType'] ?? ''),
          path: String(item['path'] ?? '/'),
        },
        contentRef: ref,
        storageDelta: -(ref?.bytes ?? 0),
        // The guard of its name goes with it, as it does at the deletion of
        // one file: a live file is the one that holds it.
        deletes: [String(item['SK']), `FNAME#${sha256Hex(name.normalize('NFC'))}`],
      });
      return true;
    });
  }

  /**
   * The rows of one table and what the relay counted of them (#366), in the
   * partition of the table's own. Rows hold no content in the store, so they
   * go in batches, each batch one unit of the run; `false` when the budget ran
   * out first and a new message carries on.
   */
  private async purgeRows(context: Context, tableId: string): Promise<boolean> {
    const partition = `S#${context.subscriptionId.value}#TABLE#${tableId}`;
    for (;;) {
      if (context.budget <= 0) return false;
      const page = await this.deps.db.send(
        new QueryCommand({
          TableName: this.deps.tableName,
          KeyConditionExpression: 'PK = :pk AND begins_with(SK, :rows)',
          ExpressionAttributeValues: { ':pk': partition, ':rows': 'ROW#' },
          ProjectionExpression: 'PK, SK',
          ConsistentRead: true,
          Limit: 25,
        }),
      );
      const keys = (page.Items ?? []) as Item[];
      if (keys.length === 0) {
        // The count goes last. The events of the rows stay until their own
        // expiry: the relay may not have read them yet, and they hold no value.
        await this.deps.db.send(
          new TransactWriteCommand({
            TransactItems: [
              { Delete: { TableName: this.deps.tableName, Key: { PK: partition, SK: 'TSTAT' } } },
            ],
          }),
        );
        return true;
      }
      let pending: Item[] = keys.map((item) => ({
        DeleteRequest: { Key: { PK: item['PK'], SK: item['SK'] } },
      }));
      for (let attempt = 0; pending.length > 0 && attempt < 10; attempt++) {
        const answer = await this.deps.db.send(
          new BatchWriteCommand({ RequestItems: { [this.deps.tableName]: pending } }),
        );
        pending = (answer.UnprocessedItems?.[this.deps.tableName] ?? []) as Item[];
      }
      context.purged += 1;
      context.budget -= 1;
    }
  }

  /**
   * The Work sessions of a deleted notebook (#577), in the partition of the
   * subscription's sessions: its pointer from each goes, and a session that
   * touched no other notebook goes with it. One that worked in others too
   * stays theirs: what it did there is not this notebook's to take.
   */
  private async purgeWorkSessions(context: Context): Promise<void> {
    const partition = `S#${context.subscriptionId.value}#WORK`;
    for (;;) {
      if (context.budget <= 0) return;
      const page = await this.deps.db.send(
        new QueryCommand({
          TableName: this.deps.tableName,
          KeyConditionExpression: 'PK = :pk AND begins_with(SK, :prefix)',
          ExpressionAttributeValues: {
            ':pk': partition,
            ':prefix': `NOTEBOOK#${context.notebookId}#SESSION#`,
          },
          ConsistentRead: true,
          Limit: 25,
        }),
      );
      const pointers = (page.Items ?? []) as Item[];
      if (pointers.length === 0) return;
      for (const pointer of pointers) {
        const sessionKey = { PK: partition, SK: `SESSION#${String(pointer['sessionId'])}` };
        const session = await this.deps.db.send(
          new GetCommand({
            TableName: this.deps.tableName,
            Key: sessionKey,
            ProjectionExpression: 'pointed',
            ConsistentRead: true,
          }),
        );
        const pointed = (session.Item?.['pointed'] ?? []) as string[];
        const alone = pointed.every((notebook) => notebook === context.notebookId);
        await this.deps.db.send(
          new TransactWriteCommand({
            TransactItems: [
              {
                Delete: {
                  TableName: this.deps.tableName,
                  Key: { PK: partition, SK: String(pointer['SK']) },
                },
              },
              ...(alone && session.Item
                ? [{ Delete: { TableName: this.deps.tableName, Key: sessionKey } }]
                : []),
            ],
          }),
        );
        context.purged += 1;
        context.budget -= 1;
      }
    }
  }

  /**
   * Every table of a deleted notebook (#366), each the way a table deleted on
   * its own is taken: its rows first and its item second. A table that was
   * live when its notebook went never said so, so its item leaves with the
   * `TableDeleted` its own deletion would have written, releasing the bytes
   * of its rows through the relay, as a file of a deleted notebook does.
   */
  private async purgeTables(context: Context): Promise<void> {
    await this.walk(context, 'TABLE#', async (item) => {
      const tableId = String(item['tableId'] ?? '');
      const name = String(item['name'] ?? '');
      // Read before the rows go, since their count goes with them.
      const stat = await this.deps.db.send(
        new GetCommand({
          TableName: this.deps.tableName,
          Key: { PK: `S#${context.subscriptionId.value}#TABLE#${tableId}`, SK: 'TSTAT' },
          ConsistentRead: true,
        }),
      );
      if (!(await this.purgeRows(context, tableId))) return false;
      if (item['deletedAt']) {
        await this.deps.db.send(
          new TransactWriteCommand({
            TransactItems: [
              {
                Delete: {
                  TableName: this.deps.tableName,
                  Key: { PK: this.partitionOf(context), SK: String(item['SK']) },
                },
              },
            ],
          }),
        );
        return true;
      }
      await this.record(context, {
        type: 'TableDeleted',
        subject: 'TABLE',
        subjectId: tableId,
        payload: {
          notebookId: context.notebookId,
          tableId,
          name,
          rows: Math.max(0, Number(stat.Item?.['rows'] ?? 0)),
        },
        contentRef: null,
        storageDelta: -Math.max(0, Number(stat.Item?.['bytes'] ?? 0)),
        deletes: [String(item['SK']), `TNAME#${sha256Hex(name.normalize('NFC').toLowerCase())}`],
      });
      return true;
    });
  }

  private async purgeOrphanContent(context: Context, envelope: DeletionEnvelope): Promise<void> {
    const ref = parseContentRef(envelope.contentRef);
    if (!ref) return;
    const revisions = await context.purger.purge(ref.contentId);
    const folderId = String(envelope.payload['folderId'] ?? '');
    if (envelope.type === 'AgentProfileDeleted') {
      const profile = String(envelope.payload['profile'] ?? '');
      await this.record(context, {
        type: 'AgentProfilePurged',
        subject: 'NOTEBOOK',
        subjectId: context.notebookId,
        payload: { notebookId: context.notebookId, profile, live: false, revisions },
        contentRef: ref,
        storageDelta: 0,
        deletes: [],
      });
      context.purged += 1;
      context.budget -= 1;
      return;
    }
    await this.record(context, {
      type: envelope.type === 'GuidanceDeleted' ? 'GuidancePurged' : 'TemplatePurged',
      subject: envelope.type === 'GuidanceDeleted' ? 'NOTEBOOK' : 'FOLDER',
      subjectId: envelope.type === 'GuidanceDeleted' ? context.notebookId : folderId,
      // Its bytes and its place in the count left at the deletion; what the
      // purge takes is the revisions it destroyed (RN-SUB-024).
      payload:
        envelope.type === 'GuidanceDeleted'
          ? { notebookId: context.notebookId, live: false, revisions }
          : { notebookId: context.notebookId, folderId, live: false, revisions },
      contentRef: ref,
      storageDelta: 0,
      deletes: [],
    });
    context.purged += 1;
    context.budget -= 1;
  }

  private async purgeNotes(
    context: Context,
    wanted: (note: { noteId: string; folderId: string }) => boolean,
  ): Promise<void> {
    await this.walk(context, 'NOTE#', async (item) => {
      const note = {
        noteId: String(item['noteId'] ?? ''),
        folderId: String(item['folderId'] ?? ''),
      };
      if (!wanted(note)) return false;
      await this.purgeNoteItem(context, item);
      return true;
    });
  }

  private async purgeNoteItem(context: Context, item: Item): Promise<void> {
    const noteId = String(item['noteId'] ?? '');
    const folderId = String(item['folderId'] ?? '');
    const ref = parseContentRef(item['bodyRef']);
    const revisions = ref ? await context.purger.purge(ref.contentId) : 0;
    await this.record(context, {
      type: 'NotePurged',
      subject: 'NOTE',
      subjectId: noteId,
      // Whether the note was still counted, and how many revisions went: what
      // the counters of the space of the subscription move by (RN-SUB-024).
      payload: {
        notebookId: context.notebookId,
        noteId,
        folderId,
        live: !item['deletedAt'],
        revisions,
      },
      contentRef: ref,
      // A note deleted on its own freed its bytes at the deletion, and freeing
      // them again would make the counter of the subscription lie. A note
      // invalidated by its parent never freed them, and frees them here
      // (RN-SUB-021).
      storageDelta: item['deletedAt'] ? 0 : -(ref?.bytes ?? 0),
      deletes: [String(item['SK']), ...this.nameGuardOf(item)],
    });
  }

  /**
   * The name guard a note still holds (RN-KNW-042). A note deleted on its own
   * released it at the deletion, and another note may hold that name by now:
   * deleting the guard then would free a name somebody else carries. Only a
   * note invalidated by its parent still holds one, in a folder that is gone.
   */
  private nameGuardOf(item: Item): string[] {
    if (item['deletedAt'] || typeof item['name'] !== 'string') return [];
    return [`NAME#${String(item['folderId'] ?? '')}#${sha256Hex(item['name'])}`];
  }

  private async purgeTemplates(
    context: Context,
    wanted: (folderId: string) => boolean,
  ): Promise<void> {
    await this.walk(context, 'FTPL#', async (item) => {
      const folderId = String(item['folderId'] ?? '');
      if (!wanted(folderId)) return false;

      const ref = parseContentRef(item['contentRef']);
      const revisions = ref ? await context.purger.purge(ref.contentId) : 0;
      await this.record(context, {
        type: 'TemplatePurged',
        subject: 'FOLDER',
        subjectId: folderId,
        payload: { notebookId: context.notebookId, folderId, live: true, revisions },
        contentRef: ref,
        storageDelta: -(ref?.bytes ?? 0),
        deletes: [String(item['SK'])],
      });
      return true;
    });
  }

  /** Every agent profile of a deleted notebook (#586), each the way its Guidance goes. */
  private async purgeAgentProfiles(context: Context): Promise<void> {
    await this.walk(context, 'PROFILE#', async (item) => {
      const ref = parseContentRef(item['contentRef']);
      const revisions = ref ? await context.purger.purge(ref.contentId) : 0;
      await this.record(context, {
        type: 'AgentProfilePurged',
        subject: 'NOTEBOOK',
        subjectId: context.notebookId,
        payload: {
          notebookId: context.notebookId,
          profile: String(item['name'] ?? ''),
          live: true,
          revisions,
        },
        contentRef: ref,
        storageDelta: -(ref?.bytes ?? 0),
        deletes: [String(item['SK'])],
      });
      return true;
    });
  }

  private async purgeGuidance(context: Context): Promise<void> {
    await this.walk(context, 'GUIDANCE', async (item) => {
      const ref = parseContentRef(item['contentRef']);
      const revisions = ref ? await context.purger.purge(ref.contentId) : 0;
      await this.record(context, {
        type: 'GuidancePurged',
        subject: 'NOTEBOOK',
        subjectId: context.notebookId,
        payload: { notebookId: context.notebookId, live: true, revisions },
        contentRef: ref,
        storageDelta: -(ref?.bytes ?? 0),
        deletes: [String(item['SK'])],
      });
      return true;
    });
  }

  /**
   * Everything else of the partition: the folders, the counters, the ceilings,
   * the guards of names, note and file, the slug guards and the `META` item
   * itself. None of them points at
   * content, so they go in batches with one event at the end.
   *
   * The outbox items are NOT deleted, and neither are the dedup markers: both
   * carry a TTL of their own, and taking an outbox item away before the relay
   * published it would lose the very events this purge is writing.
   */
  private async purgeTree(context: Context): Promise<void> {
    const keys: string[] = [];
    for (const prefix of [
      // The dashboards hold no data of their own, so they go with the tree (#368).
      'DASH#',
      'DNAME#',
      'FNAME#',
      'FOLDER#',
      'FSTAT',
      'LIMIT#',
      'NAME#',
      'SEQ#',
      'SLUG#',
      'META',
    ]) {
      await this.walk(context, prefix, async (item) => {
        keys.push(String(item['SK']));
        return false; // counted as tree, not as a unit of its own
      });
    }
    // The folders the tree still held leave the count of the subscription with
    // it: no `FolderRemoved` will ever say they are gone (RN-SUB-024).
    const folderCount = keys.filter((key) => key.startsWith('FOLDER#')).length;

    await this.record(context, {
      type: 'NotebookPurged',
      subject: 'NOTEBOOK',
      subjectId: context.notebookId,
      payload: { notebookId: context.notebookId, folderCount },
      contentRef: null,
      storageDelta: 0,
      deletes: keys,
    });
  }

  /**
   * Pages through the items of the partition under a prefix, handing each to
   * `take`, until the budget of the run is spent. It re-reads from the start
   * on the next message rather than carrying a cursor: what it already purged
   * is gone, so the next pass simply finds less.
   */
  private async walk(
    context: Context,
    prefix: string,
    take: (item: Item) => Promise<boolean>,
  ): Promise<void> {
    let startKey: Record<string, unknown> | undefined;
    do {
      if (context.budget <= 0) return;
      const page = await this.deps.db.send(
        new QueryCommand({
          TableName: this.deps.tableName,
          KeyConditionExpression: 'PK = :pk AND begins_with(SK, :prefix)',
          ExpressionAttributeValues: { ':pk': this.partitionOf(context), ':prefix': prefix },
          // What was written a moment ago is exactly what a purge must not
          // miss: the note that landed in a folder as it was being removed.
          ConsistentRead: true,
          ...(startKey ? { ExclusiveStartKey: startKey } : {}),
        }),
      );
      for (const item of (page.Items ?? []) as Item[]) {
        if (context.budget <= 0) return;
        if (await take(item)) {
          context.purged += 1;
          context.budget -= 1;
        }
      }
      startKey = page.LastEvaluatedKey;
    } while (startKey);
  }

  /**
   * The item goes and its event is written in the SAME transaction, so a purge
   * that happened is a purge the trail records (ADR-006). The event travels the
   * ordinary way, through the outbox of the notebook it belonged to.
   */
  private async record(
    context: Context,
    unit: {
      type: DomainEventType;
      subject: EventSubject;
      subjectId: string;
      payload: Record<string, unknown>;
      contentRef: ContentRef | null;
      storageDelta: number;
      deletes: string[];
    },
  ): Promise<void> {
    const partition = this.partitionOf(context);
    const event: DomainEvent = createEvent({
      type: unit.type,
      subscriptionId: context.subscriptionId,
      subject: unit.subject,
      subjectId: unit.subjectId,
      authorship: context.by,
      payload: unit.payload,
      contentRef: unit.contentRef,
      storageDelta: unit.storageDelta,
      occurredAt: Instant.now(),
    });

    const items = [
      ...unit.deletes.map((sk) => ({
        Delete: { TableName: this.deps.tableName, Key: { PK: partition, SK: sk } },
      })),
      {
        Put: {
          TableName: this.deps.tableName,
          Item: outboxItem(event, partition, `EVENT#${event.eventId}`),
        },
      },
    ];

    // A transaction takes 100 items; the tree of a notebook can exceed that.
    for (let index = 0; index < items.length; index += MAX_TRANSACT_ITEMS) {
      const chunk = items.slice(index, index + MAX_TRANSACT_ITEMS);
      await this.deps.db.send(new TransactWriteCommand({ TransactItems: chunk }));
    }
  }

  /** Every item of a notebook lives in this one partition (INV-01). */
  private partitionOf(context: Context): string {
    return `S#${context.subscriptionId.value}#NOTEBOOK#${context.notebookId}`;
  }
}

const MAX_TRANSACT_ITEMS = 100;

interface Context {
  readonly subscriptionId: SubscriptionId;
  readonly by: Authorship;
  readonly purger: ContentPurger;
  readonly notebookId: string;
  budget: number;
  purged: number;
}
