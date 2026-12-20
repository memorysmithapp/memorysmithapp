/**
 * THE composition root (ADR-005, INV-01).
 *
 * This is the one file that changes between the modular monolith and six
 * deployables. Contexts, aggregates, ports and folder structure are identical
 * in both shapes; what differs is who is wired to whom and over what.
 *
 * Two properties are enforced here and nowhere else:
 *
 *  1. REPOSITORIES ARE BUILT PER REQUEST, from the subscription in the token.
 *     There is no code path that builds one without a subscription, and the
 *     compiler is what says so (PE2).
 *  2. A PLATFORM SESSION CARRIES NO SUBSCRIPTION, so buildKnowledge() cannot
 *     even be called under it. The failure is a composition failure, not a
 *     role check (RN-SUB-016).
 */

import {
  bytesSupport,
  FILE_MIME_TYPES,
  PICTURE_MIME_TYPES,
  fileTypeOf,
  opensInBrowser,
  RESERVED_FRONTMATTER_KEYS,
  NOTEBOOK_DOCUMENT_ENTRY,
  notebookDocumentSchema,
  WORK_KIND_SPECS,
  WORK_NOTEBOOKLESS,
  WORK_PROFILE_STEP,
  WORK_NOTE_WRITES,
  WORK_SESSION_IDLE_MS,
  WORK_SESSION_INTENT_LIMIT,
  WORK_SESSION_OPEN_LIMIT,
} from '@memorysmithapp/contracts';
import type { NotebookDocument } from '@memorysmithapp/svc-portability/domain';
import type { DynamoDBDocumentClient } from '@aws-sdk/lib-dynamodb';
import type { S3Client } from '@aws-sdk/client-s3';
import { Role, SubscriptionContext } from '@memorysmithapp/kernel';
import {
  DynamoAvatarRepository,
  DynamoConnectorBindingRepository,
  DynamoOnboarding,
  DynamoPlatformAdmin,
  DynamoSubscriptionRepository,
  DynamoUserLinkRepository,
  DynamoShareRepository,
} from '@memorysmithapp/svc-access/adapters/dynamodb';
import { NULL_OUTBOX_SINK } from '@memorysmithapp/svc-access/adapters/items';
import { DynamoEnterprise } from '@memorysmithapp/svc-access/adapters/enterprise';
import {
  CachedRequestContext,
  ResolveRequestContext,
  type ResolvedContext,
} from '@memorysmithapp/svc-access/application/context';
import { ACCESS_LIMITS, StorageQuota } from '@memorysmithapp/svc-access/domain/values';
import type { PictureTypes } from '@memorysmithapp/svc-access/domain/ports';
import { DynamoNoteRepository } from '@memorysmithapp/svc-knowledge/adapters/notes';
import { DynamoContentSlotRepository } from '@memorysmithapp/svc-knowledge/adapters/slots';
import { DynamoFolderNumbers } from '@memorysmithapp/svc-knowledge/adapters/numbers';
import { DynamoNotebookRepository } from '@memorysmithapp/svc-knowledge/adapters/notebooks';
import { S3ContentStore } from '@memorysmithapp/svc-knowledge/adapters/content';
import { DynamoFileRepository } from '@memorysmithapp/svc-knowledge/adapters/files';
import { DynamoTableRepository } from '@memorysmithapp/svc-knowledge/adapters/tables';
import { SystemAwareTableRepository } from '@memorysmithapp/svc-knowledge/application/system-tables';
import { SpreadsheetReader } from '@memorysmithapp/svc-knowledge/adapters/sheets';
import { DynamoDashboardRepository } from '@memorysmithapp/svc-knowledge/adapters/dashboards';
import { DynamoWorkSessionRepository } from '@memorysmithapp/svc-knowledge/adapters/work-sessions';
import type { WorkSessionRules } from '@memorysmithapp/svc-knowledge/application/work-sessions';
import { S3FileStore } from '@memorysmithapp/svc-knowledge/adapters/file-store';
import type { FileTypes } from '@memorysmithapp/svc-knowledge/domain';
import { DynamoStorageMeter } from '@memorysmithapp/svc-knowledge/adapters/storage';
import type { StorageState } from '@memorysmithapp/svc-knowledge/domain';
import { DynamoAuditTrail } from '@memorysmithapp/svc-audit/adapters/trail';
import { S3RevisionReader } from '@memorysmithapp/svc-audit/adapters/content';
import { HISTORY_LIMIT, notebookHistoryOf } from '@memorysmithapp/svc-audit/domain';
import {
  DynamoContentIndex,
  DynamoFacetIndex,
  DynamoActivityLog,
  DynamoLinkGraph,
  DynamoStructureProjection,
} from '@memorysmithapp/svc-discovery/adapters/aws';
import {
  DynamoModelStore,
  DynamoTransferStore,
} from '@memorysmithapp/svc-portability/adapters/dynamo';
import type { ModelStore } from '@memorysmithapp/svc-portability/domain/model';
import type { ModelReading } from '@memorysmithapp/svc-portability/application/models';
import { KnowledgeExportSource } from './export-source.js';
import type { SubscriptionUsageQuery } from '@memorysmithapp/svc-access/adapters/http';
import { ReadStorageUsage } from '@memorysmithapp/svc-knowledge/application/usage';
import { noSubscription, SubscriptionUsageReport } from './usage.js';
import { KnowledgeSharedNotebooks, modelLicencesOf } from './shares.js';
import { DiscoveryNoteProjections } from './note-projections.js';

export interface Infrastructure {
  readonly db: DynamoDBDocumentClient;
  readonly s3: S3Client;
  readonly knowledgeTable: string;
  readonly accessTable: string;
  readonly auditTable: string;
  readonly discoveryTable: string;
  /** Where the transfers of each person live (RN-PRT-019, RN-PRT-020). */
  readonly portabilityTable: string;
  readonly contentBucket: string;
  /**
   * The host a link to a kept file or an export is answered on,
   * `https://files.{zone}` (#255). Only the API signs one; a worker that
   * signs nothing leaves it out.
   */
  readonly filesOrigin?: string;
}

/** Everything the Access routes need, for one request. */
export function buildAccess(infra: Infrastructure, context: SubscriptionContext | null) {
  const links = new DynamoUserLinkRepository(infra.db, infra.accessTable);
  const onboarding = new DynamoOnboarding(infra.db, infra.accessTable, NULL_OUTBOX_SINK);
  const platform = new DynamoPlatformAdmin(infra.db, infra.accessTable, NULL_OUTBOX_SINK);
  // The enterprise subscription, whose status governs every member's storage (#707).
  const enterprise = new DynamoEnterprise(infra.db, infra.accessTable, NULL_OUTBOX_SINK);

  // Subscription-scoped repositories only exist when there IS a subscription.
  const scoped = context
    ? {
        subscriptions: new DynamoSubscriptionRepository(
          context,
          infra.db,
          infra.accessTable,
          NULL_OUTBOX_SINK,
        ),
        connectors: buildConnectorBindings(infra, context),
        // The face of a person INSIDE this subscription (#168, RN-ACC-022):
        // keyed under the subscription like everything else, which is what
        // keeps INV-01 whole and opens no third exception of it.
        avatars: new DynamoAvatarRepository(context, infra.db, infra.accessTable),
      }
    : null;

  return { links, onboarding, platform, enterprise, scoped };
}

/**
 * Knowledge repositories. The signature is what carries the guarantee: it
 * takes a SubscriptionContext, so a platform session has nothing to pass.
 */
/**
 * The one entry of a `.notebook` archive, validated against the schema the
 * contracts package publishes before a byte of it is written (RN-PRT-011).
 *
 * It lives here because the schema is zod and neither `domain/` nor
 * `application/` may import it — and because the version of the specification
 * the build implements is a fact of the composition root, not of the export.
 */
export function serializeNotebookDocument(document: unknown): { entry: string; content: string } {
  return {
    entry: NOTEBOOK_DOCUMENT_ENTRY,
    content: JSON.stringify(notebookDocumentSchema.parse(document), null, 2),
  };
}

/**
 * Reads a notebook document, validated against the published schema. The mirror
 * of `serializeNotebookDocument`, and here for the same reason: the schema is zod
 * and neither `domain/` nor `application/` may import it (RN-PRT-014).
 */
export function parseNotebookDocument(json: string): NotebookDocument {
  return notebookDocumentSchema.parse(JSON.parse(json)) as NotebookDocument;
}

/**
 * The history of a model notebook as Audit summarizes its trail (#446): who
 * is never said here, only the connector, since the community reads it too.
 */
export function modelHistoryFrom(
  trail: Pick<DynamoAuditTrail, 'activityOf'>,
): ModelReading['history'] {
  return async (notebookId, since = null) => {
    const { changes, truncated } = notebookHistoryOf(
      (await trail.activityOf(notebookId, null, null)).map((event) => ({
        occurredAt: event.occurredAt.toISOString(),
        type: event.type,
        subject: event.subject,
        subjectId: event.subjectId,
        payload: event.payload,
        agent: event.authorship.agent?.clientName ?? null,
        agentProfile: event.authorship.agentProfile,
        at: event.authorship.at.toISOString(),
      })),
      HISTORY_LIMIT,
      since,
    );
    return { changes, truncated };
  };
}

/**
 * How a model notebook of this subscription is read where it is (#431): its
 * parts as an export reads them, and its history, with the connector of each
 * change and nothing else of who made it.
 */
export function buildModelReading(
  infra: Infrastructure,
  context: SubscriptionContext,
): ModelReading {
  const trail = new DynamoAuditTrail(infra.db, infra.auditTable, context.subscriptionId);
  return {
    source: new KnowledgeExportSource(buildKnowledge(infra, context)),
    history: modelHistoryFrom(trail),
  };
}

/**
 * How a model notebook another subscription holds is read, by the entry of the
 * community catalog that names it (#431): as its owner, in their subscription,
 * and nothing a request says reaches here (INV-02).
 */
export function buildModelReadingOf(
  infra: Infrastructure,
): (holder: { subscriptionId: string; ownerUserId: string }) => ModelReading {
  return (holder) => {
    const context = SubscriptionContext.fromClaims({
      sub: holder.ownerUserId,
      subscription_id: holder.subscriptionId,
      subscription_status: 'active',
    });
    if (!context.ok)
      throw new Error(`A model named an unusable subscription: ${context.error.message}`);
    return buildModelReading(infra, context.value);
  };
}

/** The models of a subscription (#353), beside its transfers. */
export function buildModels(infra: Infrastructure, context: SubscriptionContext): ModelStore {
  return new DynamoModelStore(infra.db, infra.portabilityTable, context.subscriptionId.value);
}

/**
 * Which types a notebook accepts, from the list the product publishes (#166).
 *
 * The same shape the reserved vocabulary takes: the domain and the application
 * of a context import the kernel and nothing else, so what the product decided
 * to accept is injected HERE, where knowing it is the job.
 */
/**
 * What a picture somebody uploads is allowed to be (#168). Three types, the
 * ones a browser draws without executing anything, and the bytes are read to
 * check the type declared over them, exactly as a file of a notebook is.
 */
export const PICTURE_CATALOGUE: PictureTypes = {
  accepted: PICTURE_MIME_TYPES,
  supports: (mimeType, bytes) => bytesSupport(mimeType, bytes),
};

export const FILE_TYPE_CATALOGUE: FileTypes = {
  accepted: FILE_MIME_TYPES,
  canonical: (mimeType) => fileTypeOf(mimeType)?.mimeType ?? null,
  supports: (mimeType, bytes) => bytesSupport(mimeType, bytes),
  // Whether a browser shows it on its own, which decides whether the file is
  // served inline and whether a card may offer to open it (#171).
  opens: (mimeType) => opensInBrowser(mimeType),
};

const SPREADSHEETS = new SpreadsheetReader();

/**
 * What a Work session is checked against (#577): the table of kinds of the
 * published language, which the connector and the interface read too, handed
 * to a domain that imports none of it.
 */
export const WORK_RULES: WorkSessionRules = {
  kinds: WORK_KIND_SPECS,
  noteWrites: WORK_NOTE_WRITES,
  notebookless: WORK_NOTEBOOKLESS,
  idleMs: WORK_SESSION_IDLE_MS,
  intentLimit: WORK_SESSION_INTENT_LIMIT,
  openLimit: WORK_SESSION_OPEN_LIMIT,
  profileStep: WORK_PROFILE_STEP,
};

export function buildKnowledge(infra: Infrastructure, context: SubscriptionContext) {
  const notebooks = new DynamoNotebookRepository(context, infra.db, infra.knowledgeTable);
  const notes = new DynamoNoteRepository(context, infra.db, infra.knowledgeTable);
  return {
    notebooks,
    notes,
    // The Guidance of a notebook and the Template of a folder, each an
    // aggregate of its own and locked on its own item (RN-KNW-044).
    slots: new DynamoContentSlotRepository(context, infra.db, infra.knowledgeTable),
    // The numbers each folder issues, one item per folder (RN-KNW-043).
    numbers: new DynamoFolderNumbers(context, infra.db, infra.knowledgeTable),
    content: new S3ContentStore(context, infra.s3, infra.contentBucket),
    // What a notebook keeps beside its notes: bytes with a name (#166). The
    // key is opaque like the key of a note, and carries no extension, because
    // the extension of a name decides nothing anywhere here.
    files: new DynamoFileRepository(context, infra.db, infra.knowledgeTable),
    fileStore: new S3FileStore(context, infra.s3, infra.contentBucket, infra.filesOrigin ?? null),
    fileTypes: FILE_TYPE_CATALOGUE,
    // A schema and its rows (#366): the schema in the notebook's partition,
    // the rows in one of the table's own.
    // Beside them, the system table (#517, ADR-031): a view of the notes,
    // built from what Discovery projected of them under the same subscription,
    // and written by nothing. A deployable that reaches no Discovery table, the
    // public catalog, sees the stored tables alone.
    tables: infra.discoveryTable
      ? new SystemAwareTableRepository(
          new DynamoTableRepository(context, infra.db, infra.knowledgeTable),
          {
            notebooks,
            notes,
            projections: new DiscoveryNoteProjections({
              graph: new DynamoLinkGraph(context.subscriptionId, infra.db, infra.discoveryTable),
              facets: new DynamoFacetIndex(context.subscriptionId, infra.db, infra.discoveryTable),
            }),
          },
        )
      : new DynamoTableRepository(context, infra.db, infra.knowledgeTable),
    // What reads the rows of a CSV or an Excel file the notebook keeps.
    sheets: SPREADSHEETS,
    // The dashboards drawn from the tables (#368).
    dashboards: new DynamoDashboardRepository(context, infra.db, infra.knowledgeTable),
    // The Work sessions of the connector (#577), checked against the one table of kinds.
    work: new DynamoWorkSessionRepository(context, infra.db, infra.knowledgeTable),
    workRules: WORK_RULES,
    storage: { current: () => readStorageBudget(infra, context) },
    // The one layer allowed to know which version of the specification the
    // product implements. The Notebook Context declares these names to the agent
    // (RN-AGT-025), and neither the domain nor the application reads a
    // specification to find them.
    reservedVocabulary: RESERVED_FRONTMATTER_KEYS,
  };
}

/**
 * The THREE halves of the budget, joined HERE and nowhere else: how much
 * content is stored is a Knowledge fact, how much the kept exports occupy is a
 * Portability one, and how much is allowed is an Access one. No context may
 * read the table of another, and joining them is exactly what a composition
 * root is for.
 *
 * A kept export counts because it is bytes the subscription asked to keep
 * (RN-SUB-021). What an import uploads does not: it is discarded the moment the
 * import ends, whichever way it ended (RN-PRT-014).
 *
 * A subscription that cannot be read falls back to the default quota rather
 * than to zero: a transient read failure must not present itself to the person
 * writing as "your plan is full".
 */
export async function readStorageBudget(
  infra: Infrastructure,
  context: SubscriptionContext,
): Promise<StorageState> {
  const meter = new DynamoStorageMeter(context, infra.db, infra.knowledgeTable);
  const platform = new DynamoPlatformAdmin(infra.db, infra.accessTable, NULL_OUTBOX_SINK);
  const transfers = buildTransfers(infra, context);
  const [usedBytes, keptBytes, transitBytes, subscription] = await Promise.all([
    meter.usedBytes(),
    transfers.keptBytes().catch(() => 0),
    // What the open uploads reserve counts from the moment one starts (RN-SUB-025).
    transfers
      .transitUsage()
      .then((usage) => usage.bytes)
      .catch(() => 0),
    platform.findById(context.subscriptionId).catch(() => null),
  ]);
  return {
    usedBytes: usedBytes + keptBytes + transitBytes,
    limitBytes: (subscription?.quota ?? StorageQuota.DEFAULT).bytes,
  };
}

/**
 * What fills the space of the subscription the token names (#197, RN-SUB-024),
 * assembled where the budget is and from the same halves: the content from
 * Knowledge, the kept exports from Portability and the quota from Access —
 * with `usedBytes` read through `readStorageBudget` itself, so the panel and
 * the session can never say two different numbers.
 */
export function buildSubscriptionUsage(
  infra: Infrastructure,
  context: SubscriptionContext | null,
): SubscriptionUsageQuery {
  if (!context) return { execute: async () => noSubscription() };
  return new SubscriptionUsageReport({
    resolve: async () => {
      const { scoped, enterprise } = buildAccess(infra, context);
      if (!scoped) return noSubscription();
      return new ResolveRequestContext(scoped.subscriptions, enterprise).execute(context);
    },
    knowledge: (ctx) =>
      new ReadStorageUsage({
        notebooks: new DynamoNotebookRepository(context, infra.db, infra.knowledgeTable),
        usage: new DynamoStorageMeter(context, infra.db, infra.knowledgeTable),
      }).execute({ ctx }),
    kept: () => buildTransfers(infra, context).keptUsage(),
    transit: () => buildTransfers(infra, context).transitUsage(),
    budget: () => readStorageBudget(infra, context),
  });
}

/** The transfers of one subscription: the exports it keeps and the imports. */
export function buildTransfers(
  infra: Infrastructure,
  context: SubscriptionContext,
): DynamoTransferStore {
  return new DynamoTransferStore(infra.db, infra.portabilityTable, context.subscriptionId.value);
}

/** Audit reads. Writing is the consumer's job, in its own deployable. */
export function buildAudit(infra: Infrastructure, context: SubscriptionContext) {
  return {
    trail: new DynamoAuditTrail(infra.db, infra.auditTable, context.subscriptionId),
    revisions: new S3RevisionReader(context.subscriptionId, infra.s3, infra.contentBucket),
  };
}

export function buildDiscovery(infra: Infrastructure, context: SubscriptionContext) {
  return {
    graph: new DynamoLinkGraph(context.subscriptionId, infra.db, infra.discoveryTable),
    facets: new DynamoFacetIndex(context.subscriptionId, infra.db, infra.discoveryTable),
    index: new DynamoContentIndex(context.subscriptionId, infra.db, infra.discoveryTable),
    structure: new DynamoStructureProjection(
      context.subscriptionId,
      infra.db,
      infra.discoveryTable,
    ),
    activity: new DynamoActivityLog(context.subscriptionId, infra.db, infra.discoveryTable),
  };
}

/** Stage 1 of authorization, cached for the declared five minutes. */
export function buildAuthorizer(
  infra: Infrastructure,
  context: SubscriptionContext,
): CachedRequestContext {
  const access = buildAccess(infra, context);
  if (!access.scoped) throw new Error('unreachable: a context was provided');
  return new CachedRequestContext(
    new ResolveRequestContext(access.scoped.subscriptions, access.enterprise),
    ACCESS_LIMITS.authorizerCacheSeconds,
  );
}

/**
 * The connector of each token of the connector proxy, under the subscription of
 * the token. Access owns it; the core reads it in process, where Access already
 * runs, and the proxy writes it through a route of Access (ADR-009).
 */
export function buildConnectorBindings(
  infra: Infrastructure,
  context: SubscriptionContext,
): DynamoConnectorBindingRepository {
  return new DynamoConnectorBindingRepository(
    context,
    infra.db,
    infra.accessTable,
    sessionDaysOf(process.env['SESSION_DAYS']),
  );
}

/**
 * The refresh token validity of the app clients, in days, which the delivery
 * passes as `SESSION_DAYS` (#707): a connector stays bound to its refresh
 * token exactly as long. Anything else than a whole number from 1 to 365,
 * nothing included, is the 30 days of a pool that declares none.
 */
export function sessionDaysOf(given: string | undefined): number {
  const days = Number(given);
  return Number.isInteger(days) && days >= 1 && days <= 365
    ? days
    : ACCESS_LIMITS.connectorRefreshTokenDays;
}

/** The role the session holds in the subscription, owner above every member. */
export function roleOf(resolved: ResolvedContext): Role {
  return resolved.isOwner ? Role.OWNER : resolved.role;
}

/**
 * The shares of notebooks between subscriptions (RN-ACC-024), and what Access
 * asks about the notebooks they open, answered from Knowledge. Built from no
 * context: the owner's side is reached with the owner's own context, and the
 * grantee's side by the person of the token (INV-01).
 */
export function buildShares(infra: Infrastructure) {
  const platform = new DynamoPlatformAdmin(infra.db, infra.accessTable, NULL_OUTBOX_SINK);
  return {
    shares: new DynamoShareRepository(infra.db, infra.accessTable, NULL_OUTBOX_SINK),
    notebooks: new KnowledgeSharedNotebooks(
      (context) => buildKnowledge(infra, context).notebooks,
      // A member's storage grants nothing while its enterprise subscription
      // grants nothing, and neither does a share of it (#707, RN-SUB-033).
      async (id) => {
        const found = await platform.findById(id);
        if (!found?.enterpriseId) return found?.status.name ?? null;
        const enterprise = await platform.findById(found.enterpriseId);
        return enterprise && !enterprise.grantsOperationalAccess
          ? enterprise.status.name
          : found.status.name;
      },
      // Whether a notebook is a model, and its licence (#355, #357).
      (context) => modelLicencesOf(buildModels(infra, context)),
    ),
  };
}
