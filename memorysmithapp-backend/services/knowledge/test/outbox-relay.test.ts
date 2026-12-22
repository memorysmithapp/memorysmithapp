import { describe, expect, it } from 'vitest';
import { isReplay, OutboxRelay, envelopeOf } from '../src/adapters/inbound/outbox-relay.js';

const SUBSCRIPTION = '01JBQ2X0000000000000000000';
const NOTEBOOK = '01JBQ2X0000000000000000001';
const NOTE = '01JBQ2X0000000000000000002';
const FOLDER = '01JBQ2X0000000000000000003';
const EVENT = '01JBQ2X0000000000000000005';

const outboxItem = {
  PK: `S#${SUBSCRIPTION}#NOTEBOOK#${NOTEBOOK}`,
  SK: `EVENT#${EVENT}`,
  entity: 'EVENT',
  eventId: EVENT,
  type: 'NoteCreated',
  occurredAt: '2026-03-12T10:15:00.000Z',
  subscriptionId: SUBSCRIPTION,
  subject: 'NOTE',
  subjectId: NOTE,
  authorship: { userId: 'user-1', agent: null, at: '2026-03-12T10:15:00.000Z' },
  contentRef: {
    contentId: '01JBQ2X0000000000000000004',
    versionId: 'v1',
    sha256: 'a'.repeat(64),
    bytes: 12,
  },
  payload: {
    notebookId: NOTEBOOK,
    noteId: NOTE,
    folderId: FOLDER,
    name: 'Lei 14.133',
    slug: 'lei-14133',
    position: 'a0',
  },
};

/** An Update the relay sent on its own, outside the counters' transaction. */
interface SingleUpdate {
  input: {
    Key: Record<string, unknown>;
    UpdateExpression: string;
    ConditionExpression: string;
    ExpressionAttributeValues: Record<string, unknown>;
  };
}

/**
 * Captures what the relay would have sent, without touching AWS: the counters'
 * transactions in `dbCalls`, and the date a notebook's notes last changed,
 * written on its own (#546), in `changedCalls`.
 */
function fakes(onChanged?: () => unknown) {
  const busCalls: unknown[] = [];
  const dbCalls: unknown[] = [];
  const changedCalls: SingleUpdate[] = [];
  return {
    busCalls,
    dbCalls,
    changedCalls,
    relay: new OutboxRelay({
      bus: { send: async (command: unknown) => busCalls.push(command) } as never,
      db: {
        send: async (command: { input: Record<string, unknown> }) => {
          if ('TransactItems' in command.input) return dbCalls.push(command);
          changedCalls.push(command as unknown as SingleUpdate);
          return onChanged?.();
        },
      } as never,
      tableName: 'mv-knowledge',
      busName: 'mv-events',
      source: 'memorysmith.knowledge',
    }),
  };
}

describe('OutboxRelay', () => {
  it('publishes an outbox item as a validated envelope', async () => {
    const { relay, busCalls } = fakes();
    const result = await relay.process([outboxItem]);

    expect(result.published).toBe(1);
    expect(busCalls).toHaveLength(1);
    const entries = (busCalls[0] as { input: { Entries: Array<Record<string, unknown>> } }).input
      .Entries;
    expect(entries[0]?.['DetailType']).toBe('NoteCreated');
    expect(entries[0]?.['EventBusName']).toBe('mv-events');
    const detail = JSON.parse(String(entries[0]?.['Detail'])) as Record<string, unknown>;
    // The complete ContentRef travels with the event, which is what makes the
    // audit trail a sufficient recovery index (INV-04).
    expect(detail['contentRef']).toMatchObject({ versionId: 'v1', bytes: 12 });
  });

  it('carries the correlation id of the request that wrote the event onto the bus', async () => {
    const { relay, busCalls } = fakes();
    await relay.process([{ ...outboxItem, correlationId: 'corr-from-the-edge' }]);
    const entries = (busCalls[0] as { input: { Entries: Array<Record<string, unknown>> } }).input
      .Entries;
    const detail = JSON.parse(String(entries[0]?.['Detail'])) as Record<string, unknown>;
    expect(detail['correlationId']).toBe('corr-from-the-edge');
  });

  it('publishes an item written before the correlation id existed, without one', () => {
    expect(envelopeOf(outboxItem)).not.toHaveProperty('correlationId');
  });

  it('refuses to publish an envelope that does not match its contract', async () => {
    const { relay } = fakes();
    const broken = { ...outboxItem, payload: { notebookId: NOTEBOOK } };
    await expect(relay.process([broken])).rejects.toThrow();
  });

  it('ignores items that are not outbox events', async () => {
    const { relay, busCalls } = fakes();
    const result = await relay.process([{ entity: 'NOTE', noteId: NOTE }]);
    expect(result.published).toBe(0);
    expect(busCalls).toHaveLength(0);
  });

  it('moves the folder and notebook counters, guarded by a dedup item', async () => {
    const { relay, dbCalls } = fakes();
    await relay.process([outboxItem]);

    expect(dbCalls).toHaveLength(1);
    const items = (
      dbCalls[0] as { input: { TransactItems: Array<Record<string, Record<string, unknown>>> } }
    ).input.TransactItems;
    // The dedup item is what makes the counter exactly-once under replay.
    expect(items[0]?.['Put']?.['ConditionExpression']).toBe('attribute_not_exists(SK)');
    expect(String((items[0]?.['Put']?.['Item'] as Record<string, unknown>)['SK'])).toBe(
      `SEEN#${EVENT}`,
    );
    expect(String((items[1]?.['Update']?.['Key'] as Record<string, unknown>)['SK'])).toBe(
      `FSTAT#${FOLDER}`,
    );
    expect(String((items[2]?.['Update']?.['Key'] as Record<string, unknown>)['SK'])).toBe('FSTAT');
  });

  it('decrements on delete and leaves other events alone', async () => {
    const { relay, dbCalls } = fakes();
    await relay.process([
      {
        ...outboxItem,
        type: 'NoteDeleted',
        payload: { notebookId: NOTEBOOK, noteId: NOTE, folderId: FOLDER, slug: 'lei-14133' },
      },
    ]);
    const items = (
      dbCalls[0] as { input: { TransactItems: Array<Record<string, Record<string, unknown>>> } }
    ).input.TransactItems;
    expect(
      (items[1]?.['Update']?.['ExpressionAttributeValues'] as Record<string, unknown>)[':delta'],
    ).toBe(-1);

    const reorder = fakes();
    await reorder.relay.process([
      {
        ...outboxItem,
        type: 'NoteReordered',
        contentRef: null,
        payload: { notebookId: NOTEBOOK, noteId: NOTE, folderId: FOLDER, position: 'a1' },
      },
    ]);
    // Reordering moves no note in or out of a folder, so no counter moves.
    expect(reorder.dbCalls).toHaveLength(0);
  });

  it('counts the archived notes of a folder beside its notes (#740)', async () => {
    // RN-AGT-091: archiving moves the archived count alone, and a note that
    // leaves its folder archived takes itself off both.
    const updateOf = (calls: unknown[]) =>
      (
        calls[0] as { input: { TransactItems: Array<Record<string, Record<string, unknown>>> } }
      ).input.TransactItems.map((item) => item['Update']).filter(
        (update) =>
          String((update?.['Key'] as Record<string, unknown>)?.['SK']) === `FSTAT#${FOLDER}`,
      );
    const payload = { notebookId: NOTEBOOK, noteId: NOTE, folderId: FOLDER };

    for (const [type, more, notes, archived] of [
      ['NoteArchived', { version: 2 }, 0, 1],
      ['NoteUnarchived', { version: 3 }, 0, -1],
      ['NoteDeleted', { slug: 'lei-14133', archived: true }, -1, -1],
    ] as const) {
      const { relay, dbCalls } = fakes();
      await relay.process([{ ...outboxItem, type, payload: { ...payload, ...more } }]);
      const [update] = updateOf(dbCalls);
      expect(String(update?.['UpdateExpression']), type).toContain('archivedCount');
      const values = Object.values(
        update?.['ExpressionAttributeValues'] as Record<string, unknown>,
      );
      expect(values, type).toContain(archived);
      if (notes !== 0) expect(values, type).toContain(notes);
    }
  });

  it('moves a note out of one folder counter and into another, within a notebook (#265)', async () => {
    const OTHER_FOLDER = '01JBQ2X0000000000000000008';
    const { relay, dbCalls } = fakes();
    await relay.process([
      {
        ...outboxItem,
        type: 'NoteMoved',
        payload: {
          noteId: NOTE,
          fromNotebookId: NOTEBOOK,
          fromFolderId: FOLDER,
          toNotebookId: NOTEBOOK,
          toFolderId: OTHER_FOLDER,
          position: 'a0',
        },
      },
    ]);
    const items = (
      dbCalls[0] as { input: { TransactItems: Array<Record<string, Record<string, unknown>>> } }
    ).input.TransactItems;
    const deltaOf = (sk: string) =>
      items
        .map((item) => item['Update'])
        .filter((update) => (update?.['Key'] as Record<string, unknown> | undefined)?.['SK'] === sk)
        .map(
          (update) => (update?.['ExpressionAttributeValues'] as Record<string, unknown>)[':delta'],
        );

    expect(deltaOf(`FSTAT#${FOLDER}`)).toEqual([-1]);
    expect(deltaOf(`FSTAT#${OTHER_FOLDER}`)).toEqual([1]);
    // The notebook holds as many notes as it did.
    expect(deltaOf('FSTAT')).toEqual([]);
  });

  it('publishes a batch of the stream in calls of at most ten events, and counts them all', async () => {
    // The stream hands the relay up to 25 records, and PutEvents takes ten.
    // Staging refused every batch of more than ten until this held.
    const { relay, busCalls, dbCalls } = fakes();
    const batch = Array.from({ length: 25 }, (_unused, index) => {
      const eventId = `01JBQ2X00000000000000000${String(index).padStart(2, '0')}`;
      return { ...outboxItem, SK: `EVENT#${eventId}`, eventId };
    });

    const result = await relay.process(batch);

    expect(result.published).toBe(25);
    const sizes = busCalls.map(
      (call) => (call as { input: { Entries: unknown[] } }).input.Entries.length,
    );
    expect(sizes).toEqual([10, 10, 5]);
    expect(dbCalls).toHaveLength(25);
  });

  describe('when a note of the notebook last changed (#546)', () => {
    const edited = {
      ...outboxItem,
      type: 'NoteUpdated',
      payload: { notebookId: NOTEBOOK, noteId: NOTE, folderId: FOLDER, name: 'Lei 14.133' },
    };

    it('is recorded on the counter item by an edit, which moves no counter', async () => {
      const { relay, changedCalls } = fakes();
      await relay.process([edited]);

      expect(changedCalls).toHaveLength(1);
      const { input } = changedCalls[0]!;
      expect(input.Key).toEqual({ PK: outboxItem.PK, SK: 'FSTAT' });
      expect(input.UpdateExpression).toBe('SET contentChangedAt = :at');
      expect(input.ExpressionAttributeValues[':at']).toBe(outboxItem.occurredAt);
      // Never backwards, and never on a counter item that is gone.
      expect(input.ConditionExpression).toContain('contentChangedAt < :at');
      expect(input.ConditionExpression).toContain('attribute_exists(PK)');
    });

    it('is written once per notebook of a batch, at its latest event', async () => {
      const { relay, changedCalls } = fakes();
      const batch = Array.from({ length: 12 }, (_unused, index) => {
        const eventId = `01JBQ2X00000000000000000${String(index).padStart(2, '0')}`;
        const occurredAt = `2026-11-23T10:${String(index).padStart(2, '0')}:00.000Z`;
        return { ...edited, SK: `EVENT#${eventId}`, eventId, occurredAt };
      });

      await relay.process(batch.reverse());

      expect(changedCalls).toHaveLength(1);
      expect(changedCalls[0]?.input.ExpressionAttributeValues[':at']).toBe(
        '2026-11-23T10:11:00.000Z',
      );
    });

    it('takes a refused condition as a date already as late, and fails on anything else', async () => {
      const stale = fakes(() => {
        throw Object.assign(new Error('The conditional request failed'), {
          name: 'ConditionalCheckFailedException',
        });
      });
      await expect(stale.relay.process([edited])).resolves.toEqual({ published: 1 });

      const failing = fakes(() => {
        throw Object.assign(new Error('Throttled'), { name: 'ThrottlingException' });
      });
      await expect(failing.relay.process([edited])).rejects.toThrow('Throttled');
    });
  });

  it('fails the batch when the bus refuses an event, so the stream delivers it again', async () => {
    const relay = new OutboxRelay({
      bus: {
        send: async () => ({
          FailedEntryCount: 1,
          Entries: [{ ErrorCode: 'InternalFailure', ErrorMessage: 'try again' }],
        }),
      } as never,
      db: { send: async () => undefined } as never,
      tableName: 'mv-knowledge',
      busName: 'mv-events',
      source: 'memorysmith.knowledge',
    });

    await expect(relay.process([outboxItem])).rejects.toThrow('refused 1 of 1');
  });

  it('builds the envelope with no attribute of the storage layer', () => {
    const envelope = envelopeOf(outboxItem) as Record<string, unknown>;
    expect(envelope['PK']).toBeUndefined();
    expect(envelope['SK']).toBeUndefined();
    expect(envelope['ttl']).toBeUndefined();
    expect(envelope['subscriptionId']).toBe(SUBSCRIPTION);
  });

  describe('what fills the space (RN-SUB-024)', () => {
    type Write = Record<string, Record<string, unknown>>;
    const writesOf = (dbCalls: unknown[]): Write[] =>
      (dbCalls[0] as { input: { TransactItems: Write[] } }).input.TransactItems;
    /** An Update of the transaction, read back as the counters it adds. */
    const added = (write: Write | undefined): Record<string, unknown> => {
      const update = write?.['Update'] ?? {};
      const names = (update['ExpressionAttributeNames'] ?? {}) as Record<string, string>;
      const values = (update['ExpressionAttributeValues'] ?? {}) as Record<string, unknown>;
      const expression = String(update['UpdateExpression'] ?? '');
      const adds = /ADD (.*?)( SET|$)/.exec(expression)?.[1] ?? '';
      return Object.fromEntries(
        adds.split(', ').map((pair) => {
          const [name = '', value = ''] = pair.split(' ');
          return [names[name] ?? name, values[value]];
        }),
      );
    };
    const updateOf = (writes: Write[], sk: string): Write | undefined =>
      writes.find((write) => (write['Update']?.['Key'] as { SK?: string } | undefined)?.SK === sk);

    it('adds a note to its kind, its notebook and the revisions, beside the total', async () => {
      const { relay, dbCalls } = fakes();
      await relay.process([{ ...outboxItem, storageDelta: 12 }]);
      const writes = writesOf(dbCalls);

      const usage = updateOf(writes, 'USAGE');
      expect((usage?.['Update']?.['Key'] as { PK: string }).PK).toBe(`S#${SUBSCRIPTION}#NOTEBOOKS`);
      expect(added(usage)).toEqual({ storedBytes: 12, noteCount: 1, noteBytes: 12, revisions: 1 });
      expect(added(updateOf(writes, `NBUSAGE#${NOTEBOOK}`))).toEqual({ notes: 1, bytes: 12 });
      // Nothing of it touches the notebook's own partition beyond the counters
      // that were already there, and never its META item (INV-10).
      expect(
        writes.some((write) => (write['Update']?.['Key'] as { SK?: string })?.SK === 'META'),
      ).toBe(false);
    });

    it('moves a note and its bytes between notebooks, and nothing in the subscription', async () => {
      const OTHER = '01JBQ2X0000000000000000009';
      const { relay, dbCalls } = fakes();
      await relay.process([
        {
          ...outboxItem,
          type: 'NoteMoved',
          payload: {
            noteId: NOTE,
            fromNotebookId: NOTEBOOK,
            fromFolderId: FOLDER,
            toNotebookId: OTHER,
            toFolderId: FOLDER,
            position: 'a0',
          },
        },
      ]);
      const writes = writesOf(dbCalls);

      expect(updateOf(writes, 'USAGE')).toBeUndefined();
      expect(added(updateOf(writes, `NBUSAGE#${NOTEBOOK}`))).toEqual({ notes: -1, bytes: -12 });
      expect(added(updateOf(writes, `NBUSAGE#${OTHER}`))).toEqual({ notes: 1, bytes: 12 });
    });

    it('counts a file as a file', async () => {
      const { relay, dbCalls } = fakes();
      await relay.process([
        {
          ...outboxItem,
          type: 'FileKept',
          subject: 'FILE',
          storageDelta: 4096,
          payload: {
            notebookId: NOTEBOOK,
            fileId: NOTE,
            name: 'picture.png',
            mimeType: 'image/png',
            path: '',
          },
        },
      ]);
      const writes = writesOf(dbCalls);
      expect(added(updateOf(writes, 'USAGE'))).toEqual({
        storedBytes: 4096,
        fileCount: 1,
        fileBytes: 4096,
      });
      expect(added(updateOf(writes, `NBUSAGE#${NOTEBOOK}`))).toEqual({ files: 1, bytes: 4096 });
    });

    it('takes a purged notebook off the list, with the folders its tree still held', async () => {
      const { relay, dbCalls } = fakes();
      await relay.process([
        {
          ...outboxItem,
          type: 'NotebookPurged',
          subject: 'NOTEBOOK',
          subjectId: NOTEBOOK,
          contentRef: null,
          payload: { notebookId: NOTEBOOK, folderCount: 3 },
        },
      ]);
      const writes = writesOf(dbCalls);
      expect(added(updateOf(writes, 'USAGE'))).toEqual({ notebooks: -1, folders: -3 });
      expect(writes.find((write) => write['Delete'])?.['Delete']?.['Key']).toEqual({
        PK: `S#${SUBSCRIPTION}#NOTEBOOKS`,
        SK: `NBUSAGE#${NOTEBOOK}`,
      });
    });

    it('takes a note invalidated by its folder off the count when the purge frees it', async () => {
      const { relay, dbCalls } = fakes();
      await relay.process([
        {
          ...outboxItem,
          type: 'NotePurged',
          storageDelta: -12,
          payload: {
            notebookId: NOTEBOOK,
            noteId: NOTE,
            folderId: FOLDER,
            live: true,
            revisions: 3,
          },
        },
      ]);
      const writes = writesOf(dbCalls);
      expect(added(updateOf(writes, 'USAGE'))).toEqual({
        storedBytes: -12,
        noteCount: -1,
        noteBytes: -12,
        revisions: -3,
      });
    });

    it('takes only the revisions of a note deleted on its own, which left the count before', async () => {
      const { relay, dbCalls } = fakes();
      await relay.process([
        {
          ...outboxItem,
          type: 'NotePurged',
          storageDelta: 0,
          payload: {
            notebookId: NOTEBOOK,
            noteId: NOTE,
            folderId: FOLDER,
            live: false,
            revisions: 2,
          },
        },
      ]);
      const writes = writesOf(dbCalls);
      expect(added(updateOf(writes, 'USAGE'))).toEqual({ revisions: -2 });
      expect(updateOf(writes, `NBUSAGE#${NOTEBOOK}`)).toBeUndefined();
    });
  });
});

describe('a cancelled transaction of the counters (#362)', () => {
  const cancelled = (...codes: Array<string | undefined>) =>
    Object.assign(new Error('Transaction cancelled'), {
      name: 'TransactionCanceledException',
      CancellationReasons: codes.map((Code) => (Code ? { Code } : {})),
    });

  it('is a replay when the SEEN item alone refused it', () => {
    expect(isReplay(cancelled('ConditionalCheckFailed', 'None', 'None'))).toBe(true);
  });

  it('is no replay when it conflicted, and is thrown for the stream to deliver again', () => {
    expect(isReplay(cancelled('None', 'TransactionConflict', 'None'))).toBe(false);
    expect(isReplay(cancelled('TransactionConflict'))).toBe(false);
    expect(isReplay(new Error('anything else'))).toBe(false);
  });
});
