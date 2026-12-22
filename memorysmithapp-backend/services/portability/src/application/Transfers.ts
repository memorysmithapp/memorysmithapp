/**
 * The transfers of a person: starting one, reading it, downloading what it
 * produced and deleting it (RN-PRT-019, RN-PRT-020).
 *
 * Starting an export is a WRITE of two lines — a record and a message — and
 * nothing else: the work belongs to the worker, which is not bound to the 29
 * seconds of the API. What the interface polls is the record.
 */

import type { TableChoice } from '../domain/NotebookDocumentBuilder.js';
import {
  DomainError,
  err,
  Instant,
  ok,
  ulid,
  type Authorship,
  type Result,
} from '@memorysmithapp/kernel';
import {
  HEARTBEAT_INTERVAL_MS,
  INTERRUPTED,
  stalled,
  startedTransfer,
  type Transfer,
  type TransferOrigin,
  type TransferStore,
} from '../domain/Transfer.js';
import type { ArchiveStore } from './ExportNotebook.js';
import {
  freshUploadKey,
  refusalOf,
  type ImportJob,
  type ImportSelection,
  type ModelFill,
} from './ImportNotebook.js';

/** How long a download link lives. Issued at the moment of each download. */
const URL_TTL_SECONDS = 900;

/**
 * What the worker is told to do, and the only thing the queue carries.
 *
 * An export names the notebook it reads; an import names the upload it writes
 * from, the name the notebook will carry and what part of the document was
 * chosen (RN-PRT-017).
 */
/** Where a model notebook is, for the worker that copies it (#431). */
export interface ModelSourceRef {
  readonly subscriptionId: string;
  readonly notebookId: string;
  /** The owner of the model, as whom its notebook is read. */
  readonly ownerUserId: string;
  /**
   * The name of the model then, which the notebook's creation records as
   * where it came from (#446); a message queued before it carries none.
   */
  readonly name?: string | undefined;
}

export interface TransferWork {
  readonly subscriptionId: string;
  readonly userId: string;
  readonly transferId: string;
  /**
   * `finish` is the finish of an upload in parts (#480): joining the parts and
   * holding the whole to its hash take time a large file does not fit in the
   * 29 seconds of the API.
   */
  readonly kind: 'export' | 'import' | 'finish';
  readonly notebookId?: string | undefined;
  /**
   * An import that creates a notebook from a model (#359): the parameters it
   * declares and the values supplied, filled in before anything is written
   * (#354).
   */
  readonly fill?: ModelFill | undefined;
  /**
   * The model notebook such an import copies, where it is (#431): the worker
   * writes the notebook as it stands into `uploadKey` and imports it from
   * there. The API took it from the model the caller may read — their own, a
   * share or a catalog entry — never from the request (INV-02).
   */
  readonly modelSource?: ModelSourceRef | undefined;
  /**
   * What the transfer carries, or nothing for the whole notebook: an export
   * chooses now as an import already did (RN-PRT-017, RN-PRT-024).
   */
  readonly selection?: ImportSelection | null | undefined;
  /**
   * What an export carries of each table, by name, whatever the selection is
   * (#366, RN-PRT-057). Absent is every table with its rows.
   */
  readonly tables?: readonly TableChoice[] | undefined;
  readonly uploadKey?: string | undefined;
  readonly name?: string | undefined;
  /**
   * The subscription that holds the notebook an export reads, when it is not
   * the one the transfer belongs to: a notebook shared with the person who
   * asked (RN-ACC-027). The API took it from the accepted share, never from
   * the request; the archive is kept, and counted, where the transfer is.
   */
  readonly sourceSubscriptionId?: string | undefined;
  /**
   * Who every write of an import is attributed to, carried in the message
   * because the worker serves no request and has no token to read it from
   * (INV-07). The connector travels with it, so an import asked for through a
   * connector is recorded as that connector wrote it (RN-AGT-001).
   */
  readonly authorship?:
    { userId: string; agent: { clientId: string; clientName: string } | null } | undefined;
}

export interface TransferQueue {
  send(work: TransferWork): Promise<void>;
}

/** What the notebook is called and how many notes it holds, before any work. */
export interface NotebookBrief {
  /**
   * `sourceSubscriptionId` names the subscription that holds the notebook when
   * it is a notebook shared with the person asking (RN-ACC-027).
   */
  brief(
    notebookId: string,
  ): Promise<{ name: string; noteCount: number; sourceSubscriptionId?: string } | null>;
}

/** How much the plan still allows, joined where the two halves meet. */
export interface StorageBudget {
  current(): Promise<{ usedBytes: number; limitBytes: number }>;
}

export class StartExport {
  constructor(
    private readonly transfers: TransferStore,
    private readonly queue: TransferQueue,
    private readonly notebooks: NotebookBrief,
    private readonly budget: StorageBudget,
    private readonly subscriptionId: string,
    private readonly userId: string,
  ) {}

  async execute(input: {
    notebookId: string;
    /**
     * What the archive carries, or nothing for the whole notebook
     * (RN-PRT-024). The history is one item of it, and it is what makes an
     * archive survive the deletion of the notebook it describes (RN-PRT-022);
     * it also makes the archive larger, and a kept export counts towards the
     * storage of the plan (RN-SUB-021).
     */
    selection?: ImportSelection | null;
    /** What it carries of each table (#366, RN-PRT-057); absent is every table with its rows. */
    tables?: readonly TableChoice[] | undefined;
  }): Promise<Result<Transfer, DomainError>> {
    const brief = await this.notebooks.brief(input.notebookId);
    if (!brief) return err(DomainError.notFound('Notebook not found'));

    /**
     * A kept export occupies storage of the subscription (RN-SUB-021), so a
     * plan with no room refuses it BEFORE the work: an export that runs for
     * minutes and is then refused for room is worse than one never started.
     * What it will occupy is unknown until it is built, so what is checked is
     * that there is any room at all.
     */
    const budget = await this.budget.current();
    if (budget.usedBytes >= budget.limitBytes) {
      return err(
        DomainError.limitExceeded('The storage of this plan is full: delete something first'),
      );
    }

    const transfer = startedTransfer({
      transferId: ulid(),
      kind: 'export',
      userId: this.userId,
      notebookId: input.notebookId,
      notebookName: brief.name,
      requestedAt: Instant.now().toISOString(),
      // What it will read, which a selection narrows (RN-PRT-024).
      total: input.selection ? input.selection.notes.length : brief.noteCount,
    });
    await this.transfers.put(transfer);
    await this.queue.send({
      subscriptionId: this.subscriptionId,
      userId: this.userId,
      transferId: transfer.transferId,
      kind: 'export',
      notebookId: input.notebookId,
      selection: input.selection ?? null,
      ...(input.tables ? { tables: input.tables } : {}),
      ...(brief.sourceSubscriptionId ? { sourceSubscriptionId: brief.sourceSubscriptionId } : {}),
    });
    return ok(transfer);
  }
}

/**
 * Starting an import (RN-PRT-018). The file is already uploaded; what the API
 * does is record the job and hand the work over, because writing a notebook of
 * several hundred notes does not fit in the 29 seconds it is allowed to live.
 *
 * The name is checked here, before anything is written, for the same reason
 * the interface checks it as it is typed: a subscription holds each notebook
 * name once (RN-KNW-032), and finding out at the end of a long import is
 * finding out too late. The server stays the judge either way — the write
 * itself is what settles a name somebody took meanwhile.
 */
export class StartImport {
  constructor(
    private readonly transfers: TransferStore,
    private readonly queue: TransferQueue,
    private readonly subscriptionId: string,
    private readonly userId: string,
  ) {}

  async execute(input: {
    /** The upload to import; minted here for a notebook created from a model. */
    uploadKey?: string | undefined;
    /** The model notebook the worker copies into a fresh upload, instead of one (#431). */
    fromModel?: ModelSourceRef | undefined;
    name: string;
    selection: ImportSelection | null;
    /**
     * The file the person chose, as they see it in their own folder. The upload
     * is addressed by an identifier, which says nothing to anybody, and the
     * record is what Transfers reads back weeks later (#155).
     */
    fileName?: string | null;
    by: Authorship;
    /** A creation from a model: its parameters, filled in by the worker (#359). */
    fill?: ModelFill | undefined;
    /** Which model it came from, kept on the record as information only (#359). */
    origin?: TransferOrigin | undefined;
  }): Promise<Result<Transfer, DomainError>> {
    const uploadKey = input.fromModel ? freshUploadKey(this.subscriptionId) : input.uploadKey;
    if (!uploadKey?.startsWith(`s/${this.subscriptionId}/imports/`)) {
      return err(DomainError.notFound('Upload not found'));
    }
    if (input.name.trim().length === 0) {
      return err(DomainError.validation('An import needs a name for the notebook it creates'));
    }

    const transfer = startedTransfer({
      transferId: ulid(),
      kind: 'import',
      userId: this.userId,
      // There is no notebook yet: the import creates one, and the transfer
      // learns its identifier when the worker has written it.
      notebookId: null,
      notebookName: input.name.trim(),
      requestedAt: Instant.now().toISOString(),
      total: input.selection ? input.selection.notes.length : 0,
      fileName: input.fileName?.trim() ? input.fileName.trim().slice(0, 200) : null,
    });
    await this.transfers.put(input.origin ? { ...transfer, origin: input.origin } : transfer);
    await this.queue.send({
      subscriptionId: this.subscriptionId,
      userId: this.userId,
      transferId: transfer.transferId,
      kind: 'import',
      uploadKey,
      name: transfer.notebookName,
      selection: input.selection,
      ...(input.fill ? { fill: input.fill } : {}),
      ...(input.fromModel ? { modelSource: input.fromModel } : {}),
      authorship: {
        userId: input.by.user.value,
        agent: input.by.agent
          ? { clientId: input.by.agent.clientId, clientName: input.by.agent.clientName }
          : null,
      },
    });
    return ok(transfer);
  }
}

/**
 * What reading a transfer does with one found running with nobody behind it
 * (RN-PRT-099).
 */
export interface StallWatch {
  /**
   * Told of each transfer a read ended as interrupted, so whoever runs the
   * product sees which and when; the log of the worker says why it stopped.
   */
  interrupted?(transfer: Transfer): void;
  /**
   * Takes down the notebook an interrupted import had started, so an import
   * that failed leaves nothing (RN-PRT-014, RN-PRT-018).
   */
  abandon?(notebookId: string): Promise<void>;
}

/**
 * The transfer as it stands, an export or an import whose worker stopped
 * without saying how it ended — out of time, out of memory, or its message
 * gone to the dead-letter queue — ended here as failed, `INTERRUPTED`
 * (RN-PRT-099). Only if it is still as it was read: a worker heard from
 * meanwhile keeps its transfer.
 */
export async function settledIfStalled(
  transfers: TransferStore,
  transfer: Transfer,
  watch: StallWatch,
  nowMs: number = Instant.now().epochMillis,
): Promise<Transfer> {
  if (!stalled(transfer, nowMs)) return transfer;
  const changes: Partial<Transfer> = {
    status: 'failed',
    finishedAt: new Date(nowMs).toISOString(),
    failure: INTERRUPTED,
    // The notebook an import had started is taken down below: the transfer
    // names none.
    ...(transfer.kind === 'import' ? { notebookId: null } : {}),
  };
  const ended = await transfers.settle(
    transfer.userId,
    transfer.transferId,
    transfer.heartbeatAt ?? null,
    changes,
  );
  if (!ended) return (await transfers.get(transfer.userId, transfer.transferId)) ?? transfer;
  if (transfer.kind === 'import' && transfer.notebookId && watch.abandon) {
    // A notebook that cannot be taken down now is not a reason to say the
    // import is still running.
    await watch.abandon(transfer.notebookId).catch(() => undefined);
  }
  watch.interrupted?.(transfer);
  return { ...transfer, ...changes };
}

/**
 * The person read the notice of a transfer that ended (#454): kept on the
 * transfer, so it leaves the bell on every device. Only one that ended has a
 * notice to read; a running one is refused.
 */
export class MarkTransferRead {
  constructor(
    private readonly transfers: TransferStore,
    private readonly userId: string,
    private readonly watch: StallWatch = {},
  ) {}

  async execute(transferId: string): Promise<Result<void, DomainError>> {
    const read = await this.transfers.get(this.userId, transferId);
    if (!read) return err(DomainError.notFound('Transfer not found'));
    const found = await settledIfStalled(this.transfers, read, this.watch);
    if (found.status === 'running') {
      return err(DomainError.conflict('A transfer still running has no notice to read'));
    }
    if (!found.noticeRead) {
      await this.transfers.patch(this.userId, transferId, { noticeRead: true });
    }
    return ok(undefined);
  }
}

/**
 * Cancelling a transfer (RN-PRT-018). It asks, and the worker is what acts on
 * it: an import takes its notebook back down whole at the next note it was
 * about to write, which frees the name (RN-PRT-014, RN-KNW-033), and only then
 * ends as `cancelled`. Ending it here said cancelled while the notebook still
 * stood, and its name was not free yet (#455).
 */
export class CancelTransfer {
  constructor(
    private readonly transfers: TransferStore,
    private readonly userId: string,
    private readonly watch: StallWatch = {},
  ) {}

  async execute(transferId: string): Promise<Result<Transfer, DomainError>> {
    const read = await this.transfers.get(this.userId, transferId);
    if (!read) return err(DomainError.notFound('Transfer not found'));
    const found = await settledIfStalled(this.transfers, read, this.watch);
    if (found.status !== 'running') {
      return err(DomainError.conflict('That transfer has already ended'));
    }
    /**
     * An import is cancellable because it WRITES: stopping it takes the
     * notebook it had started back down. An export writes nothing anybody can
     * see until it ends, so there is nothing to undo and nothing to stop.
     */
    if (found.kind === 'agent') {
      return err(DomainError.conflict('An upload is not cancelled: deleting it throws it away'));
    }
    if (found.kind !== 'import') {
      return err(
        DomainError.conflict('An export cannot be cancelled: nothing of it is written yet'),
      );
    }
    if (found.cancelRequested) return ok(found);
    await this.transfers.patch(this.userId, transferId, { cancelRequested: true });
    return ok({ ...found, cancelRequested: true });
  }
}

export class ListTransfers {
  constructor(
    private readonly transfers: TransferStore,
    private readonly userId: string,
    /** Reads, from the store, how far an upload by URL got (RN-PRT-027). */
    private readonly observe: (transfer: Transfer) => Promise<Transfer> = async (t) => t,
    private readonly watch: StallWatch = {},
  ) {}

  async execute(): Promise<
    Result<{ transfers: Transfer[]; keptBytes: number; transitBytes: number }, DomainError>
  > {
    const [transfers, keptBytes, transit] = await Promise.all([
      this.transfers.list(this.userId),
      this.transfers.keptBytes(),
      this.transfers.transitUsage(),
    ]);
    return ok({
      // A version a model kept before #431 is not among the person's
      // transfers, though it counts in the storage as any kept export (#353);
      // nor is the import behind a notebook created from a model, which the
      // person did not transfer: they created a notebook (#445).
      transfers: await Promise.all(
        transfers
          .filter((transfer) => !transfer.model && !transfer.origin)
          .map(async (transfer) =>
            this.observe(await settledIfStalled(this.transfers, transfer, this.watch)),
          ),
      ),
      keptBytes,
      transitBytes: transit.bytes,
    });
  }
}

export class GetTransfer {
  constructor(
    private readonly transfers: TransferStore,
    private readonly userId: string,
    private readonly watch: StallWatch = {},
  ) {}

  async execute(transferId: string): Promise<Result<Transfer, DomainError>> {
    const found = await this.transfers.get(this.userId, transferId);
    // The transfer of somebody else is a key that does not exist under this
    // person, so it answers as missing and never as refused (INV-09).
    if (!found) return err(DomainError.notFound('Transfer not found'));
    // One the person waits on is never running forever (RN-PRT-099).
    return ok(await settledIfStalled(this.transfers, found, this.watch));
  }
}

/**
 * A link issued at the moment of the download, never one that was stored
 * (RN-PRT-019). A stored link is a link that has expired by the time somebody
 * comes back to it, which is exactly what made an export unreachable.
 */
export class DownloadTransfer {
  constructor(
    private readonly transfers: TransferStore,
    private readonly archives: ArchiveStore,
    private readonly userId: string,
  ) {}

  async execute(
    transferId: string,
  ): Promise<Result<{ downloadUrl: string; expiresAt: string }, DomainError>> {
    const found = await this.transfers.get(this.userId, transferId);
    if (!found || !found.key || found.status !== 'ready') {
      return err(DomainError.notFound('Transfer not found'));
    }
    const expiresAt = Instant.fromEpochMillis(Instant.now().epochMillis + URL_TTL_SECONDS * 1000);
    return ok({
      downloadUrl: await this.archives.presign(
        found.key,
        URL_TTL_SECONDS,
        `${found.notebookName}.notebook`,
      ),
      expiresAt: expiresAt.ok ? expiresAt.value.toISOString() : Instant.now().toISOString(),
    });
  }
}

/**
 * Deletes a transfer that ended: an export with its bytes and its place in the
 * quota, and an import with nothing but its record — it keeps no bytes, and the
 * notebook it created is a notebook like any other (RN-PRT-020, RN-PRT-026).
 *
 * An upload of an agent is deleted whether it ended or not, because deleting
 * it is the only thing that ends one: it has no deadline, and its parts and the
 * room it reserves go with its row (RN-PRT-028, RN-SUB-025).
 */
export class DeleteTransfer {
  constructor(
    private readonly transfers: TransferStore,
    private readonly archives: ArchiveStore,
    private readonly userId: string,
    /** Throws the bytes of an upload away, whatever it held. */
    private readonly discard: (transfer: Transfer) => Promise<void> = async () => undefined,
    private readonly watch: StallWatch = {},
  ) {}

  async execute(transferId: string): Promise<Result<void, DomainError>> {
    const read = await this.transfers.get(this.userId, transferId);
    if (!read) return err(DomainError.notFound('Transfer not found'));
    // A transfer nobody is running any more can be deleted (RN-PRT-099).
    const found = await settledIfStalled(this.transfers, read, this.watch);
    if (found.kind === 'agent') {
      await this.discard(found);
      await this.transfers.remove(this.userId, transferId);
      // A failed upload gave its room back when its finish failed.
      if (found.status === 'running') {
        await this.transfers.addTransitBytes(-found.bytes, found.notebookId);
      }
      return ok(undefined);
    }
    /**
     * Nothing with a worker behind it loses its record under the worker: a
     * running import is cancelled, which takes it back down whole (RN-PRT-018),
     * and its row goes once it has ended (RN-PRT-026).
     */
    if (found.status === 'running') {
      return err(DomainError.conflict('A running transfer is cancelled before it is deleted'));
    }

    /**
     * The bytes go first, and by the EXACT revision the worker wrote. An
     * export is written once and never overwritten, so its version is the
     * whole object: destroying it leaves no delete marker and no noncurrent
     * version, and it needs no listing of versions — which is what keeps this
     * within reach of a role that may not touch the revision of a note (INV-08).
     */
    if (found.key && found.versionId) {
      await this.archives.destroy(found.key, found.versionId);
    }
    await this.transfers.remove(this.userId, transferId);
    if (found.kind === 'export' && found.status === 'ready' && found.bytes > 0) {
      await this.transfers.addKeptBytes(-found.bytes, found.notebookId);
    }
    return ok(undefined);
  }
}

/**
 * The worker side: builds the archive of one export and records what happened
 * to it, whichever way it ended.
 *
 * Progress is written while the notes are read, but not on every note: a
 * notebook of a thousand notes would be a thousand writes for a number nobody
 * reads that often. It is written when the count moves by a step or when a
 * couple of seconds have passed, whichever comes first.
 */
export const PROGRESS_STEP = 25;
export const PROGRESS_INTERVAL_MS = 2_000;

export interface ExportRunner {
  execute(input: {
    notebookId: string;
    now: Instant;
    selection?: ImportSelection | null | undefined;
    report?: ((readNotes: number, totalNotes: number) => void) | undefined;
    modelVersion?: boolean | undefined;
  }): Promise<
    Result<{ key: string; versionId: string | null; noteCount: number; bytes: number }, DomainError>
  >;
}

/**
 * Says, on the record, that the worker is still at it (RN-PRT-099): once
 * before the work and every `HEARTBEAT_INTERVAL_MS` after, until the answer
 * is called. A beat that fails to be written is not a failed transfer.
 */
async function heartbeat(transfers: TransferStore, work: TransferWork): Promise<() => void> {
  const beat = () =>
    transfers
      .beat(work.userId, work.transferId, Instant.now().toISOString())
      .catch(() => undefined);
  await beat();
  const timer = setInterval(() => void beat(), HEARTBEAT_INTERVAL_MS);
  return () => clearInterval(timer);
}

export class RunExport {
  constructor(
    private readonly transfers: TransferStore,
    private readonly exporter: ExportRunner,
    private readonly unexpected: UnexpectedFailure = IGNORED,
  ) {}

  async execute(work: TransferWork): Promise<void> {
    const started = await this.transfers.get(work.userId, work.transferId);
    // A message delivered twice finds a transfer that already ended, and a
    // second run would write a second archive nothing points at.
    if (!started || started.status !== 'running') return;
    const stop = await heartbeat(this.transfers, work);
    try {
      await this.run(work);
    } finally {
      stop();
    }
  }

  private async run(work: TransferWork): Promise<void> {
    let lastWrite = Date.now();
    let lastDone = 0;
    const pending: Array<Promise<void>> = [];
    const report = (readNotes: number, totalNotes: number): void => {
      if (readNotes - lastDone < PROGRESS_STEP && Date.now() - lastWrite < PROGRESS_INTERVAL_MS) {
        return;
      }
      lastDone = readNotes;
      lastWrite = Date.now();
      pending.push(
        this.transfers
          .patch(work.userId, work.transferId, { done: readNotes, total: totalNotes })
          // A progress that failed to be written is not a failed export.
          .catch(() => undefined),
      );
    };

    try {
      const built = await this.exporter.execute({
        notebookId: work.notebookId ?? '',
        now: Instant.now(),
        selection: work.selection ?? null,
        ...(work.tables ? { tables: work.tables } : {}),
        report,
      });
      await Promise.all(pending);

      if (!built.ok) {
        await this.transfers.patch(work.userId, work.transferId, {
          status: 'failed',
          finishedAt: Instant.now().toISOString(),
          failure: built.error.code,
        });
        return;
      }

      await this.transfers.patch(work.userId, work.transferId, {
        status: 'ready',
        finishedAt: Instant.now().toISOString(),
        done: built.value.noteCount,
        total: built.value.noteCount,
        bytes: built.value.bytes,
        key: built.value.key,
        versionId: built.value.versionId,
      });
      // The kept export occupies storage of the subscription from here on
      // (RN-SUB-021), and the counter moves when the bytes exist and not when
      // somebody clicked.
      await this.transfers.addKeptBytes(built.value.bytes, work.notebookId ?? null);
    } catch (error) {
      this.unexpected(error);
      await this.transfers.patch(work.userId, work.transferId, {
        status: 'failed',
        finishedAt: Instant.now().toISOString(),
        failure: error instanceof Error ? error.message.slice(0, 200) : 'INTERNAL',
      });
    }
  }
}

/**
 * What the record cannot hold. A failure nobody foresaw is kept on the transfer
 * cut to 200 characters, which is where a sentence of the cloud provider names
 * the thing it refused: the one that started #148 reached the person ending
 * mid-word, at `perfo`. The worker serves no request and has nowhere to carry
 * an error out to, so it is handed to whoever runs the worker, whose log line
 * keeps what it was and where it was thrown — and never its message, which
 * may quote what the archive held.
 */
export type UnexpectedFailure = (error: unknown) => void;

const IGNORED: UnexpectedFailure = () => undefined;

/**
 * The worker side of an import: writes the notebook and records how far it got,
 * and answers the cancel the interface may have asked for (RN-PRT-018).
 */
export interface ImportRunner {
  /**
   * Takes down a notebook an import wrote, which is what a cancel discovered
   * after the fact needs (#153): the importer holds the writer, and the run of
   * the job is what learns too late.
   */
  undo(notebookId: string, by: Authorship): Promise<void>;
  execute(input: {
    uploadKey: string;
    name: string | null;
    by: Authorship;
    selection?: ImportSelection | null | undefined;
    fill?: ModelFill | undefined;
    /** The name of the model the notebook is created from, which its creation records (#446). */
    fromModel?: string | undefined;
    progress?:
      | {
          started?(notebookId: string): Promise<void>;
          wrote(written: number, total: number): Promise<void>;
          cancelled(): Promise<boolean>;
        }
      | undefined;
  }): Promise<Result<ImportJob, DomainError>>;
}

/**
 * Writes a model notebook, as it stands now, into the upload an import of a
 * notebook created from it reads (#431): the notebook without its history, the
 * way an export reads it, from the subscription the model is in.
 */
export interface ModelCopier {
  copy(source: ModelSourceRef, uploadKey: string): Promise<Result<void, DomainError>>;
}

export class RunImport {
  constructor(
    private readonly transfers: TransferStore,
    private readonly importer: ImportRunner,
    private readonly by: Authorship,
    private readonly unexpected: UnexpectedFailure = IGNORED,
    /** Absent where no model is copied: the harness of a test that does not exercise it. */
    private readonly models: ModelCopier | null = null,
  ) {}

  /**
   * Ends a transfer the person cancelled, once nothing of its notebook stands
   * (#455). A transfer deleted meanwhile stays deleted: a patch never creates.
   */
  private async endCancelled(work: TransferWork): Promise<void> {
    await this.transfers.patch(work.userId, work.transferId, {
      status: 'cancelled',
      finishedAt: Instant.now().toISOString(),
      notebookId: null,
    });
  }

  async execute(work: TransferWork): Promise<void> {
    const started = await this.transfers.get(work.userId, work.transferId);
    if (!started || started.status !== 'running') return;
    // Cancelled before the worker began: nothing was written, so nothing goes down.
    if (started.cancelRequested) {
      await this.endCancelled(work);
      return;
    }
    const stop = await heartbeat(this.transfers, work);
    try {
      /**
       * A notebook on a running import that this run did not start is what
       * a run before it left when it stopped without ending — out of time or
       * memory — and the message came back: it goes down before the import
       * starts again, so the import still leaves one notebook (RN-PRT-014,
       * RN-PRT-099).
       */
      if (started.notebookId) {
        await this.importer.undo(started.notebookId, this.by).catch(() => undefined);
        await this.transfers.patch(work.userId, work.transferId, { notebookId: null });
      }
      await this.run(work);
    } finally {
      stop();
    }
  }

  private async run(work: TransferWork): Promise<void> {
    let lastWrite = Date.now();
    let lastDone = 0;
    const progress = {
      /**
       * The notebook is recorded the moment it exists (RN-PRT-099): a run
       * that stops before it ends leaves the transfer naming what to take
       * down.
       */
      started: async (notebookId: string): Promise<void> => {
        await this.transfers.patch(work.userId, work.transferId, { notebookId });
      },
      wrote: async (written: number, total: number): Promise<void> => {
        if (written - lastDone < PROGRESS_STEP && Date.now() - lastWrite < PROGRESS_INTERVAL_MS) {
          return;
        }
        lastDone = written;
        lastWrite = Date.now();
        await this.transfers
          .patch(work.userId, work.transferId, { done: written, total })
          .catch(() => undefined);
      },
      /**
       * Read from the record, because the cancel is a write of the API on the
       * same record: the worker has no other way of hearing about it.
       */
      cancelled: async (): Promise<boolean> => {
        const now = await this.transfers.get(work.userId, work.transferId);
        // `cancelled` on the record is a cancel of the API before #455, while
        // a delivery replaces one function and not yet the other.
        return now === null || now.cancelRequested === true || now.status === 'cancelled';
      },
    };

    try {
      // A notebook created from a model is a copy of the model as it stands
      // when the work runs, and the copy is what the import reads (#431).
      if (work.modelSource) {
        const copied = this.models
          ? await this.models.copy(work.modelSource, work.uploadKey ?? '')
          : null;
        if (!copied?.ok) {
          await this.transfers.patch(work.userId, work.transferId, {
            status: 'failed',
            finishedAt: Instant.now().toISOString(),
            failure: copied ? refusalOf(copied.error) : 'NOT_FOUND',
          });
          return;
        }
      }

      const written = await this.importer.execute({
        uploadKey: work.uploadKey ?? '',
        name: work.name ?? null,
        by: this.by,
        selection: work.selection ?? null,
        ...(work.fill ? { fill: work.fill } : {}),
        ...(work.modelSource?.name ? { fromModel: work.modelSource.name } : {}),
        progress,
      });

      /**
       * A cancel that landed mid-import already ended the transfer, and the
       * notebook went down with it. One that landed AFTER the importer's last
       * look finds an import that finished, so what it has to undo is here:
       * returning alone left the notebook standing, with the name it took,
       * under a transfer that said it was cancelled (#153). The transfer
       * reads `cancelled` only now, with the notebook down (#455).
       */
      if (await progress.cancelled()) {
        if (written.ok) await this.importer.undo(written.value.notebookId, this.by);
        await this.endCancelled(work);
        return;
      }

      if (!written.ok) {
        await this.transfers.patch(work.userId, work.transferId, {
          status: 'failed',
          finishedAt: Instant.now().toISOString(),
          // The code and not the sentence: what reaches the person is read by
          // an interface that speaks two languages (RN-PRT-018).
          failure: refusalOf(written.error),
          // The importer took its notebook down (RN-PRT-014).
          notebookId: null,
        });
        return;
      }

      await this.transfers.patch(work.userId, work.transferId, {
        status: 'ready',
        finishedAt: Instant.now().toISOString(),
        done: written.value.noteCount,
        total: written.value.noteCount,
        notebookId: written.value.notebookId,
      });
    } catch (error) {
      this.unexpected(error);
      await this.transfers.patch(work.userId, work.transferId, {
        status: 'failed',
        finishedAt: Instant.now().toISOString(),
        failure: error instanceof Error ? error.message.slice(0, 200) : 'INTERNAL',
        notebookId: null,
      });
    }
  }
}
