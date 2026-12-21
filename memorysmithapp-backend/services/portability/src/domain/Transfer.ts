/**
 * A transfer: a notebook on its way out of the product, or a document on its
 * way in (RN-PRT-018, RN-PRT-019).
 *
 * Both used to run inside the request that asked for them, and the function
 * behind the API stops at 29 seconds, so a notebook large enough could neither
 * leave nor come back. A transfer is a **job with a status** instead: started
 * by the API, run by a worker, its progress recorded where the interface reads
 * it.
 *
 * It is also what makes an export **reachable a second time** (RN-PRT-020). The
 * archive used to be answered as a link of fifteen minutes and nothing listed
 * it, so the file became unreachable within the quarter of an hour and the
 * bucket threw it away the next day. An export is kept until whoever generated
 * it deletes it, it counts towards the storage of the subscription (RN-SUB-021),
 * and it survives the deletion of its notebook: it is a document, not a part of
 * the notebook.
 */

import type { ModelVersionMeta } from './NotebookModel.js';

/**
 * There was a fourth kind, `request`, a file an agent asked the person for
 * (#253). It was retired with `request_file` (#469): a record of it left in a
 * table is read by nothing but the job that discards it.
 */
export type TransferKind = 'export' | 'import' | 'agent';

/**
 * `running` is the only state a worker moves out of, and it moves out of it
 * once: a transfer ends as `ready`, `failed` or `cancelled` and stays there.
 *
 * An upload of an agent never reaches `ready` on the record: the moment it is
 * ready it is a file of the notebook, and the record goes (RN-PRT-028). It is
 * `running` while parts may still arrive — for days, if nobody sends them —
 * and `failed` when its finish found the bytes wrong.
 */
export type TransferStatus = 'running' | 'ready' | 'failed' | 'cancelled';

export interface Transfer {
  readonly transferId: string;
  readonly kind: TransferKind;
  readonly status: TransferStatus;
  /**
   * Whoever generated it, and the only person who sees it (RN-PRT-020). Other
   * members of the subscription may see less of that notebook than they do, and
   * a listing must never reveal a notebook somebody cannot see (INV-09).
   */
  readonly userId: string;
  readonly notebookId: string | null;
  /** The name of the notebook AS IT WAS, because the notebook may be gone. */
  readonly notebookName: string;
  /**
   * The file an IMPORT came from, as the person chose it, or nothing — a
   * transfer recorded before this was kept, and every export, whose file is
   * named after the notebook when it is downloaded (RN-PRT-019).
   */
  readonly fileName: string | null;
  readonly requestedAt: string;
  readonly finishedAt: string | null;
  /** How far it got: notes read for an export, notes written for an import. */
  readonly done: number;
  readonly total: number;
  readonly bytes: number;
  /** The archive, and the exact revision of it, so deleting destroys the bytes. */
  readonly key: string | null;
  readonly versionId: string | null;
  /** A code the interface turns into words in the language of the person. */
  readonly failure: string | null;
  /**
   * When the worker of an export or an import last said it was still at it
   * (#728): every `HEARTBEAT_INTERVAL_MS` while it runs. A running transfer
   * that has not said so for `STALLED_AFTER_MS` has no worker behind it any
   * more, and is read as failed (RN-PRT-099).
   */
  readonly heartbeatAt?: string | null | undefined;
  /**
   * The person marked the notice of its end as read (#454): kept on the
   * transfer, so the bell leaves it out on every device.
   */
  readonly noticeRead?: boolean | undefined;
  /**
   * The person asked to cancel this import (#455). It stays `running` until
   * its worker has taken the notebook down, and only then reads `cancelled`,
   * so a name an import reads as cancelled is already free (RN-KNW-033).
   */
  readonly cancelRequested?: boolean | undefined;
  /** What an upload of an agent is and where its parts are (RN-PRT-027); only on that kind. */
  readonly upload?: TransferUpload | undefined;
  /**
   * A version of a notebook model, as one created before #431 is recorded: an
   * export of the model notebook kept apart from the person's other exports.
   * A model has no versions since, and the job that deletes them finds them
   * by this; nothing writes it any more.
   */
  readonly model?: ModelVersionMeta | undefined;
  /**
   * The model a notebook was created from (#359), on the import that created
   * it: information only, which nothing depends on.
   */
  readonly origin?: TransferOrigin | undefined;
}

/** Which model an import created its notebook from. */
export interface TransferOrigin {
  readonly subscriptionId: string;
  readonly notebookId: string;
  /** The version it was created from, on a record written before #431. */
  readonly version?: number | undefined;
}

/**
 * An upload in parts (RN-PRT-027). The file it becomes is declared up front —
 * name, type, description, tags and path, as `keep_file` takes them — with the
 * size and the hash of the whole, which the finish holds the bytes to.
 *
 * Its parts live under the transfer, `s/{subscriptionId}/uploads/{transferId}/`,
 * and never under the notebook: the key names no notebook (INV-04), so the
 * purge of a deleted notebook does not reach them, and pointing the upload at
 * another notebook moves no byte (RN-PRT-029).
 */
export interface TransferUpload {
  readonly mimeType: string;
  readonly description: string;
  readonly tags: readonly string[];
  readonly path: string;
  /** What the file is for, in the words of the agent. */
  readonly purpose: string;
  /** The connector that started it, as the token names it, or `null` for a person. */
  readonly platform: string | null;
  /**
   * How the parts travel. Every upload goes by URL since #468; `inline` is read
   * only on an upload opened before it, kept to be discarded and never finished.
   */
  readonly transport: 'url' | 'inline';
  readonly sha256: string;
  readonly partSize: number;
  readonly partCount: number;
  /**
   * The multipart upload of the store, on an upload by URL: its parts reach the
   * store without passing through the API, so the store is what says which
   * arrived.
   */
  readonly multipartId: string | null;
  /**
   * The parts an upload opened inline before #468 holds, by number, each with
   * the exact revision it was written as — so discarding it destroys the bytes
   * rather than hiding them behind a delete marker. Empty on an upload by URL.
   */
  readonly parts: Readonly<Record<string, string>>;
  /**
   * The revision of the whole, once the parts were joined. A finish refused for
   * a reason that leaves the upload open — a name taken meanwhile, no room, the
   * notebook unavailable — keeps it, so asking again joins nothing twice.
   */
  readonly assembled: string | null;
  readonly lastPartAt: string | null;
  /**
   * When the finish was asked for, while the transfer worker joins the parts
   * and holds the whole to its hash (#480): it runs outside the API call, whose
   * 29 seconds a large file passes. `null` once it ended either way.
   */
  readonly finishing?: string | null | undefined;
  /**
   * The file the upload became, once the worker kept it: read once by the
   * finish or the status that asks for it, which then removes the record
   * (RN-PRT-028).
   */
  readonly kept?: KeptUpload | null | undefined;
  /** Why the last finish did not keep the file, for whoever asks next. */
  readonly refusal?: UploadRefusal | null | undefined;
}

/** The file an upload became. */
export interface KeptUpload {
  readonly fileId: string;
  readonly notebookId: string;
  readonly name: string;
  readonly bytes: number;
}

/** A refusal of the finish, as the error it was, kept on the record for the next ask. */
export interface UploadRefusal {
  readonly code: string;
  readonly message: string;
  readonly details?: unknown;
  /** A refusal a member may see as such, a 403 and not a 404 (INV-09). */
  readonly revealsExistence?: boolean | undefined;
}

/** The part size of an upload by URL: S3 asks at least 5 MiB of every part but the last. */
export const UPLOAD_URL_PART_BYTES = 8 * 1024 * 1024;

/** The prefix every part of one upload lives under. */
export function uploadPrefixOf(subscriptionId: string, transferId: string): string {
  return `s/${subscriptionId}/uploads/${transferId}/`;
}

/** Where the whole of an upload is assembled before it becomes a file. */
export function uploadAssemblyKeyOf(subscriptionId: string, transferId: string): string {
  return `${uploadPrefixOf(subscriptionId, transferId)}whole`;
}

/** Where one part of an upload opened inline before #468 was kept. */
export function uploadPartKeyOf(subscriptionId: string, transferId: string, part: number): string {
  return `${uploadPrefixOf(subscriptionId, transferId)}part-${part}`;
}

/** How often the worker of an export or an import says it is still at it (#728). */
export const HEARTBEAT_INTERVAL_MS = 60_000;

/**
 * How long a running export or import may go without its worker saying so
 * before it is read as failed (RN-PRT-099). The worker stops at 15 minutes,
 * and a message it did not finish comes back to another after the 16 minutes
 * the queue hides it for; this is past both, with a margin, so a transfer
 * whose message is merely waiting for its next delivery is never failed
 * under it.
 */
export const STALLED_AFTER_MS = 20 * 60_000;

/** The failure of a transfer whose worker stopped without saying how it ended (RN-PRT-099). */
export const INTERRUPTED = 'INTERRUPTED';

/**
 * Whether a transfer is running with nobody behind it (RN-PRT-099): an export
 * or an import still `running` whose worker last said so, or which was asked
 * for, longer than `STALLED_AFTER_MS` ago. It is what a worker that ran out of
 * time or memory, or a message that went to the dead-letter queue, leaves
 * behind. An upload of an agent is not: it runs for as long as its parts may
 * arrive, and its finish has a stale check of its own.
 */
export function stalled(transfer: Transfer, nowMs: number): boolean {
  if (transfer.status !== 'running') return false;
  if (transfer.kind !== 'export' && transfer.kind !== 'import') return false;
  const last = Date.parse(transfer.heartbeatAt ?? transfer.requestedAt);
  return Number.isFinite(last) && nowMs - last > STALLED_AFTER_MS;
}

/** What a transfer is when it starts, before a worker has touched it. */
export function startedTransfer(input: {
  transferId: string;
  kind: TransferKind;
  userId: string;
  notebookId: string | null;
  notebookName: string;
  requestedAt: string;
  total: number;
  fileName?: string | null;
}): Transfer {
  return {
    fileName: null,
    ...input,
    status: 'running',
    finishedAt: null,
    done: 0,
    bytes: 0,
    key: null,
    versionId: null,
    failure: null,
  };
}

/**
 * Where the transfers of a subscription live, and the counter of what its kept
 * exports occupy.
 *
 * A transfer is addressed by the person AND the identifier, which is the whole
 * of RN-PRT-020: asking for the transfer of somebody else is asking for a key
 * that does not exist, so it answers as missing rather than as refused.
 */
export interface TransferStore {
  put(transfer: Transfer): Promise<void>;
  get(userId: string, transferId: string): Promise<Transfer | null>;
  /** Newest first, which is how the panel and the page read them. */
  list(userId: string): Promise<Transfer[]>;
  patch(userId: string, transferId: string, changes: Partial<Transfer>): Promise<void>;
  /**
   * Says the worker of a running export or import is still at it, at `at`
   * (RN-PRT-099). A transfer that ended or went keeps what it was.
   */
  beat(userId: string, transferId: string, at: string): Promise<void>;
  /**
   * Ends a transfer found stalled (RN-PRT-099), only if it is still running
   * and its worker has not said anything since it was read (`heartbeatAt` is
   * still `seen`): a worker that came back meanwhile keeps its transfer.
   * Answers whether it ended it.
   */
  settle(
    userId: string,
    transferId: string,
    seen: string | null,
    changes: Partial<Transfer>,
  ): Promise<boolean>;
  remove(userId: string, transferId: string): Promise<void>;
  /** What the kept exports of the SUBSCRIPTION occupy (RN-SUB-021). */
  keptBytes(): Promise<number>;
  /**
   * Moves what the kept exports occupy by one export: its bytes, positive
   * when it is kept and negative when it is deleted, and the notebook it was
   * made of, so the space of the subscription can say which notebook its
   * exports are of (RN-SUB-024). The count moves by one with the sign.
   */
  addKeptBytes(delta: number, notebookId?: string | null): Promise<void>;
  /** How many exports are kept and what they occupy, whole and per notebook. */
  keptUsage(): Promise<KeptUsage>;
  /**
   * Moves what the open uploads reserve, by one upload: its declared size,
   * positive when it starts and negative when it ends either way, under the
   * notebook it is for (RN-SUB-025). The count moves by one with the sign.
   */
  addTransitBytes(delta: number, notebookId: string | null): Promise<void>;
  /** What the open uploads of the SUBSCRIPTION reserve, whole and per notebook. */
  transitUsage(): Promise<KeptUsage>;
}

/** What the kept exports of a subscription add up to (RN-SUB-024). */
export interface KeptUsage {
  readonly count: number;
  readonly bytes: number;
  /** Per notebook the exports were made of; a notebook long gone included. */
  readonly byNotebook: ReadonlyMap<string, { readonly count: number; readonly bytes: number }>;
}
