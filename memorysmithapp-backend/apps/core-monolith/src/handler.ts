/**
 * Lambda entrypoint of the core deployable: the one place that knows this runs
 * on Lambda, and the one place that wires the AWS-backed adapters.
 *
 * Everything above it is transport-agnostic, which is what makes the same code
 * run under `vitest` against in-memory adapters and under Lambda against
 * DynamoDB and S3.
 */

import type { Context } from 'hono';
import { handle } from 'hono/aws-lambda';
import { currentCorrelationId, writeOperation } from '@memorysmithapp/observability';
import {
  deploymentFromVariables,
  EDGE_SECRET_VARIABLE,
  guardedByEdge,
} from '@memorysmithapp/contracts';
import { DynamoDBClient } from '@aws-sdk/client-dynamodb';
import { DynamoDBDocumentClient } from '@aws-sdk/lib-dynamodb';
import { S3Client } from '@aws-sdk/client-s3';
import {
  DomainError,
  NoteId,
  NotebookId,
  ok,
  SubscriptionId,
  type SubscriptionContext,
} from '@memorysmithapp/kernel';
import { CognitoTokenVerifier } from '@memorysmithapp/svc-access/adapters/auth';
import type { AccessRequest, AccessUseCases } from '@memorysmithapp/svc-access/adapters/http';
import {
  GetSession,
  RequestSubscription,
  SwitchActiveSubscription,
} from '@memorysmithapp/svc-access/application/onboarding';
import {
  ChangePassword,
  ChooseLanguage,
  EditProfile,
  pictureUrlOf,
  ReadProfile,
  RecordWelcome,
  SetProfilePicture,
} from '@memorysmithapp/svc-access/application/account';
import { CognitoAccountDirectory } from '@memorysmithapp/svc-access/adapters/cognito';
import { CountFreeRequest } from '@memorysmithapp/svc-access/application/free';
import { DynamoFreeSubscription } from '@memorysmithapp/svc-access/adapters/free';
import { NULL_OUTBOX_SINK } from '@memorysmithapp/svc-access/adapters/items';
import { editionOf, freeUseCasesOf, noticesOf } from './free.js';
import { enterpriseUseCasesOf, joinEnterpriseOf } from './enterprise.js';
import {
  ListPlatformQueue,
  ReviewSubscription,
} from '@memorysmithapp/svc-access/application/platform';
import {
  BindConnector,
  ConnectorOfSession,
  RebindConnector,
  ListConnections,
  DisconnectConnection,
  RefuseDisconnected,
  ResolveAuthorship,
} from '@memorysmithapp/svc-access/application/connectors';
import {
  ChangeMemberRole,
  ListMembers,
  RemoveMember,
  TransferOwnership,
} from '@memorysmithapp/svc-access/application/members';
import type {
  KnowledgeRequest,
  KnowledgeUseCases,
} from '@memorysmithapp/svc-knowledge/adapters/http';
import {
  ClearMemberCeilings,
  ClearNotebookRoleLimit,
  CreateNotebook,
  DeleteGuidance,
  DeleteNotebook,
  GetNotebook,
  GetNotebookContext,
  ListNotebooks,
  PutGuidance,
  RenameNotebook,
  StyleNotebook,
  SetNotebookRoleLimit,
  TagNotebook,
} from '@memorysmithapp/svc-knowledge/application/notebooks';
import {
  ListCommunityPersonalTags,
  ListPersonalTags,
  SetCommunityPersonalTags,
  SetPersonalTags,
} from '@memorysmithapp/svc-knowledge/application/personal-tags';
import { DynamoPersonalTagStore } from '@memorysmithapp/svc-knowledge/adapters/personal-tags';
import { DynamoNotebookOutbox } from '@memorysmithapp/svc-knowledge/adapters/notebook-outbox';
import {
  CreateFolder,
  DeleteTemplate,
  NextNumber,
  RestoreFolderNumber,
  GetTemplate,
  PatchFolder,
  PutTemplate,
  RemoveFolder,
  ReorderFolder,
} from '@memorysmithapp/svc-knowledge/application/folders';
import {
  CreateNote,
  ArchiveNote,
  DeleteNote,
  UnarchiveNote,
  ListNotes,
  MoveNote,
  ReadNote,
  ReorderNote,
  UpdateNote,
} from '@memorysmithapp/svc-knowledge/application/notes';
import {
  DeleteFile,
  KeepAssembledFile,
  KeepFile,
  LinkToFile,
  ListFiles,
} from '@memorysmithapp/svc-knowledge/application/files';
import {
  AlterTable,
  CreateTable,
  DeleteRows,
  DeleteTable,
  GetTable,
  InsertRows,
  ListTables,
  QueryTable,
  UpdateRows,
} from '@memorysmithapp/svc-knowledge/application/tables';
import { ImportTableRows } from '@memorysmithapp/svc-knowledge/application/table-imports';
import {
  ListDashboards,
  CreateDashboard,
  GetDashboard,
  UpdateDashboard,
  DeleteDashboard,
  ReadDashboardData,
} from '@memorysmithapp/svc-knowledge/application/dashboards';
import {
  AddWorkIntent,
  BeginWorkSession,
  CheckWorkWrite,
  FinishWorkSession,
  GetWorkSession,
  ListNotebookWorkSessions,
  RecordWorkCall,
  holdsOpenWorkSession,
} from '@memorysmithapp/svc-knowledge/application/work-sessions';
import {
  DeleteAgentProfile,
  GetAgentProfile,
  ListAgentProfiles,
  PutAgentProfile,
} from '@memorysmithapp/svc-knowledge/application/agent-profiles';
import { DynamoWorkSessionRepository } from '@memorysmithapp/svc-knowledge/adapters/work-sessions';
import type { AuditUseCases } from '@memorysmithapp/svc-audit/adapters/http';
import {
  GetNoteHistory,
  GetNotebookActivity,
  GetNotebookHistory,
  ReadRevision,
} from '@memorysmithapp/svc-audit/application';
import type { DiscoveryUseCases } from '@memorysmithapp/svc-discovery/adapters/http';
import type { SearchMeasure } from '@memorysmithapp/svc-discovery/domain';
import {
  Backlinks,
  NoteLinks,
  NotebookNames,
  AttachmentUses,
  TableUses,
  ResolveLinkTarget,
  GetFacetStats,
  GetNoteFacets,
  ReadActivity,
  RecordActivity,
  RelatedNotes,
  SearchNotes,
  NotebookGraphQuery,
  NotebookHealth,
} from '@memorysmithapp/svc-discovery/application/queries';
import type {
  PortabilityRequest,
  PortabilityUseCases,
} from '@memorysmithapp/svc-portability/adapters/http';
import {
  CreateFromModel,
  DeclareModel,
  ForgetModel,
  GetModel,
  ListModels,
  ReadModelHistory,
  ViewModel,
  type ModelCaller,
  type ModelDependencies,
  type ModelSources,
  type OwnNotebooks,
} from '@memorysmithapp/svc-portability/application/models';
import type { Transfer } from '@memorysmithapp/svc-portability/domain/transfer';
import { Email } from '@memorysmithapp/svc-access/domain/values';
import {
  CancelTransfer,
  MarkTransferRead,
  DeleteTransfer,
  DownloadTransfer,
  GetTransfer,
  ListTransfers,
  StartExport,
  StartImport,
  type StallWatch,
} from '@memorysmithapp/svc-portability/application/transfers';
import {
  SqsPreviewQueue,
  SqsPrintQueue,
  SqsTransferQueue,
} from '@memorysmithapp/svc-portability/adapters/sqs';
import { S3PrintStore } from '@memorysmithapp/svc-portability/adapters/prints';
import { S3PreviewStore } from '@memorysmithapp/svc-portability/adapters/previews';
import { GetPrint, StartPrint } from '@memorysmithapp/svc-portability/application/prints';
import { GetPreview, StartPreview } from '@memorysmithapp/svc-portability/application/previews';
import { SQSClient } from '@aws-sdk/client-sqs';
import {
  ImportFromExport,
  PrepareImport,
  type NotebookWriter,
} from '@memorysmithapp/svc-portability/application/import';
import { KnowledgeNotebookWriter } from './import-writer.js';
import { fileKeeperFor } from './file-keeper.js';
import {
  S3ArchiveStore,
  S3PartStore,
  S3UploadStore,
} from '@memorysmithapp/svc-portability/adapters/s3';
import {
  BeginUpload,
  discardUpload,
  GetUploadStatus,
  LinkUpload,
  ListUploads,
  ObserveUpload,
  RequestFinish,
  type FileKeeper,
} from '@memorysmithapp/svc-portability/application/uploads';
import { createApp } from './app.js';
import { DynamoCatalogStore } from '@memorysmithapp/svc-portability/adapters/catalog';
import { DynamoModelStore } from '@memorysmithapp/svc-portability/adapters/dynamo';
import {
  CreateFromCatalog,
  PublicationOf,
  PublishModel,
  ReadCatalogModel,
  WithdrawModel,
  refreshPublication,
  type CatalogReading,
} from '@memorysmithapp/svc-portability/application/catalog';
import {
  CloudFrontCatalogCache,
  DynamoSubscriptionAccess,
  forgetPublication,
  NO_EDGE_CACHE,
  closedCatalog,
  communityOf,
  platformCatalogUseCasesOf,
  publicCatalogUseCasesOf,
} from './catalog.js';
import {
  buildAccess,
  buildConnectorBindings,
  sessionDaysOf,
  buildAudit,
  buildDiscovery,
  buildKnowledge,
  WORK_RULES,
  buildModels,
  buildModelReading,
  buildModelReadingOf,
  buildShares,
  buildSubscriptionUsage,
  buildTransfers,
  PICTURE_CATALOGUE,
  readStorageBudget,
  roleOf,
  type Infrastructure,
} from './composition-root.js';
import { archivedContentRefusal } from './archived-content.js';
import { KnowledgeNoteCatalog } from './note-catalog.js';
import {
  contextThrough,
  DeleteNotebookAndShares,
  modelSourcesOf,
  openShared,
  openShareOf,
  memberInvitationUseCasesOf,
  shareUseCasesOf,
} from './shares.js';
import {
  MemberInvitations,
  RefuseInvitations,
} from '@memorysmithapp/svc-access/application/member-invitations';
import { DynamoMemberInvitations } from '@memorysmithapp/svc-access/adapters/member-invitations';
import { GetTimeline } from '@memorysmithapp/svc-audit/adapters/http';
import { timelineDependenciesOf, timelineSourcesOf } from './timeline.js';
import { DynamoAuditTrail } from '@memorysmithapp/svc-audit/adapters/trail';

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
  accessTable: required('ACCESS_TABLE'),
  auditTable: required('AUDIT_TABLE'),
  discoveryTable: required('DISCOVERY_TABLE'),
  portabilityTable: required('PORTABILITY_TABLE'),
  contentBucket: required('CONTENT_BUCKET'),
  // Where a link to a kept file or an export is answered: a host of the
  // product, not the bucket's name (#255).
  filesOrigin: required('FILES_ORIGIN'),
};

/**
 * The client that signs the address of a part of an upload (RN-PRT-027). The
 * SDK adds a checksum to what it signs by default, and for a URL signed before
 * the bytes exist that is the CRC32 of an empty body: a plain PUT of the real
 * part would be refused. This one signs only what a PUT needs.
 */
const signer = new S3Client({ requestChecksumCalculation: 'WHEN_REQUIRED' });

/** Where a signed part is answered: a host of the product, not the bucket's name (#241). */
const uploadsOrigin = required('UPLOADS_ORIGIN');

function partsOf(): S3PartStore {
  return new S3PartStore(infra.s3, signer, infra.contentBucket, uploadsOrigin);
}

const sqs = new SQSClient({});
const transferQueueUrl = required('TRANSFER_QUEUE_URL');
// Where a print is handed to the renderer, a function of its own (RN-PRT-031).
const printQueueUrl = required('PRINT_QUEUE_URL');

/** The app client of the connector proxy, whose tokens write as a connector. */
const connectorClientId = required('CONNECTOR_CLIENT_ID');

/** Only access tokens of the interface and of the connector open a session. */
const verifier = new CognitoTokenVerifier(required('COGNITO_ISSUER'), [
  required('WEB_CLIENT_ID'),
  connectorClientId,
]);

/**
 * Whether API Gateway authorized this request with IAM. Only a route behind the
 * IAM authorizer carries `authorizer.iam`, and only a principal allowed to
 * invoke that route gets through to carry one.
 */
function signedWithIam(c: Context): boolean {
  const env = c.env as
    { event?: { requestContext?: { authorizer?: { iam?: unknown } } } } | undefined;
  return Boolean(env?.event?.requestContext?.authorizer?.iam);
}

/** Where the language of an account is recorded: on the account, in the pool (RN-ACC-018). */
const accountDirectory = new CognitoAccountDirectory(
  required('USER_POOL_ID'),
  required('WEB_CLIENT_ID'),
);

/** The shares of notebooks between subscriptions, and what they open (RN-ACC-024). */
const sharing = buildShares(infra);

/**
 * The community catalog (#360): its entries and reports, at the level of the
 * platform, and the edge in front of its public route, emptied on a withdrawal.
 */
const community = communityOf(process.env);
const catalogStore = new DynamoCatalogStore(infra.db, infra.portabilityTable);
const catalog = community ? catalogStore : closedCatalog(catalogStore);
const catalogCache = process.env['CATALOG_DISTRIBUTION_ID']
  ? new CloudFrontCatalogCache(process.env['CATALOG_DISTRIBUTION_ID'])
  : NO_EDGE_CACHE;
const catalogReading: CatalogReading = {
  catalog,
  access: new DynamoSubscriptionAccess(infra.db, infra.accessTable),
};

function notebookIdOf(raw: string): NotebookId | null {
  const parsed = NotebookId.create(raw);
  return parsed.ok ? parsed.value : null;
}

/**
 * The edition of the installation, and what the open one sends of its own
 * (#705): the notices to the platform administrator and the invitations.
 */
const edition = editionOf(process.env);
const notices =
  edition === 'open'
    ? noticesOf(process.env, () => accountDirectory.platformAdministrators())
    : null;
const freeStore = new DynamoFreeSubscription(infra.db, infra.accessTable, NULL_OUTBOX_SINK);

/** The invitations of the people of an open installation that sends messages (#741). */
const invitationStore = new DynamoMemberInvitations(infra.db, infra.accessTable);
const memberInvitations = notices
  ? new MemberInvitations({
      store: invitationStore,
      accounts: accountDirectory,
      onboarding: buildAccess(infra, null).onboarding,
      statusOf: async (id) =>
        (await buildAccess(infra, null).platform.findById(id))?.status.name ?? null,
      administrators: async () =>
        (await accountDirectory.platformAdministrators()).map((each) => each.email),
      notices,
    })
  : null;

/** The Access use cases, each built from the subscription of this request. */
const accessUseCases: AccessUseCases = {
  requestSubscription: (request) => {
    const { onboarding, links } = buildAccess(infra, request.context);
    // On the enterprise edition an account gets a member's storage (#707).
    return new RequestSubscription(
      onboarding,
      links,
      notices,
      edition === 'enterprise' ? joinEnterpriseOf(infra.db, infra.accessTable) : null,
    );
  },
  // The enterprise subscription and its members, on the enterprise edition (#707).
  ...(edition === 'enterprise'
    ? {
        enterprise: enterpriseUseCasesOf({
          db: infra.db,
          accessTable: infra.accessTable,
          directory: accountDirectory,
        }),
      }
    : {}),
  free: freeUseCasesOf({
    env: process.env,
    db: infra.db,
    accessTable: infra.accessTable,
    outbox: NULL_OUTBOX_SINK,
    accounts: accountDirectory,
    onboarding: buildAccess(infra, null).onboarding,
    notices,
  }),
  chooseLanguage: () => new ChooseLanguage(accountDirectory),
  readProfile: (request) =>
    new ReadProfile(accountDirectory, buildAccess(infra, request.context).scoped?.avatars ?? null),
  editProfile: (request) =>
    new EditProfile(accountDirectory, buildAccess(infra, request.context).scoped?.avatars ?? null),
  setProfilePicture: (request) =>
    new SetProfilePicture(
      buildAccess(infra, request.context).scoped?.avatars ?? null,
      PICTURE_CATALOGUE,
    ),
  changePassword: () => new ChangePassword(accountDirectory),
  recordWelcome: (request) => new RecordWelcome(buildAccess(infra, request.context).links),
  getSession: (request) => {
    const { links, platform, scoped } = buildAccess(infra, request.context);
    const context = request.context;
    return new GetSession(
      links,
      scoped?.subscriptions ?? null,
      async (id: SubscriptionId) => {
        const found = await platform.findById(id);
        return found
          ? {
              status: found.status.name,
              type: found.type.name,
              quota: found.quota.name,
              inEnterprise: found.inEnterprise,
            }
          : null;
      },
      // The stored bytes live in the Knowledge table, which Access does not
      // read; the root is what joins them (composition-root.ts).
      async () => (context ? (await readStorageBudget(infra, context)).usedBytes : 0),
      // The face of this person inside the active subscription, and the name
      // recorded on their account: the shell draws both and neither is in the
      // token — the name it carries is the one that was true when it was
      // minted (#168).
      async () => {
        const avatar = await scoped?.avatars.find(request.profile.userId);
        if (!avatar) return null;
        return { source: avatar.source.name, picture: pictureUrlOf(avatar) };
      },
      async () => accountDirectory.nameOf(request.profile.email),
      {
        edition,
        waiting: async () =>
          edition === 'open' ? ((await freeStore.settings())?.waiting ?? []) : [],
      },
    );
  },
  switchSubscription: (request) =>
    new SwitchActiveSubscription(buildAccess(infra, request.context).links),
  listPlatformQueue: (request) =>
    new ListPlatformQueue(buildAccess(infra, request.context).platform),
  reviewSubscription: (request) =>
    new ReviewSubscription(buildAccess(infra, request.context).platform),
  listMembers: (request) => new ListMembers(scopedOrThrow(request).subscriptions),
  changeMemberRole: (request) => new ChangeMemberRole(scopedOrThrow(request).subscriptions),
  removeMember: (request) => {
    const scoped = scopedOrThrow(request);
    const context = request.context;
    return new RemoveMember(scoped.subscriptions, buildAccess(infra, context).links, {
      // The ceilings of a member live in Knowledge (RN-ACC-014, #332).
      clearFor: (user, by) =>
        context
          ? new ClearMemberCeilings(buildKnowledge(infra, context)).execute({ userId: user, by })
          : Promise.resolve(ok()),
    });
  },
  transferOwnership: (request) => {
    const scoped = scopedOrThrow(request);
    return new TransferOwnership(scoped.subscriptions, buildAccess(infra, request.context).links);
  },
  connectorOfSession: (request) =>
    new ConnectorOfSession(
      buildAccess(infra, request.context).scoped?.connectors ?? null,
      connectorClientId,
    ),
  listConnections: (request) =>
    new ListConnections(buildAccess(infra, request.context).scoped?.connectors ?? null),
  disconnectConnection: (request) =>
    new DisconnectConnection(buildAccess(infra, request.context).scoped?.connectors ?? null),
  // Knowledge, Portability and Access joined where the budget is (#197).
  subscriptionUsage: (request) => buildSubscriptionUsage(infra, request.context),
  ...shareUseCasesOf({
    shares: sharing.shares,
    notebooks: sharing.notebooks,
    accounts: accountDirectory,
    subscriptionsOf: (request) => buildAccess(infra, request.context).scoped?.subscriptions ?? null,
    invitations: memberInvitations,
  }),
  ...(memberInvitations
    ? {
        memberInvitations: memberInvitationUseCasesOf({
          store: invitationStore,
          invitations: memberInvitations,
          notebooks: sharing.notebooks,
        }),
      }
    : {}),
};

function scopedOrThrow(request: AccessRequest) {
  const { scoped } = buildAccess(infra, request.context);
  if (!scoped) {
    // Unreachable through the routes, which check first; kept as an assertion
    // that a platform session cannot build a subscription-scoped repository.
    throw new Error('This session carries no subscription');
  }
  return scoped;
}

const knowledgeUseCases: KnowledgeUseCases = {
  createNotebook: (request) => new CreateNotebook(buildKnowledge(infra, request.subscription)),
  listNotebooks: (request) => new ListNotebooks(buildKnowledge(infra, request.subscription)),
  getNotebook: (request) => new GetNotebook(buildKnowledge(infra, request.subscription)),
  // A model notebook renamed or tagged says its entry in the community again,
  // which shows its name and its own tags (#651).
  renameNotebook: (request) =>
    new RenameNotebook(buildKnowledge(infra, request.subscription), (notebookId) =>
      refreshPublicationOf(request.subscription, notebookId.value),
    ),
  styleNotebook: (request) => new StyleNotebook(buildKnowledge(infra, request.subscription)),
  tagNotebook: (request) =>
    new TagNotebook(buildKnowledge(infra, request.subscription), (notebookId) =>
      refreshPublicationOf(request.subscription, notebookId.value),
    ),
  // A person's tags live in their own subscription (#601), whatever subscription
  // the notebook is of: one of theirs they read, or one shared with them.
  listPersonalTags: (request) =>
    new ListPersonalTags(
      new DynamoPersonalTagStore(request.subscription, infra.db, infra.knowledgeTable),
    ),
  setPersonalTags: (request) =>
    new SetPersonalTags(
      new DynamoPersonalTagStore(request.subscription, infra.db, infra.knowledgeTable),
      async (notebookId) => {
        const parsed = NotebookId.create(notebookId);
        if (!parsed.ok) return false;
        const mine = await buildKnowledge(infra, request.subscription).notebooks.findById(
          parsed.value,
        );
        if (mine && !mine.isDeleted) {
          return request.ctx.isOwner || request.subscriptionRole.canRead();
        }
        return (await openShareOf(request.subscription.userId, parsed.value, sharing)) !== null;
      },
    ),
  // A person's tags on a model of the community (#653), beside those on
  // notebooks: the model is there when the catalog shows it to anybody.
  listCommunityPersonalTags: (request) =>
    new ListCommunityPersonalTags(
      new DynamoPersonalTagStore(request.subscription, infra.db, infra.knowledgeTable),
    ),
  setCommunityPersonalTags: (request) =>
    new SetCommunityPersonalTags(
      new DynamoPersonalTagStore(request.subscription, infra.db, infra.knowledgeTable),
      async (publicId) => (await new ReadCatalogModel(catalogReading).execute(publicId)).ok,
    ),
  // Deleting a notebook takes its shares, both sides (RN-ACC-028).
  deleteNotebook: (request) =>
    new DeleteNotebookAndShares(
      buildKnowledge(infra, request.subscription),
      request.subscription,
      sharing.shares,
      // Its catalog entry goes first (#360), then the model (#353) and any
      // version kept from before #431.
      async (notebookId) => {
        const models = buildModels(infra, request.subscription);
        await forgetPublication({ models, catalog, cache: catalogCache }, notebookId.value);
        await new ForgetModel(
          { models, transfers: buildTransfers(infra, request.subscription) },
          (transfer) => destroyExport(request.subscription, transfer),
        ).execute(notebookId.value);
        // What it was offered to by an invitation nobody accepted yet (#741).
        if (memberInvitations) {
          await invitationStore.removeNotebook(request.subscription, notebookId);
        }
      },
    ),
  putGuidance: (request) => new PutGuidance(buildKnowledge(infra, request.subscription)),
  deleteGuidance: (request) => new DeleteGuidance(buildKnowledge(infra, request.subscription)),
  // The agent profiles of a notebook (#586).
  listAgentProfiles: (request) =>
    new ListAgentProfiles(buildKnowledge(infra, request.subscription)),
  getAgentProfile: (request) => new GetAgentProfile(buildKnowledge(infra, request.subscription)),
  putAgentProfile: (request) => new PutAgentProfile(buildKnowledge(infra, request.subscription)),
  deleteAgentProfile: (request) =>
    new DeleteAgentProfile(buildKnowledge(infra, request.subscription)),
  getNotebookContext: (request) =>
    new GetNotebookContext(buildKnowledge(infra, request.subscription)),
  setNotebookLimit: (request) =>
    new SetNotebookRoleLimit(buildKnowledge(infra, request.subscription)),
  clearNotebookLimit: (request) =>
    new ClearNotebookRoleLimit(buildKnowledge(infra, request.subscription)),
  createFolder: (request) => new CreateFolder(buildKnowledge(infra, request.subscription)),
  patchFolder: (request) => new PatchFolder(buildKnowledge(infra, request.subscription)),
  reorderFolder: (request) => new ReorderFolder(buildKnowledge(infra, request.subscription)),
  removeFolder: (request) => new RemoveFolder(buildKnowledge(infra, request.subscription)),
  putTemplate: (request) => new PutTemplate(buildKnowledge(infra, request.subscription)),
  getTemplate: (request) => new GetTemplate(buildKnowledge(infra, request.subscription)),
  deleteTemplate: (request) => new DeleteTemplate(buildKnowledge(infra, request.subscription)),
  nextNumber: (request) => new NextNumber(buildKnowledge(infra, request.subscription)),
  listNotes: (request) => new ListNotes(buildKnowledge(infra, request.subscription)),
  readNote: (request) => new ReadNote(buildKnowledge(infra, request.subscription)),
  createNote: (request) => new CreateNote(buildKnowledge(infra, request.subscription)),
  updateNote: (request) => new UpdateNote(buildKnowledge(infra, request.subscription)),
  reorderNote: (request) => new ReorderNote(buildKnowledge(infra, request.subscription)),
  moveNote: (request) => new MoveNote(buildKnowledge(infra, request.subscription)),
  archiveNote: (request) => new ArchiveNote(buildKnowledge(infra, request.subscription)),
  unarchiveNote: (request) => new UnarchiveNote(buildKnowledge(infra, request.subscription)),
  deleteNote: (request) => new DeleteNote(buildKnowledge(infra, request.subscription)),
  keepFile: (request) => new KeepFile(buildKnowledge(infra, request.subscription)),
  listFiles: (request) => new ListFiles(buildKnowledge(infra, request.subscription)),
  linkToFile: (request) => new LinkToFile(buildKnowledge(infra, request.subscription)),
  deleteFile: (request) => new DeleteFile(buildKnowledge(infra, request.subscription)),
  listTables: (request) => new ListTables(buildKnowledge(infra, request.subscription)),
  createTable: (request) => new CreateTable(buildKnowledge(infra, request.subscription)),
  getTable: (request) => new GetTable(buildKnowledge(infra, request.subscription)),
  alterTable: (request) => new AlterTable(buildKnowledge(infra, request.subscription)),
  deleteTable: (request) => new DeleteTable(buildKnowledge(infra, request.subscription)),
  queryTable: (request) => new QueryTable(buildKnowledge(infra, request.subscription)),
  insertRows: (request) => new InsertRows(buildKnowledge(infra, request.subscription)),
  updateRows: (request) => new UpdateRows(buildKnowledge(infra, request.subscription)),
  deleteRows: (request) => new DeleteRows(buildKnowledge(infra, request.subscription)),
  importTableRows: (request) => new ImportTableRows(buildKnowledge(infra, request.subscription)),
  listDashboards: (request) => new ListDashboards(buildKnowledge(infra, request.subscription)),
  createDashboard: (request) => new CreateDashboard(buildKnowledge(infra, request.subscription)),
  getDashboard: (request) => new GetDashboard(buildKnowledge(infra, request.subscription)),
  updateDashboard: (request) => new UpdateDashboard(buildKnowledge(infra, request.subscription)),
  deleteDashboard: (request) => new DeleteDashboard(buildKnowledge(infra, request.subscription)),
  readDashboardData: (request) =>
    new ReadDashboardData(buildKnowledge(infra, request.subscription)),
  // The Work sessions of the connector (#577).
  workRules: WORK_RULES,
  beginWorkSession: (request) => new BeginWorkSession(buildKnowledge(infra, request.subscription)),
  addWorkIntent: (request) => new AddWorkIntent(buildKnowledge(infra, request.subscription)),
  recordWorkCall: (request) => new RecordWorkCall(buildKnowledge(infra, request.subscription)),
  checkWorkWrite: (request) => new CheckWorkWrite(buildKnowledge(infra, request.subscription)),
  finishWorkSession: (request) =>
    new FinishWorkSession(buildKnowledge(infra, request.subscription)),
  getWorkSession: (request) => new GetWorkSession(buildKnowledge(infra, request.subscription)),
  listNotebookWorkSessions: (request) =>
    new ListNotebookWorkSessions(buildKnowledge(infra, request.subscription)),
};

const auditUseCases: AuditUseCases = {
  noteHistory: (request) => new GetNoteHistory(buildAudit(infra, request.subscription).trail),
  notebookActivity: (request) =>
    new GetNotebookActivity(buildAudit(infra, request.subscription).trail),
  notebookHistory: (request) =>
    new GetNotebookHistory(
      buildAudit(infra, request.subscription).trail,
      request.subscription.userId.value,
      request.canRead,
    ),
  readRevision: (request) => {
    const built = buildAudit(infra, request.subscription);
    return new ReadRevision(built.trail, built.revisions);
  },
  timeline: (request) => new GetTimeline(request.timelineSources ?? (async () => [])),
};

/** The notebooks of the Audit page, each read where it lives (#602, ADR-036). */
const timelineDependencies = timelineDependenciesOf({
  knowledgeOf: (subscription) => buildKnowledge(infra, subscription),
  sharing,
  parse: notebookIdOf,
  trailOf: (subscription) =>
    new DynamoAuditTrail(infra.db, infra.auditTable, subscription.subscriptionId),
  readsOf: (subscription, notebookId, from, to) =>
    buildDiscovery(infra, subscription).activity.readsOf(notebookId, from, to),
  connectionsOf: (subscription) => buildConnectorBindings(infra, subscription),
});

const discoveryUseCases: DiscoveryUseCases = {
  related: (request) => new RelatedNotes(discoveryFor(request.subscription)),
  backlinks: (request) => new Backlinks(discoveryFor(request.subscription)),
  noteLinks: (request) => new NoteLinks(discoveryFor(request.subscription)),
  resolveLinkTarget: (request) => new ResolveLinkTarget(discoveryFor(request.subscription)),
  names: (request) => new NotebookNames(discoveryFor(request.subscription)),
  attachments: (request) => new AttachmentUses(discoveryFor(request.subscription)),
  tableUses: (request) => new TableUses(discoveryFor(request.subscription)),
  health: (request) => new NotebookHealth(discoveryFor(request.subscription)),
  graph: (request) => new NotebookGraphQuery(discoveryFor(request.subscription)),
  search: (request) => new SearchNotes(discoveryFor(request.subscription)),
  facets: (request) => new GetFacetStats(discoveryFor(request.subscription)),
  noteFacets: (request) => new GetNoteFacets(discoveryFor(request.subscription)),
  recordActivity: (request) => new RecordActivity(discoveryFor(request.subscription)),
  readActivity: (request) => new ReadActivity(discoveryFor(request.subscription)),
};

/**
 * The export reads the notebook through Knowledge and writes the archive into the
 * same content bucket, under the subscription prefix. Nothing new is stored:
 * an export is derived, and the bucket rule expires it by tag.
 */

/** The write side of an import, over the ordinary Knowledge use cases. */
function notebookWriterFor(request: KnowledgeRequest): NotebookWriter {
  const knowledge = buildKnowledge(infra, request.subscription);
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
      archiveNote: new ArchiveNote(knowledge),
      // An archive carries the files of the notebook, and they come back
      // through the door an upload uses (#166, RN-PRT-025).
      keepFile: new KeepFile(knowledge),
      // And a `1.6` archive, each file an entry of its own, through the door
      // an upload in parts uses (RN-PRT-092).
      keepAssembledFile: new KeepAssembledFile(knowledge),
      createTable: new CreateTable(knowledge),
      insertRows: new InsertRows(knowledge),
      createDashboard: new CreateDashboard(knowledge),
      deleteNotebook: new DeleteNotebook(knowledge),
    },
    request.ctx,
    request.subscription.subscriptionId,
    knowledge.content,
  );
}

/** What an upload in parts becomes a file with, over the Knowledge use cases (RN-PRT-027). */
function fileKeeperOf(request: KnowledgeRequest): FileKeeper {
  return fileKeeperFor(infra, sharing, request);
}

const portabilityUseCases: PortabilityUseCases = {
  /**
   * Two writes and no work: the record and the message. Reading every note of
   * a notebook does not fit in the 29 seconds of this function (RN-PRT-019).
   */
  startExport: (request) =>
    new StartExport(
      buildTransfers(infra, request.subscription),
      new SqsTransferQueue(sqs, transferQueueUrl),
      {
        brief: async (notebookId: string) => {
          const parsed = NotebookId.create(notebookId);
          if (!parsed.ok) return null;
          const own = buildKnowledge(infra, request.subscription);
          const mine = await own.notebooks.findById(parsed.value);
          // A notebook of this subscription, or one shared with this person and
          // accepted: the export is kept here either way, and the share names
          // where the notebook is read from (RN-ACC-027).
          const share =
            mine && !mine.isDeleted
              ? null
              : await openShareOf(request.subscription.userId, parsed.value, sharing);
          if (!share && (!mine || mine.isDeleted)) return null;
          const knowledge = share ? buildKnowledge(infra, contextThrough(share)) : own;
          const notebook = share ? await knowledge.notebooks.findById(parsed.value) : mine;
          if (!notebook || notebook.isDeleted) return null;
          const notes = await knowledge.notes.listByNotebook(parsed.value);
          return {
            name: notebook.name.value,
            noteCount: notes.length,
            ...(share ? { sourceSubscriptionId: share.ownerSubscriptionId.value } : {}),
          };
        },
      },
      { current: () => readStorageBudget(infra, request.subscription) },
      request.subscription.subscriptionId.value,
      request.subscription.userId.value,
    ),
  listTransfers: (request) =>
    new ListTransfers(
      buildTransfers(infra, request.subscription),
      request.subscription.userId.value,
      (transfer) =>
        new ObserveUpload(partsOf(), request.subscription.subscriptionId.value).execute(transfer),
      stallWatchOf(request),
    ),
  getTransfer: (request) =>
    new GetTransfer(
      buildTransfers(infra, request.subscription),
      request.subscription.userId.value,
      stallWatchOf(request),
    ),
  downloadTransfer: (request) =>
    new DownloadTransfer(
      buildTransfers(infra, request.subscription),
      new S3ArchiveStore(infra.s3, infra.contentBucket, infra.filesOrigin ?? null),
      request.subscription.userId.value,
    ),
  deleteTransfer: (request) =>
    new DeleteTransfer(
      buildTransfers(infra, request.subscription),
      new S3ArchiveStore(infra.s3, infra.contentBucket, infra.filesOrigin ?? null),
      request.subscription.userId.value,
      (transfer) => discardUpload(partsOf(), request.subscription.subscriptionId.value, transfer),
      stallWatchOf(request),
    ),
  cancelTransfer: (request) =>
    new CancelTransfer(
      buildTransfers(infra, request.subscription),
      request.subscription.userId.value,
      stallWatchOf(request),
    ),
  markTransferRead: (request) =>
    new MarkTransferRead(
      buildTransfers(infra, request.subscription),
      request.subscription.userId.value,
      stallWatchOf(request),
    ),
  prepareImport: (request) =>
    new PrepareImport(
      new S3UploadStore(infra.s3, infra.contentBucket),
      request.subscription.subscriptionId.value,
    ),
  /** A kept export copied to an upload, inside the bucket (#207, RN-PRT-020). */
  importFromExport: (request) =>
    new ImportFromExport(
      buildTransfers(infra, request.subscription),
      new S3UploadStore(infra.s3, infra.contentBucket),
      request.subscription.subscriptionId.value,
      request.subscription.userId.value,
    ),
  /** Two writes and no work, as the export: the worker writes the notebook. */
  startImport: (request) =>
    new StartImport(
      buildTransfers(infra, request.subscription),
      new SqsTransferQueue(sqs, transferQueueUrl),
      request.subscription.subscriptionId.value,
      request.subscription.userId.value,
    ),
  // An upload in parts (#240, RN-PRT-027): its parts under the upload, its
  // file kept through Knowledge, its room reserved against the plan.
  beginUpload: (request) =>
    new BeginUpload(
      buildTransfers(infra, request.subscription),
      partsOf(),
      request.files,
      { current: () => readStorageBudget(infra, request.subscription) },
      request.subscription.subscriptionId.value,
      request.subscription.userId.value,
    ),
  listUploads: (request) =>
    new ListUploads(
      buildTransfers(infra, request.subscription),
      partsOf(),
      request.subscription.subscriptionId.value,
      request.subscription.userId.value,
    ),
  uploadStatus: (request) =>
    new GetUploadStatus(
      buildTransfers(infra, request.subscription),
      partsOf(),
      request.subscription.subscriptionId.value,
      request.subscription.userId.value,
    ),
  // The finish runs in the transfer worker, and this call waits for it (#480).
  finishUpload: (request) =>
    new RequestFinish(
      buildTransfers(infra, request.subscription),
      partsOf(),
      new SqsTransferQueue(sqs, transferQueueUrl),
      request.subscription.subscriptionId.value,
      request.subscription.userId.value,
    ),
  linkUpload: (request) =>
    new LinkUpload(
      buildTransfers(infra, request.subscription),
      request.files,
      request.subscription.userId.value,
    ),
  startPrint: (request) =>
    new StartPrint(
      new SqsPrintQueue(sqs, printQueueUrl),
      request.subscription.subscriptionId.value,
    ),
  getPrint: (request) =>
    new GetPrint(
      new S3PrintStore(infra.s3, infra.contentBucket, infra.filesOrigin ?? null),
      request.subscription.subscriptionId.value,
    ),
  // How a note is drawn, for an agent to see (#260, RN-PRT-032): the renderer
  // of prints draws it, from the same queue.
  startPreview: (request) =>
    new StartPreview(
      new SqsPreviewQueue(sqs, printQueueUrl),
      new S3PreviewStore(infra.s3, infra.contentBucket),
      request.subscription.subscriptionId.value,
    ),
  getPreview: (request) =>
    new GetPreview(
      new S3PreviewStore(infra.s3, infra.contentBucket),
      request.subscription.subscriptionId.value,
    ),
  // ---- Notebook models (#353) -------------------------------------------
  // A model declared again says its entry in the community again, which
  // reads what it declares from there (#431).
  declareModel: (request) =>
    new DeclareModel(modelDependencies(request), modelCaller(request), (notebookId) =>
      refreshPublicationOf(request.subscription, notebookId),
    ),
  getModel: (request) => new GetModel(modelSources(request)),
  listModels: (request) =>
    new ListModels(modelDependencies(request), request.canRead, modelSources(request)),
  viewModel: (request) => new ViewModel(modelSources(request)),
  modelHistory: (request) => new ReadModelHistory(modelSources(request)),
  // A notebook created from a model, a copy of its notebook as it stands with
  // its parameters filled in by the worker, as any import is written (#359, #431).
  createFromModel: (request) =>
    new CreateFromModel(modelSources(request), portabilityUseCases.startImport(request)),
  // ---- The community catalog (#360) ---------------------------------------
  publishModel: (request) =>
    new PublishModel(publicationDependencies(request), modelCaller(request)),
  withdrawModel: (request) =>
    new WithdrawModel(publicationDependencies(request), modelCaller(request)),
  publicationOf: (request) =>
    new PublicationOf({ models: buildModels(infra, request.subscription), catalog }),
  createFromCatalog: (request) =>
    new CreateFromCatalog(catalogReading, portabilityUseCases.startImport(request)),
};

/** What publishing a model is built from, for one request (#360). */
function publicationDependencies(request: PortabilityRequest) {
  return {
    ...modelDependencies(request),
    catalog,
    cache: catalogCache,
    // Told in the outbox of the model notebook, so the trail says who (INV-07).
    events: new DynamoNotebookOutbox(
      infra.db,
      infra.knowledgeTable,
      request.subscription.subscriptionId,
    ),
  };
}

/**
 * Says the catalog entry of a model notebook of this subscription again
 * (#431, #651); a notebook that is no published model is left as it is.
 */
function refreshPublicationOf(context: SubscriptionContext, notebookId: string): Promise<void> {
  return refreshPublication(
    { models: buildModels(infra, context), notebooks: ownNotebooks(context), catalog },
    notebookId,
  );
}

/** What every use case of a model is built from, for one request (#353). */
function modelDependencies(request: PortabilityRequest): ModelDependencies {
  return {
    models: buildModels(infra, request.subscription),
    notebooks: ownNotebooks(request.subscription),
  };
}

/** What reads the models of one subscription, and their notebooks where they are (#431). */
function modelReadsOf(context: SubscriptionContext) {
  return { models: buildModels(infra, context), reading: buildModelReading(infra, context) };
}

/** Where this request reads a model from: its own subscription, or a share (#355). */
function modelSources(request: PortabilityRequest): ModelSources {
  return modelSourcesOf({
    user: request.subscription.userId,
    own: request.subscription,
    holds: async (notebookId) =>
      (await ownNotebooks(request.subscription).own(notebookId))?.name ?? null,
    canRead: request.canRead,
    depsOf: modelReadsOf,
    sharing,
    parse: notebookIdOf,
  });
}

function modelCaller(request: PortabilityRequest): ModelCaller {
  return {
    subscriptionId: request.subscription.subscriptionId.value,
    userId: request.subscription.userId.value,
    isOwner: request.isOwner,
  };
}

/**
 * What reading a transfer does with an export or an import nobody is running
 * any more (RN-PRT-099): the notebook an import had started goes down as the
 * person who asked for it, and a line of its own says which transfer it was,
 * beside the worker's own line of why it stopped.
 */
function stallWatchOf(request: PortabilityRequest): StallWatch {
  return {
    interrupted: (transfer) =>
      writeOperation({
        operation: 'transfer.interrupted',
        outcome: 'error',
        durationMs: 0,
        ...(currentCorrelationId() ? { correlationId: currentCorrelationId() as string } : {}),
        subscriptionId: request.subscription.subscriptionId.value,
        userId: transfer.userId,
        eventId: transfer.transferId,
        errorCode: 'INTERRUPTED',
      }),
    abandon: async (notebookId) => {
      if (!request.authorship.ok) return;
      await request.write.deleteNotebook({ notebookId, by: request.authorship.value });
    },
  };
}

/** A notebook of this subscription, never one reached through a share (#353). */
function ownNotebooks(context: SubscriptionContext): OwnNotebooks {
  return {
    own: async (notebookId) => {
      const parsed = NotebookId.create(notebookId);
      if (!parsed.ok) return null;
      const knowledge = buildKnowledge(infra, context);
      const notebook = await knowledge.notebooks.findById(parsed.value);
      if (!notebook || notebook.isDeleted) return null;
      return { name: notebook.name.value, noteCount: notebook.noteCount, tags: notebook.tags };
    },
  };
}

/**
 * Destroys one kept export, as its owner deleting it would: its bytes by the
 * revision the worker wrote, its record, and what it occupied (RN-PRT-020).
 */
async function destroyExport(context: SubscriptionContext, transfer: Transfer): Promise<void> {
  await new DeleteTransfer(
    buildTransfers(infra, context),
    new S3ArchiveStore(infra.s3, infra.contentBucket, infra.filesOrigin ?? null),
    transfer.userId,
  ).execute(transfer.transferId);
}

function discoveryFor(context: SubscriptionContext) {
  const built = buildDiscovery(infra, context);
  return {
    graph: built.graph,
    facets: built.facets,
    content: built.index,
    structure: built.structure,
    activity: built.activity,
    catalog: new KnowledgeNoteCatalog(buildKnowledge(infra, context)),
    /**
     * One line per search, in the logs of the function (ADR-012). A notebook
     * has no ceiling of notes, and this is what says when the scan stops being
     * affordable: a query over the log group finds the notebooks whose search
     * reads the most.
     */
    searchLog: {
      record: (measure: SearchMeasure) => {
        process.stdout.write(
          `${JSON.stringify({
            event: 'search',
            subscriptionId: context.subscriptionId.value,
            ...measure,
          })}
`,
        );
      },
    },
  };
}

const app = createApp({
  deployment: deploymentFromVariables(process.env),
  verifier,
  // A token of the proxy's app client is an agent's, and its line says so.
  connectorClientId,
  // A connection the person disconnected reaches nothing (#695).
  refuseDisconnected: async (session, path) =>
    session.context
      ? new RefuseDisconnected(
          buildConnectorBindings(infra, session.context),
          connectorClientId,
        ).execute({ user: session.context.userId, credential: session.credential, path })
      : null,
  // The daily limit of the free subscription, on an open installation (#705).
  ...(edition === 'open'
    ? {
        countFreeRequest: (session: AccessRequest) =>
          new CountFreeRequest(freeStore).execute({
            user: session.profile.userId,
            subscriptionId: session.context?.subscriptionId.value ?? '',
          }),
      }
    : {}),
  ...(memberInvitations
    ? {
        refuseInvitations: (token: unknown) =>
          new RefuseInvitations(invitationStore).execute(token),
      }
    : {}),
  connectorBindings: {
    verifier,
    connectorClientId,
    signedWithIam,
    bindConnector: (context) =>
      new BindConnector(
        buildConnectorBindings(infra, context),
        sessionDaysOf(process.env['SESSION_DAYS']),
      ),
    rebindConnector: (context) =>
      new RebindConnector(
        buildConnectorBindings(infra, context),
        sessionDaysOf(process.env['SESSION_DAYS']),
      ),
  },
  notebookWriterFor,
  fileKeeperFor: fileKeeperOf,
  openSharedNotebook: (request, notebookId) =>
    openShared(request, notebookId, { ...sharing, parse: notebookIdOf }),
  timelineSourcesFor: (request) => timelineSourcesOf(request, timelineDependencies),
  accessUseCases,
  knowledgeUseCases,
  auditUseCases,
  discoveryUseCases,
  portabilityUseCases,
  publicCatalog: publicCatalogUseCasesOf(catalogReading, buildModelReadingOf(infra)),
  // The operator's withdrawal writes in the subscription the entry names its
  // model and the outbox of its notebook, and reads no note (RN-PRT-100, INV-12).
  platformCatalog: platformCatalogUseCasesOf({
    catalog,
    cache: catalogCache,
    of: (entry) => {
      const subscriptionId = SubscriptionId.fromClaim(entry.subscriptionId);
      if (!subscriptionId.ok) throw new Error('A catalog entry named an unusable subscription');
      return {
        models: new DynamoModelStore(infra.db, infra.portabilityTable, entry.subscriptionId),
        events: new DynamoNotebookOutbox(infra.db, infra.knowledgeTable, subscriptionId.value),
      };
    },
  }),
  community,
  nameOf: async (email) => {
    const parsed = Email.create(email);
    return parsed.ok ? accountDirectory.nameOf(parsed.value) : null;
  },
  resolveContext: async (request: AccessRequest) => {
    const context = request.context;
    if (!context) {
      return {
        ok: false as const,
        error: DomainError.forbidden('This session carries no active subscription'),
      };
    }
    const { scoped, enterprise } = buildAccess(infra, context);
    if (!scoped) {
      return {
        ok: false as const,
        error: DomainError.forbidden('This session carries no active subscription'),
      };
    }
    const authorizer = new (
      await import('@memorysmithapp/svc-access/application/context')
    ).ResolveRequestContext(scoped.subscriptions, enterprise);
    const resolved = await authorizer.execute(context);
    if (!resolved.ok) return { ok: false as const, error: resolved.error };

    const knowledgeRequest: KnowledgeRequest = {
      ctx: resolved.value,
      subscription: context,
      // The person, and the connector the proxy bound this token to when the
      // token is the proxy's (INV-07, RN-AGT-001).
      authorship: await new ResolveAuthorship(scoped.connectors, connectorClientId).execute({
        user: context.userId,
        credential: request.credential,
      }),
      subscriptionRole: roleOf(resolved.value),
    };
    return { ok: true as const, value: knowledgeRequest };
  },
  // The Work session a connector's write names (#577).
  holdsWorkSession: (request, sessionId, profile) =>
    holdsOpenWorkSession(
      new DynamoWorkSessionRepository(request.subscription, infra.db, infra.knowledgeTable),
      WORK_RULES,
      request.ctx,
      sessionId,
      undefined,
      profile,
    ),
  canReadNotebook: async (request, notebookId) => {
    const parsed = NotebookId.create(notebookId);
    if (!parsed.ok) return false;
    const notebook = await buildKnowledge(infra, request.subscription).notebooks.findById(
      parsed.value,
    );
    // A deleted notebook is unreadable to every context, not only to Knowledge:
    // Discovery and Portability ask this question, and both must get a no.
    if (!notebook || notebook.isDeleted) return false;
    return request.ctx.isOwner || request.subscriptionRole.canRead();
  },
  /**
   * The same chain the note use cases of Knowledge walk before answering, and
   * the one the trail has no way of walking: a removed folder rewrites nothing
   * under it, so the item of the note is still there, still pointing at its
   * content, until the purge takes it. Whether it is reachable is what the tree
   * says (RN-KNW-046).
   */
  notebookHoldsNote: async (request, notebookId, noteId) => {
    const parsedNotebook = NotebookId.create(notebookId);
    const parsedNote = NoteId.create(noteId);
    if (!parsedNotebook.ok || !parsedNote.ok) return false;

    const knowledge = buildKnowledge(infra, request.subscription);
    const [notebook, note] = await Promise.all([
      knowledge.notebooks.findById(parsedNotebook.value),
      knowledge.notes.findById(parsedNotebook.value, parsedNote.value),
    ]);
    if (!notebook || notebook.isDeleted || !note || note.isDeleted) return false;
    return notebook.folders.has(note.folderId);
  },
  archivedNoteRefusal: (request, notebookId, noteId) =>
    archivedContentRefusal(buildKnowledge(infra, request.subscription), notebookId, noteId),
});

/**
 * Where the WAF is in front (#709, ADR-040), a request that did not come
 * through the distribution of the API is refused before anything reads it.
 */
export const handler = guardedByEdge(handle(app), process.env[EDGE_SECRET_VARIABLE]);
