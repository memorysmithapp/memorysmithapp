/**
 * Outbox relay: DynamoDB Streams to EventBridge (ADR-006).
 *
 * The outbox exists because "I wrote but did not publish" happens, and happens
 * silently. In a system whose audit trail lives on events, that silence would
 * be a hole in the record.
 *
 * The relay also maintains the folder and notebook counters (ADR-010),
 * OUTSIDE the user transaction. To avoid counting twice when the stream
 * reprocesses, the increment travels with a dedup item:
 *
 *   TransactWriteItems
 *     Put     SK = SEEN#{eventUlid}   ConditionExpression attribute_not_exists  (TTL 7d)
 *     Update  SK = FSTAT#{folderId}   ADD noteCount :delta
 *
 * Eventually consistent counting is acceptable on purpose: the number guides
 * the agent and the UI and takes part in no invariant.
 */

import {
  type EventBridgeClient,
  PutEventsCommand,
  type PutEventsRequestEntry,
} from '@aws-sdk/client-eventbridge';
import {
  TransactWriteCommand,
  UpdateCommand,
  type DynamoDBDocumentClient,
} from '@aws-sdk/lib-dynamodb';
import { parseEvent } from '@memorysmithapp/contracts';
import { Instant } from '@memorysmithapp/kernel';
import {
  isEmptyChange,
  usageChangeOf,
  withoutZeros,
  type UsageChange,
} from '../../domain/services/StorageUsage.js';
import { NOTEBOOK_USAGE_PREFIX } from '../outbound/dynamodb/keys.js';

/** The shape a stream record arrives in, narrowed to what the relay reads. */
export interface StreamRecord {
  eventName?: string | undefined;
  dynamodb?:
    | {
        NewImage?: Record<string, unknown> | undefined;
      }
    | undefined;
}

export interface RelayDependencies {
  readonly db: DynamoDBDocumentClient;
  readonly bus: EventBridgeClient;
  readonly tableName: string;
  readonly busName: string;
  readonly source: string;
}

const SEEN_TTL_DAYS = 7;

/** The events that change a note of a notebook, and so when it last changed (#546). */
const CONTENT_EVENTS = new Set([
  'NoteCreated',
  'NoteUpdated',
  'NoteMoved',
  'NoteArchived',
  'NoteUnarchived',
  'NoteDeleted',
  'NoteReordered',
]);

/**
 * What one PutEvents call accepts: ten entries, and a request under its size
 * limit, kept well below it here. A batch of the stream holds up to 25 events,
 * and sending it in one call had the bus refuse the whole batch whenever a burst
 * of writes put more than ten in it: an import, an agent writing a notebook, a
 * folder removed with its notes.
 */
const MAX_ENTRIES_PER_CALL = 10;
const MAX_BYTES_PER_CALL = 200_000;

function sizeOf(entry: PutEventsRequestEntry): number {
  return (
    Buffer.byteLength(entry.Detail ?? '', 'utf8') +
    Buffer.byteLength(entry.DetailType ?? '', 'utf8') +
    Buffer.byteLength(entry.Source ?? '', 'utf8')
  );
}

export function callsOf(entries: readonly PutEventsRequestEntry[]): PutEventsRequestEntry[][] {
  const calls: PutEventsRequestEntry[][] = [];
  let current: PutEventsRequestEntry[] = [];
  let bytes = 0;
  for (const entry of entries) {
    const size = sizeOf(entry);
    if (
      current.length === MAX_ENTRIES_PER_CALL ||
      (current.length > 0 && bytes + size > MAX_BYTES_PER_CALL)
    ) {
      calls.push(current);
      current = [];
      bytes = 0;
    }
    current.push(entry);
    bytes += size;
  }
  if (current.length > 0) calls.push(current);
  return calls;
}

/** What an event moves in a folder: its notes, and how many are archived (#740). */
interface FolderDelta {
  readonly folderId: string;
  readonly delta: number;
  readonly archived: number;
}

/**
 * Which events move the note counters, by how much, and which FOLDER counters
 * move with the counter of the notebook.
 *
 * `FolderRemoved` is the one that moves the notebook counter alone: the folder
 * counters of the removed subtree were deleted by the same write, and
 * recreating one to decrement it would leave an orphan item holding a negative
 * number. It carries how many notes the subtree held, because nothing under it
 * was written and no note event will ever say those notes are gone.
 *
 * `NoteMoved` within one notebook moves no note in or out of the notebook, and
 * one out of a folder and into another: the folder it left counts one less and
 * the one it reached one more (#265). Without it, a moved note went on being
 * counted where it was, by the folder page and the Notebook Context alike. A
 * move between notebooks writes in two partitions, and its counters are left
 * as they were, the way that move is: no client offers it.
 */
function counterDelta(
  type: string,
  payload: Record<string, unknown>,
): {
  notes: number;
  folders: FolderDelta[];
} {
  const isArchived = payload['archived'] === true;
  const folder = (delta: number) => {
    const folderId = String(payload['folderId'] ?? '');
    if (!folderId) return [];
    return [{ folderId, delta, archived: isArchived ? delta : 0 }];
  };
  switch (type) {
    case 'NoteCreated':
      return { notes: 1, folders: folder(1) };
    case 'NoteDeleted':
      return { notes: -1, folders: folder(-1) };
    case 'FolderRemoved':
      return { notes: -Number(payload['noteCount'] ?? 0), folders: [] };
    case 'NoteMoved': {
      const from = String(payload['fromFolderId'] ?? '');
      const to = String(payload['toFolderId'] ?? '');
      const withinOneNotebook = payload['fromNotebookId'] === payload['toNotebookId'];
      if (!withinOneNotebook || !from || !to || from === to) return { notes: 0, folders: [] };
      return {
        notes: 0,
        folders: [
          { folderId: from, delta: -1, archived: isArchived ? -1 : 0 },
          { folderId: to, delta: 1, archived: isArchived ? 1 : 0 },
        ],
      };
    }
    // The note stays in its folder and in the count of its notes: what moves is
    // how many of them are archived (#740).
    case 'NoteArchived':
    case 'NoteUnarchived': {
      const folderId = String(payload['folderId'] ?? '');
      const archived = type === 'NoteArchived' ? 1 : -1;
      return { notes: 0, folders: folderId ? [{ folderId, delta: 0, archived }] : [] };
    }
    default:
      return { notes: 0, folders: [] };
  }
}

/**
 * Turns one outbox item into the published envelope. Unmarshalling is done by
 * the caller (the Lambda entrypoint owns the stream format); this function
 * takes the plain item and is therefore testable without any AWS type.
 */
export function envelopeOf(item: Record<string, unknown>): unknown {
  return {
    eventId: item['eventId'],
    type: item['type'],
    occurredAt: item['occurredAt'],
    subscriptionId: item['subscriptionId'],
    subject: item['subject'],
    subjectId: item['subjectId'],
    authorship: item['authorship'],
    contentRef: item['contentRef'] ?? null,
    storageDelta: item['storageDelta'] ?? 0,
    // Absent on an item written before it existed, and on one no request caused.
    ...(item['correlationId'] ? { correlationId: item['correlationId'] } : {}),
    payload: item['payload'] ?? {},
  };
}

export class OutboxRelay {
  constructor(private readonly deps: RelayDependencies) {}

  /**
   * Processes a batch of new outbox items. Anything that is not an INSERT of
   * an EVENT# item is ignored, which is what lets the same stream carry the
   * ordinary writes too.
   */
  async process(items: Array<Record<string, unknown>>): Promise<{ published: number }> {
    const events = items.filter((item) => String(item['entity'] ?? '') === 'EVENT');
    if (events.length === 0) return { published: 0 };

    // Validate on the producing side as well: an envelope only one side knows
    // is how a projection starts lying quietly.
    const envelopes = events.map((item) => parseEvent(envelopeOf(item)));

    const entries: PutEventsRequestEntry[] = envelopes.map((envelope) => ({
      EventBusName: this.deps.busName,
      Source: this.deps.source,
      DetailType: envelope.type,
      Detail: JSON.stringify(envelope),
      Time: new Date(envelope.occurredAt),
    }));

    for (const call of callsOf(entries)) {
      const answer = await this.deps.bus.send(new PutEventsCommand({ Entries: call }));
      // PutEvents answers 200 with the entries it refused counted, not thrown.
      // An event the bus did not take fails the batch, so the stream delivers
      // it again. Delivery is at least once, and an event delivered twice
      // changes nothing (ADR-006).
      const refused = answer?.FailedEntryCount ?? 0;
      if (refused > 0) {
        const reasons = new Set(
          (answer.Entries ?? [])
            .filter((entry) => entry.ErrorCode)
            .map((entry) => `${entry.ErrorCode}: ${entry.ErrorMessage ?? ''}`),
        );
        throw new Error(
          `The event bus refused ${refused} of ${call.length} events: ${[...reasons].join('; ')}`,
        );
      }
    }

    for (const [index, envelope] of envelopes.entries()) {
      const { notes, folders } = counterDelta(envelope.type, envelope.payload);
      const bytes = envelope.storageDelta;
      // What fills the space, by kind and by notebook (#197, RN-SUB-024),
      // moved from the same event and in the same transaction as the total.
      const usage = withoutZeros(usageChangeOf(envelope));
      // An event that moves no counter needs no transaction, and needs no SEEN
      // item either: there is nothing to apply twice.
      if (notes === 0 && folders.length === 0 && bytes === 0 && isEmptyChange(usage)) continue;
      const item = events[index] as Record<string, unknown>;
      await this.applyCounters(String(item['PK']), envelope, notes, bytes, folders, usage);
    }

    // When a note of each notebook last changed (#546), once per notebook of
    // the batch, at the latest event it holds.
    const changed = new Map<string, string>();
    for (const [index, envelope] of envelopes.entries()) {
      if (!CONTENT_EVENTS.has(envelope.type)) continue;
      const partition = String((events[index] as Record<string, unknown>)['PK']);
      const seen = changed.get(partition);
      if (!seen || envelope.occurredAt > seen) changed.set(partition, envelope.occurredAt);
    }
    for (const [partition, at] of changed) await this.markContentChanged(partition, at);

    return { published: envelopes.length };
  }

  /**
   * Records on the notebook's counter item when a note of it last changed.
   * The note transaction never writes the notebook (INV-10), so without this
   * the Notebooks page showed the day the notebook itself last changed, days
   * behind a note changed since (#546).
   *
   * The write is its own, outside the counters' transaction, and conditional:
   * a replayed or late event never moves the date back, and a notebook whose
   * counter item is gone (deleted, purged) gets no item recreated.
   */
  private async markContentChanged(partition: string, at: string): Promise<void> {
    try {
      await this.deps.db.send(
        new UpdateCommand({
          TableName: this.deps.tableName,
          Key: { PK: partition, SK: 'FSTAT' },
          UpdateExpression: 'SET contentChangedAt = :at',
          ConditionExpression:
            'attribute_exists(PK) AND (attribute_not_exists(contentChangedAt) OR contentChangedAt < :at)',
          ExpressionAttributeValues: { ':at': at },
        }),
      );
    } catch (error) {
      if ((error as { name?: string } | null)?.name !== 'ConditionalCheckFailedException') {
        throw error;
      }
    }
  }

  /**
   * One transaction per event, carrying everything that event moves: the note
   * counters of the folder and the notebook, the stored bytes of the whole
   * subscription (RN-SUB-021), and what fills them by kind and by notebook
   * (RN-SUB-024). They travel together because they share one
   * dedup marker: two transactions would mean the second one is refused by the
   * SEEN item the first one wrote.
   */
  private async applyCounters(
    partition: string,
    envelope: {
      eventId: string;
      type: string;
      occurredAt: string;
      subscriptionId: string;
      payload: Record<string, unknown>;
    },
    notes: number,
    bytes: number,
    folders: FolderDelta[],
    usage: UsageChange,
  ): Promise<void> {
    const occurredAt = Instant.fromISO(envelope.occurredAt);
    const ttl = occurredAt.ok
      ? occurredAt.value.plusDays(SEEN_TTL_DAYS).toEpochSeconds()
      : Instant.now().plusDays(SEEN_TTL_DAYS).toEpochSeconds();

    const writes: NonNullable<
      ConstructorParameters<typeof TransactWriteCommand>[0]['TransactItems']
    > = [
      {
        Put: {
          TableName: this.deps.tableName,
          Item: { PK: partition, SK: `SEEN#${envelope.eventId}`, entity: 'SEEN', ttl },
          ConditionExpression: 'attribute_not_exists(SK)',
        },
      },
    ];

    for (const { folderId, delta, archived } of folders) {
      writes.push({
        Update: {
          TableName: this.deps.tableName,
          Key: { PK: partition, SK: `FSTAT#${folderId}` },
          UpdateExpression:
            archived === 0
              ? 'ADD noteCount :delta SET updatedAt = :at'
              : 'ADD noteCount :delta, archivedCount :archived SET updatedAt = :at',
          ExpressionAttributeValues: {
            ':delta': delta,
            ':at': envelope.occurredAt,
            ...(archived === 0 ? {} : { ':archived': archived }),
          },
        },
      });
    }
    if (notes !== 0) {
      writes.push({
        Update: {
          TableName: this.deps.tableName,
          Key: { PK: partition, SK: 'FSTAT' },
          UpdateExpression: 'ADD noteCount :delta SET updatedAt = :at',
          ExpressionAttributeValues: { ':delta': notes, ':at': envelope.occurredAt },
        },
      });
    }

    const usagePartition = `S#${envelope.subscriptionId}#NOTEBOOKS`;
    const totals = Object.entries(usage.subscription);
    if (bytes !== 0 || totals.length > 0) {
      // One item per subscription, in the subscription's own partition rather
      // than a notebook's: what a plan limits is the subscription, and a
      // notebook waiting for the purge is still holding its bytes. What fills
      // it, by kind, is on the same item (#197), so the split costs no write
      // the total did not already make.
      const added = [...(bytes !== 0 ? [['storedBytes', bytes] as const] : []), ...totals];
      writes.push({
        Update: {
          TableName: this.deps.tableName,
          Key: { PK: usagePartition, SK: 'USAGE' },
          UpdateExpression: `ADD ${added.map((_, at) => `#a${at} :a${at}`).join(', ')} SET updatedAt = :at`,
          ExpressionAttributeNames: Object.fromEntries(
            added.map(([name], at) => [`#a${at}`, name]),
          ),
          ExpressionAttributeValues: {
            ...Object.fromEntries(added.map(([, value], at) => [`:a${at}`, value])),
            ':at': envelope.occurredAt,
          },
        },
      });
    }

    // The counters of each notebook the event touched: one, or two for a note
    // that moved between notebooks.
    for (const { notebookId, delta } of usage.notebooks) {
      if (notebookId === usage.forget) continue;
      const added = Object.entries(delta);
      writes.push({
        Update: {
          TableName: this.deps.tableName,
          Key: { PK: usagePartition, SK: `${NOTEBOOK_USAGE_PREFIX}${notebookId}` },
          UpdateExpression:
            `ADD ${added.map((_, at) => `#n${at} :n${at}`).join(', ')} ` +
            'SET #updatedAt = :at, #entity = :entity, #notebookId = :notebookId',
          // Every name behind a placeholder: `bytes` is a reserved word of
          // DynamoDB, and a name that is not one today is not promised to stay so.
          ExpressionAttributeNames: {
            ...Object.fromEntries(added.map(([name], at) => [`#n${at}`, name])),
            '#updatedAt': 'updatedAt',
            '#entity': 'entity',
            '#notebookId': 'notebookId',
          },
          ExpressionAttributeValues: {
            ...Object.fromEntries(added.map(([, value], at) => [`:n${at}`, value])),
            ':at': envelope.occurredAt,
            ':entity': 'NBUSAGE',
            ':notebookId': notebookId,
          },
        },
      });
    }

    // The purge of a notebook ended: what it held is gone, and so is the line
    // that said what it held.
    if (usage.forget) {
      writes.push({
        Delete: {
          TableName: this.deps.tableName,
          Key: { PK: usagePartition, SK: `${NOTEBOOK_USAGE_PREFIX}${usage.forget}` },
        },
      });
    }

    // What one table holds, rows and bytes (#366), in the partition of its
    // rows: what a write checks the limit of rows against, and what the list
    // of tables shows.
    const table = tableStatOf(envelope, bytes);
    if (table) {
      writes.push({
        Update: {
          TableName: this.deps.tableName,
          Key: { PK: `S#${envelope.subscriptionId}#TABLE#${table.tableId}`, SK: 'TSTAT' },
          UpdateExpression:
            'ADD #rows :rows, #bytes :bytes SET #updatedAt = :at, #entity = :entity',
          ExpressionAttributeNames: {
            '#rows': 'rows',
            '#bytes': 'bytes',
            '#updatedAt': 'updatedAt',
            '#entity': 'entity',
          },
          ExpressionAttributeValues: {
            ':rows': table.rows,
            ':bytes': bytes,
            ':at': envelope.occurredAt,
            ':entity': 'TSTAT',
          },
        },
      });
    }

    if (writes.length === 1) return;

    try {
      await this.deps.db.send(new TransactWriteCommand({ TransactItems: writes }));
    } catch (error) {
      // A duplicate SEEN item means the stream is replaying: the counters were
      // already applied, and doing nothing is the correct outcome. Anything
      // else that cancelled the transaction — a conflict with another event of
      // the subscription on its USAGE item, above all — applied nothing, and
      // fails the batch so the stream delivers it again (#362).
      if (!isReplay(error)) throw error;
    }
  }
}

/**
 * Which table an event moves the count of, and by how many rows (#366). A
 * deleted table's count is not moved: its rows are purged with it, and the
 * item goes with them.
 */
function tableStatOf(
  envelope: { type: string; payload: Record<string, unknown> },
  bytes: number,
): { tableId: string; rows: number } | null {
  const tableId = String(envelope.payload['tableId'] ?? '');
  if (!tableId) return null;
  const rows = Array.isArray(envelope.payload['rows']) ? envelope.payload['rows'].length : 0;
  switch (envelope.type) {
    case 'RowsInserted':
      return { tableId, rows };
    case 'RowsDeleted':
      return { tableId, rows: -rows };
    case 'RowsUpdated':
    case 'TableAltered':
      return bytes === 0 ? null : { tableId, rows: 0 };
    default:
      return null;
  }
}

/**
 * Whether a cancelled transaction was cancelled by its SEEN item alone, the
 * first of its writes: the one cancellation that means "already applied".
 */
export function isReplay(error: unknown): boolean {
  const cancelled = error as {
    name?: string;
    CancellationReasons?: Array<{ Code?: string } | undefined>;
  } | null;
  if (cancelled?.name !== 'TransactionCanceledException') return false;
  const reasons = cancelled.CancellationReasons ?? [];
  return (
    reasons[0]?.Code === 'ConditionalCheckFailed' &&
    reasons.slice(1).every((reason) => !reason?.Code || reason.Code === 'None')
  );
}
