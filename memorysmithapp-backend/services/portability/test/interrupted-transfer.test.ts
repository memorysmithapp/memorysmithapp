/**
 * A transfer whose worker stops without saying how it ended — out of time,
 * out of memory, its message gone to the dead-letter queue — never runs
 * forever: it reads as failed, `INTERRUPTED`, and an import leaves no
 * notebook behind (RN-PRT-099, RN-PRT-014).
 *
 * A worker is killed here the way a platform kills it: mid-way, with the work
 * never answering, and nothing it would have written afterwards written.
 */

import { describe, expect, it } from 'vitest';
import { Authorship, Instant, UserId, ok } from '@memorysmithapp/kernel';
import { DynamoTransferStore, InMemoryTransferStore } from '../src/adapters/dynamo.js';
import {
  GetTransfer,
  ListTransfers,
  RunExport,
  RunImport,
  StartImport,
  type TransferWork,
} from '../src/application/Transfers.js';
import { INTERRUPTED, STALLED_AFTER_MS, startedTransfer, stalled } from '../src/domain/Transfer.js';

const SUBSCRIPTION = '01JBQ2X0000000000000000000';
const USER = 'user-owner';
const UPLOAD = `s/${SUBSCRIPTION}/imports/01JBQ2X000000000000000000A.notebook`;
const STARTED_NOTEBOOK = '01JBQ2X0000000000000000009';

const author = (): Authorship => {
  const user = UserId.create(USER);
  if (!user.ok) throw new Error('the test seeded an unusable author');
  return Authorship.byHuman(user.value, Instant.now());
};

const ago = (ms: number) => new Date(Date.now() - ms).toISOString();

async function startImport(transfers: InMemoryTransferStore): Promise<string> {
  const started = await new StartImport(
    transfers,
    { send: async () => undefined },
    SUBSCRIPTION,
    USER,
  ).execute({ uploadKey: UPLOAD, name: 'Normas importadas', selection: null, by: author() });
  if (!started.ok) throw new Error('the import did not start');
  return started.value.transferId;
}

const work = (transferId: string): TransferWork => ({
  subscriptionId: SUBSCRIPTION,
  userId: USER,
  transferId,
  kind: 'import',
  uploadKey: UPLOAD,
  name: 'Normas importadas',
});

/** An importer that starts its notebook and then never answers, as a killed worker. */
function killedImporter() {
  const undone: string[] = [];
  let reached!: () => void;
  const atKill = new Promise<void>((resolve) => (reached = resolve));
  const importer = {
    undo: async (notebookId: string) => void undone.push(notebookId),
    execute: async (input: {
      progress?: { started?(notebookId: string): Promise<void> } | undefined;
    }) => {
      await input.progress?.started?.(STARTED_NOTEBOOK);
      reached();
      return new Promise<never>(() => undefined);
    },
  };
  return { importer, undone, atKill };
}

describe('a transfer whose worker was killed mid-way', () => {
  it('reads as running while its worker beats, and as failed with a reason once it stops', async () => {
    const transfers = new InMemoryTransferStore();
    const transferId = await startImport(transfers);
    const { importer, atKill } = killedImporter();

    // The worker runs, starts the notebook and is killed: its promise never settles.
    void new RunImport(transfers, importer, author()).execute(work(transferId));
    await atKill;

    const running = await transfers.get(USER, transferId);
    expect(running?.status).toBe('running');
    expect(running?.heartbeatAt).toEqual(expect.any(String));
    // The notebook it started is on the record the moment it exists.
    expect(running?.notebookId).toBe(STARTED_NOTEBOOK);

    // While it beats, reading it changes nothing.
    const abandoned: string[] = [];
    const interrupted: string[] = [];
    const watch = {
      abandon: async (notebookId: string) => void abandoned.push(notebookId),
      interrupted: (transfer: { transferId: string }) => void interrupted.push(transfer.transferId),
    };
    const read = await new GetTransfer(transfers, USER, watch).execute(transferId);
    expect(read.ok && read.value.status).toBe('running');

    // The platform killed it: no beat for longer than a worker can live and a
    // message can wait to come back.
    await transfers.beat(USER, transferId, ago(STALLED_AFTER_MS + 60_000));

    const ended = await new GetTransfer(transfers, USER, watch).execute(transferId);
    expect(ended.ok).toBe(true);
    if (!ended.ok) return;
    expect(ended.value).toMatchObject({ status: 'failed', failure: INTERRUPTED, notebookId: null });
    expect(ended.value.finishedAt).toEqual(expect.any(String));
    // What it had written goes down, and the operator is told which transfer.
    expect(abandoned).toEqual([STARTED_NOTEBOOK]);
    expect(interrupted).toEqual([transferId]);
    // It stays ended, and is ended once.
    expect(await transfers.get(USER, transferId)).toMatchObject({
      status: 'failed',
      failure: INTERRUPTED,
    });
    await new GetTransfer(transfers, USER, watch).execute(transferId);
    expect(interrupted).toHaveLength(1);
  });

  it('ends a transfer whose message never reached a worker, in the list as in the read', async () => {
    const transfers = new InMemoryTransferStore();
    await transfers.put(
      startedTransfer({
        transferId: '01JBQ2X00000000000000000E1',
        kind: 'export',
        userId: USER,
        notebookId: '01JBQ2X0000000000000000001',
        notebookName: 'Normas',
        requestedAt: ago(STALLED_AFTER_MS + 1),
        total: 3,
      }),
    );
    await transfers.put(
      startedTransfer({
        transferId: '01JBQ2X00000000000000000E2',
        kind: 'export',
        userId: USER,
        notebookId: '01JBQ2X0000000000000000001',
        notebookName: 'Normas',
        // Waiting for a worker less than a worker lives: still running.
        requestedAt: ago(STALLED_AFTER_MS / 2),
        total: 3,
      }),
    );

    const listed = await new ListTransfers(transfers, USER).execute();
    expect(listed.ok).toBe(true);
    if (!listed.ok) return;
    expect(
      listed.value.transfers.map((each) => [each.transferId, each.status, each.failure]),
    ).toEqual([
      ['01JBQ2X00000000000000000E2', 'running', null],
      ['01JBQ2X00000000000000000E1', 'failed', INTERRUPTED],
    ]);
  });

  it('keeps a transfer whose worker beat again after it was read', async () => {
    // Read stale, and before it is ended a worker comes back: the end is
    // conditional on the beat it read, so the worker keeps its transfer.
    const transfers = new InMemoryTransferStore();
    const transferId = await startImport(transfers);
    const stale = ago(STALLED_AFTER_MS + 60_000);
    await transfers.beat(USER, transferId, stale);
    const read = await transfers.get(USER, transferId);
    if (!read) throw new Error('the transfer is gone');
    await transfers.beat(USER, transferId, new Date().toISOString());

    expect(
      await transfers.settle(USER, transferId, stale, { status: 'failed', failure: INTERRUPTED }),
    ).toBe(false);
    expect((await transfers.get(USER, transferId))?.status).toBe('running');
  });

  it('is never ended under an upload of an agent, nor once it ended', () => {
    const upload = {
      ...startedTransfer({
        transferId: '01JBQ2X00000000000000000U1',
        kind: 'agent',
        userId: USER,
        notebookId: null,
        notebookName: '',
        requestedAt: ago(10 * STALLED_AFTER_MS),
        total: 0,
      }),
    };
    expect(stalled(upload, Date.now())).toBe(false);
    expect(stalled({ ...upload, kind: 'export', status: 'ready' }, Date.now())).toBe(false);
    expect(stalled({ ...upload, kind: 'export' }, Date.now())).toBe(true);
  });
});

describe('a message delivered again after its worker was killed', () => {
  it('takes down the notebook the run before it started, and imports again into one', async () => {
    const transfers = new InMemoryTransferStore();
    const transferId = await startImport(transfers);
    const killed = killedImporter();
    void new RunImport(transfers, killed.importer, author()).execute(work(transferId));
    await killed.atKill;

    // The queue hands the message to another worker.
    const undone: string[] = [];
    const importer = {
      undo: async (notebookId: string) => void undone.push(notebookId),
      execute: async (input: {
        progress?: { started?(notebookId: string): Promise<void> } | undefined;
      }) => {
        await input.progress?.started?.('01JBQ2X000000000000000000N');
        return ok({
          importId: '01JBQ2X000000000000000000B',
          notebookId: '01JBQ2X000000000000000000N',
          status: 'imported' as const,
          folderCount: 1,
          noteCount: 1,
          guidance: false,
          templateCount: 0,
        });
      },
    };
    await new RunImport(transfers, importer, author()).execute(work(transferId));

    expect(undone).toEqual([STARTED_NOTEBOOK]);
    expect(await transfers.get(USER, transferId)).toMatchObject({
      status: 'ready',
      notebookId: '01JBQ2X000000000000000000N',
    });
  });

  it('does nothing once the transfer was read as interrupted', async () => {
    const transfers = new InMemoryTransferStore();
    const transferId = await startImport(transfers);
    await transfers.patch(USER, transferId, {
      status: 'failed',
      failure: INTERRUPTED,
      finishedAt: new Date().toISOString(),
    });
    let ran = false;
    await new RunExport(transfers, {
      execute: async () => {
        ran = true;
        throw new Error('never reached');
      },
    }).execute({ ...work(transferId), kind: 'export' });
    await new RunImport(
      transfers,
      {
        undo: async () => undefined,
        execute: async () => {
          ran = true;
          throw new Error('never reached');
        },
      },
      author(),
    ).execute(work(transferId));
    expect(ran).toBe(false);
  });
});

describe('the table the transfers live in', () => {
  /** A table that answers every write, keeping what it was asked. */
  function table() {
    const sent: Array<Record<string, unknown>> = [];
    const db = {
      send: async (command: { input: Record<string, unknown> }) => {
        sent.push(command.input);
        return {};
      },
    };
    return { db: db as unknown as ConstructorParameters<typeof DynamoTransferStore>[0], sent };
  }

  /** Every placeholder an update names is defined, and every one defined is named. */
  function consistent(input: Record<string, unknown>): void {
    const text = `${String(input['UpdateExpression'])} ${String(input['ConditionExpression'])}`;
    const used = new Set(text.match(/[#:][A-Za-z]+/g));
    const defined = [
      ...Object.keys((input['ExpressionAttributeNames'] as object) ?? {}),
      ...Object.keys((input['ExpressionAttributeValues'] as object) ?? {}),
    ];
    expect(new Set(defined)).toEqual(used);
  }

  it('beats only a running transfer, and ends one only as it was read', async () => {
    const { db, sent } = table();
    const store = new DynamoTransferStore(db, 'portability', SUBSCRIPTION);
    await store.beat(USER, 'T1', '2026-12-20T00:00:00.000Z');
    await store.settle(USER, 'T1', null, {
      status: 'failed',
      failure: INTERRUPTED,
      notebookId: null,
    });
    await store.settle(USER, 'T1', '2026-12-20T00:00:00.000Z', {
      status: 'failed',
      failure: INTERRUPTED,
    });

    expect(sent).toHaveLength(3);
    for (const input of sent) {
      consistent(input);
      // Under the subscription, as every key is (INV-01).
      expect((input['Key'] as { PK: string }).PK.startsWith(`S#${SUBSCRIPTION}#`)).toBe(true);
      expect(String(input['ConditionExpression'])).toContain('#status = :running');
    }
    expect(String(sent[1]?.['ConditionExpression'])).toContain(
      'attribute_not_exists(#heartbeatAt)',
    );
    expect(String(sent[2]?.['ConditionExpression'])).toContain('#heartbeatAt = :seen');
  });
});
