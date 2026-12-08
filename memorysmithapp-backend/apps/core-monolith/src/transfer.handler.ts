/**
 * The transfer worker: a queue of jobs, and the work neither the API nor a
 * person should wait on (RN-PRT-019).
 *
 * It is a separate entrypoint on the same bundle for the same reason the relay
 * and the purge are: it is triggered by a queue rather than by a request, and
 * the 29 seconds of the API are exactly what it exists to escape. Building the
 * archive of a notebook means reading every note of it.
 *
 * Per subscription, FROM THE MESSAGE: the worker serves no request, so there is
 * no claim to take the subscription from (INV-02). The message is written by the
 * API, which took it from the token.
 */

import { DynamoDBClient } from '@aws-sdk/client-dynamodb';
import { DynamoDBDocumentClient } from '@aws-sdk/lib-dynamodb';
import { S3Client } from '@aws-sdk/client-s3';
import {
  FinishUpload,
  refuseFinish,
  RunFinish,
} from '@memorysmithapp/svc-portability/application/uploads';
import { S3PartStore } from '@memorysmithapp/svc-portability/adapters/s3';
import { fileKeeperFor } from './file-keeper.js';
import {
  AgentIdentity,
  Authorship,
  DomainError,
  err,
  Instant,
  NotebookId,
  ok,
  SubscriptionContext,
  UserId,
} from '@memorysmithapp/kernel';
import { ExportNotebook } from '@memorysmithapp/svc-portability/application';
import {
  RunExport,
  RunImport,
  type ModelCopier,
  type TransferWork,
} from '@memorysmithapp/svc-portability/application/transfers';
import { ImportNotebook } from '@memorysmithapp/svc-portability/application/import';
import { S3ArchiveStore, S3UploadStore } from '@memorysmithapp/svc-portability/adapters/s3';
import { zipStream } from '@memorysmithapp/svc-portability/adapters/zip';
import { KnowledgeNotebookWriter } from './import-writer.js';
import { AuditHistorySource } from './history-source.js';
import { ImportedTrailWriter } from './trail-writer.js';
import { DynamoAuditTrail } from '@memorysmithapp/svc-audit/adapters/trail';
import { S3RevisionReader } from '@memorysmithapp/svc-audit/adapters/content';
import {
  CreateNotebook,
  DeleteNotebook,
  PutGuidance,
  StyleNotebook,
  TagNotebook,
} from '@memorysmithapp/svc-knowledge/application/notebooks';
import { PutAgentProfile } from '@memorysmithapp/svc-knowledge/application/agent-profiles';
import {
  CreateFolder,
  PutTemplate,
  RestoreFolderNumber,
} from '@memorysmithapp/svc-knowledge/application/folders';
import { CreateNote } from '@memorysmithapp/svc-knowledge/application/notes';
import { KeepAssembledFile, KeepFile } from '@memorysmithapp/svc-knowledge/application/files';
import { CreateTable, InsertRows } from '@memorysmithapp/svc-knowledge/application/tables';
import { CreateDashboard } from '@memorysmithapp/svc-knowledge/application/dashboards';
import { ResolveRequestContext } from '@memorysmithapp/svc-access/application/context';
import { DynamoTransferStore } from '@memorysmithapp/svc-portability/adapters/dynamo';
import { KnowledgeExportSource } from './export-source.js';
import { contextThrough, openShareOf } from './shares.js';
import {
  annotate,
  correlationIdOfRecord,
  errorFieldsOf,
  observe,
  outcomeOfCode,
  type OperationStart,
} from '@memorysmithapp/observability';
import {
  buildAccess,
  buildKnowledge,
  buildModels,
  buildShares,
  parseNotebookDocument,
  serializeNotebookDocument,
  type Infrastructure,
} from './composition-root.js';
import { CarriedModel, RestoreModel } from '@memorysmithapp/svc-portability/application/models';

interface QueueEvent {
  Records?: Array<{
    body?: string;
    messageAttributes?: Record<string, { stringValue?: string } | undefined>;
  }>;
}

function required(name: string): string {
  const value = process.env[name];
  if (!value) throw new Error(`Missing required environment variable: ${name}`);
  return value;
}

const infra: Infrastructure = {
  db: DynamoDBDocumentClient.from(new DynamoDBClient({}), {
    marshallOptions: { removeUndefinedValues: true },
  }),
  s3: new S3Client({}),
  knowledgeTable: required('KNOWLEDGE_TABLE'),
  // An import writes as the person who asked for it, so the role they hold in
  // the subscription is read here, from the same place the API reads it.
  accessTable: required('ACCESS_TABLE'),
  /**
   * The trail it touches in both directions: an export may carry it
   * (RN-PRT-022) and an import brings it back (RN-PRT-023).
   */
  auditTable: required('AUDIT_TABLE'),
  /**
   * The projections it writes through nothing: they are fed by the events its
   * writes publish. It reads them for the system table alone (#517): an export
   * names it in a dashboard drawn from it, and an import checks such a
   * dashboard against the notes it just wrote, once projected.
   */
  discoveryTable: required('DISCOVERY_TABLE'),
  portabilityTable: required('PORTABILITY_TABLE'),
  contentBucket: required('CONTENT_BUCKET'),
};

/**
 * The context of the subscription the message names. It carries the person who
 * asked, because everything an export reads it reads as them.
 */
function contextOf(work: TransferWork): SubscriptionContext {
  const context = SubscriptionContext.fromClaims({
    sub: work.userId,
    subscription_id: work.subscriptionId,
    subscription_status: 'active',
  });
  if (!context.ok)
    throw new Error(`A transfer named an unusable subscription: ${context.error.message}`);
  return context.value;
}

/**
 * Who every write of an import is attributed to (INV-07). The worker serves no
 * request, so it is rebuilt from the message the API wrote, connector included:
 * an import asked for through a connector is recorded as that connector wrote
 * it (RN-AGT-001).
 */
function authorshipOf(work: TransferWork): Authorship {
  const user = UserId.create(work.authorship?.userId ?? work.userId);
  if (!user.ok) throw new Error(`An import named an unusable author: ${user.error.message}`);

  let agent: AgentIdentity | null = null;
  const named = work.authorship?.agent ?? null;
  if (named) {
    const identity = AgentIdentity.create(named.clientId, named.clientName);
    if (!identity.ok) throw new Error(`An import named an unusable connector`);
    agent = identity.value;
  }

  return Authorship.create(user.value, agent, Instant.now());
}

/**
 * What an import writes with: the ordinary Knowledge use cases, so the quota,
 * the limits and the events of an import are the ones of any other write.
 *
 * The role the person holds in the subscription is resolved here, as the API
 * resolves it: a member who may not write has an import refused on its first
 * write, exactly as they would anywhere else.
 */
async function writerFor(context: SubscriptionContext): Promise<KnowledgeNotebookWriter> {
  const { scoped } = buildAccess(infra, context);
  if (!scoped) throw new Error('unreachable: the worker was given a subscription');
  const resolved = await new ResolveRequestContext(scoped.subscriptions).execute(context);
  if (!resolved.ok) throw new Error(`An import could not be authorised: ${resolved.error.message}`);

  const knowledge = buildKnowledge(infra, context);
  return new KnowledgeNotebookWriter(
    {
      createNotebook: new CreateNotebook(knowledge),
      putGuidance: new PutGuidance(knowledge),
      putAgentProfile: new PutAgentProfile(knowledge),
      styleNotebook: new StyleNotebook(knowledge),
      tagNotebook: new TagNotebook(knowledge),
      createFolder: new CreateFolder(knowledge),
      putTemplate: new PutTemplate(knowledge),
      restoreFolderNumber: new RestoreFolderNumber(knowledge),
      createNote: new CreateNote(knowledge),
      keepFile: new KeepFile(knowledge),
      keepAssembledFile: new KeepAssembledFile(knowledge),
      createTable: new CreateTable(knowledge),
      insertRows: new InsertRows(knowledge),
      createDashboard: new CreateDashboard(knowledge),
      deleteNotebook: new DeleteNotebook(knowledge),
    },
    resolved.value,
    context.subscriptionId,
    // Where a revision of the past lands, when a history comes back with the
    // notebook (RN-PRT-023).
    knowledge.content,
  );
}

/**
 * Where an export reads its notebook: the subscription of the transfer, or —
 * for a notebook shared with the person who asked — the one that holds it,
 * reached only through a share that is still accepted when the work runs
 * (RN-ACC-027). A share revoked meanwhile fails the export instead of reading
 * a notebook the person no longer reaches.
 */
async function sourceOf(
  work: TransferWork,
  context: SubscriptionContext,
): Promise<SubscriptionContext> {
  if (!work.sourceSubscriptionId || work.sourceSubscriptionId === work.subscriptionId) {
    return context;
  }
  const notebookId = NotebookId.create(work.notebookId ?? '');
  if (!notebookId.ok) throw new Error('An export of a shared notebook named no notebook');
  const share = await openShareOf(context.userId, notebookId.value, buildShares(infra));
  if (!share || share.ownerSubscriptionId.value !== work.sourceSubscriptionId) {
    throw new Error('The notebook is no longer shared with the person who asked for its export');
  }
  return contextThrough(share);
}

/** Whether the person a transfer runs as owns its subscription, who alone declares a model (RN-PRT-033). */
async function ownsSubscription(context: SubscriptionContext): Promise<boolean> {
  const { scoped } = buildAccess(infra, context);
  if (!scoped) return false;
  const resolved = await new ResolveRequestContext(scoped.subscriptions).execute(context);
  return resolved.ok && resolved.value.isOwner;
}

/** The model a notebook of this subscription is declared as, as its export carries it (#397). */
function carriedModelOf(source: SubscriptionContext): CarriedModel {
  return new CarriedModel({ models: buildModels(infra, source) });
}

/**
 * Writes a model notebook as it stands into the upload an import of a notebook
 * created from it reads (#431): the notebook without its history and without
 * its model, read as its owner in the subscription it is in, which the API took
 * from the model the caller may read and never from the request (INV-02).
 */
function modelCopierFor(work: TransferWork): ModelCopier {
  return {
    copy: async (source, uploadKey) => {
      const holder = SubscriptionContext.fromClaims({
        sub: source.ownerUserId,
        subscription_id: source.subscriptionId,
        subscription_status: 'active',
      });
      if (!holder.ok) return err(DomainError.notFound('Model not found'));
      const copied = await new ExportNotebook(
        new KnowledgeExportSource(buildKnowledge(infra, holder.value)),
        new S3ArchiveStore(infra.s3, infra.contentBucket),
        zipStream,
        work.subscriptionId,
        serializeNotebookDocument,
      ).execute({ notebookId: source.notebookId, now: Instant.now(), modelCopyAt: uploadKey });
      return copied.ok ? ok() : copied;
    },
  };
}

/**
 * Who asked for the transfer and under which request, for its log line: the
 * kind of the job is the operation, and nothing of what it carries — no name,
 * no selection — goes on the line.
 */
function startOf(work: TransferWork, correlationId: string | undefined): OperationStart {
  const agent = work.authorship?.agent ?? null;
  return {
    operation: work.kind,
    correlationId,
    subscriptionId: work.subscriptionId,
    userId: work.authorship?.userId ?? work.userId,
    channel: agent ? 'mcp' : 'web',
    ...(agent ? { agentClient: agent.clientName } : {}),
  };
}

/** A failure the run kept on the transfer rather than threw, told to the line of the job. */
function unexpected(error: unknown): void {
  annotate({ outcome: 'error', ...errorFieldsOf(error) });
}

export async function handler(event: QueueEvent): Promise<void> {
  for (const record of event.Records ?? []) {
    const work = JSON.parse(record.body ?? '{}') as TransferWork;
    await observe(startOf(work, correlationIdOfRecord(record)), async () => {
      await run(work);
      await tellFailure(work);
    });
  }
}

/**
 * A transfer the run ended as failed is said by the line of its job (#453):
 * the run keeps its reason on the record, which the person may delete, and a
 * line that said `ok` left nothing of why. A reason that is a code of the
 * taxonomy is logged as it is; anything else was unforeseen, and `unexpected`
 * already told it.
 */
async function tellFailure(work: TransferWork): Promise<void> {
  const transfers = new DynamoTransferStore(infra.db, infra.portabilityTable, work.subscriptionId);
  const ended = await transfers.get(work.userId, work.transferId).catch(() => null);
  if (ended?.status !== 'failed') return;
  const code = ended.failure ?? '';
  if (/^[A-Z][A-Z_]*$/.test(code)) annotate({ outcome: outcomeOfCode(code), errorCode: code });
}

/**
 * The finish of an upload in parts (#480): the parts joined, the whole held to
 * its hash and its type, and the file kept, as the person who asked for it —
 * into their own notebook or one shared with them, as the API reaches it.
 */
async function finish(work: TransferWork, transfers: DynamoTransferStore): Promise<void> {
  const context = contextOf(work);
  const { scoped } = buildAccess(infra, context);
  if (!scoped) throw new Error('unreachable: the worker was given a subscription');
  const resolved = await new ResolveRequestContext(scoped.subscriptions).execute(context);
  const by = authorshipOf(work);
  if (!resolved.ok) {
    // The person may no longer write here: the finish is refused, as the API would.
    await refuseFinish(transfers, work.userId, work.transferId, resolved.error);
    return;
  }
  const keeper = fileKeeperFor(infra, buildShares(infra), {
    ctx: resolved.value,
    subscription: context,
    authorship: ok(by),
    subscriptionRole: resolved.value.role,
  });
  // The parts are joined and read, never signed, here.
  const parts = new S3PartStore(infra.s3, infra.s3, infra.contentBucket, '');
  await new RunFinish(
    transfers,
    new FinishUpload(transfers, parts, keeper, work.subscriptionId, work.userId),
    work.userId,
  ).execute(work.transferId, by);
}

async function run(work: TransferWork): Promise<void> {
  const context = contextOf(work);

  const transfers = new DynamoTransferStore(infra.db, infra.portabilityTable, work.subscriptionId);

  if (work.kind === 'finish') {
    await finish(work, transfers);
    return;
  }

  /**
   * The trail of THIS subscription, read for an export that carries the
   * history and written for an import that brings one back (RN-PRT-022,
   * RN-PRT-023).
   */
  const trail = new DynamoAuditTrail(infra.db, infra.auditTable, context.subscriptionId);

  if (work.kind === 'import') {
    const importer = new ImportNotebook(
      new S3UploadStore(infra.s3, infra.contentBucket),
      await writerFor(context),
      parseNotebookDocument,
      work.subscriptionId,
      new ImportedTrailWriter(trail, work.subscriptionId),
      work.transferId,
      // The model the document carries, declared again here (#397).
      new RestoreModel(
        { models: buildModels(infra, context) },
        {
          subscriptionId: work.subscriptionId,
          userId: work.userId,
          isOwner: await ownsSubscription(context),
        },
      ),
    );
    await new RunImport(
      transfers,
      importer,
      authorshipOf(work),
      unexpected,
      modelCopierFor(work),
    ).execute(work);
    return;
  }

  const source = await sourceOf(work, context);
  const exporter = new ExportNotebook(
    new KnowledgeExportSource(buildKnowledge(infra, source)),
    // The archive is kept, and counted, where the transfer is: under the
    // person who asked, whoever holds the notebook (RN-ACC-027).
    new S3ArchiveStore(infra.s3, infra.contentBucket),
    zipStream,
    work.subscriptionId,
    serializeNotebookDocument,
    new AuditHistorySource(
      source === context
        ? trail
        : new DynamoAuditTrail(infra.db, infra.auditTable, source.subscriptionId),
      new S3RevisionReader(source.subscriptionId, infra.s3, infra.contentBucket),
    ),
    carriedModelOf(source),
  );
  await new RunExport(transfers, exporter, unexpected).execute(work);
}
