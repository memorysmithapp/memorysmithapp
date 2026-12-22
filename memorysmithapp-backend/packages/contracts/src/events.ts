/**
 * Event contracts, validated on BOTH sides: the producer before publishing and
 * the consumer before projecting. An event shape that only one side knows is
 * how a projection starts lying quietly.
 *
 * The envelope always carries the subscriptionId and the Authorship, and every
 * content-changing event carries the COMPLETE ContentRef, which is what makes
 * the audit trail a sufficient recovery index (INV-04).
 */

import { z } from 'zod';
import { NOTE_ORDERS } from './note-order.js';
import { notebookStyleSchema } from './notebook-style.js';
import {
  authorshipSchema,
  contentRefSchema,
  instantSchema,
  membershipRoleSchema,
  positionSchema,
  slugSchema,
  storageQuotaSchema,
  subscriptionStatusSchema,
  subscriptionTypeSchema,
  ulidSchema,
  userIdSchema,
  notebookRoleLimitSchema,
} from './common.js';

export const eventSubjectSchema = z.enum([
  'SUBSCRIPTION',
  'WORKSPACE',
  'MEMBER',
  'NOTEBOOK',
  'FOLDER',
  'NOTE',
  // What a notebook keeps beside its notes: bytes with a name (#166).
  'FILE',
  // A schema and its rows, kept beside the notes (#366).
  'TABLE',
  // A layout of components drawn from the tables (#368).
  'DASHBOARD',
]);

export const domainEventTypeSchema = z.enum([
  // Access
  'SubscriptionRequested',
  'SubscriptionApproved',
  'SubscriptionRejected',
  'SubscriptionSuspended',
  'SubscriptionReactivated',
  'SubscriptionCanceled',
  'SubscriptionStatusSet',
  'SubscriptionPlanChanged',
  'OwnershipTransferred',
  'WorkspaceCreated',
  // Retired in 0.6.0 with the invitation of a member; kept so an event already
  // written stays parseable, like WorkspaceCreated.
  'MemberInvited',
  'MemberJoined',
  'MemberRoleChanged',
  'MemberRemoved',
  'NotebookRoleLimitSet',
  'NotebookRoleLimitCleared',
  // The life of a share of a notebook with a person of another subscription
  // (RN-ACC-024 to RN-ACC-028).
  'NotebookShared',
  'NotebookShareAccepted',
  'NotebookShareRejected',
  'NotebookShareRevoked',
  'NotebookShareLeft',
  'NotebookShareProfileChanged',
  'NotebookShareIncreaseAccepted',
  'NotebookShareIncreaseRejected',
  // Knowledge
  'NotebookCreated',
  'NotebookRenamed',
  'NotebookDeleted',
  // Retired in 0.6.0 with restoring, which lost its object when deleting
  // became definitive; kept so an event already written stays parseable.
  'NotebookRestored',
  // What the purge destroyed, one event per unit (RN-KNW-047, RN-AUD-010).
  'NotebookPurged',
  'GuidancePurged',
  'TemplatePurged',
  'NotePurged',
  'AgentProfilePurged',
  'GuidanceUpdated',
  'GuidanceDeleted',
  // The agent profiles a notebook declares (#586).
  'AgentProfileUpdated',
  'AgentProfileDeleted',
  'FolderAdded',
  'FolderRenamed',
  'FolderDescribed',
  // How a folder orders its notes, by hand or by name (#262).
  'FolderNotesOrdered',
  'NotebookStyled',
  // The notebook's own tags, set whole (#601); personal tags are nobody else's, and leave no event.
  'NotebookTagged',
  'FolderMoved',
  'FolderReordered',
  'FolderRemoved',
  'TemplateUpdated',
  'TemplateDeleted',
  // A file of a notebook, kept and deleted. There is no update: bytes are
  // replaced by keeping them again under the same name (#166).
  'FileKept',
  'FileDeleted',
  // A Table of a notebook and its rows (#366); a row event never carries a value.
  'TableCreated',
  'TableAltered',
  'TableDeleted',
  'RowsInserted',
  'RowsUpdated',
  'RowsDeleted',
  // A Dashboard of a notebook (#368).
  'DashboardCreated',
  'DashboardChanged',
  'DashboardDeleted',
  'NoteCreated',
  'NoteUpdated',
  'NoteReordered',
  'NoteMoved',
  // Set aside and brought back (#740).
  'NoteArchived',
  'NoteUnarchived',
  'NoteDeleted',
  // Retired in 0.6.0 with restoring; kept so the trail stays parseable.
  'NoteRestored',
  // Discovery
  'NoteLinksResolved',
  'NoteIndexed',
  'LinkBroken',
  // Portability: a model notebook published to the community and withdrawn,
  // by its owner or by the operator of the installation (RN-PRT-100).
  'ModelPublished',
  'ModelWithdrawn',
  'ModelWithdrawnByOperator',
]);

/** The envelope every event travels in, on the outbox and on the bus. */
export const eventEnvelopeSchema = z.object({
  eventId: ulidSchema,
  type: domainEventTypeSchema,
  occurredAt: instantSchema,
  subscriptionId: ulidSchema,
  subject: eventSubjectSchema,
  subjectId: z.string().min(1),
  authorship: authorshipSchema,
  contentRef: contentRefSchema.nullable(),
  /**
   * Bytes of live content added or released by this event, which is what the
   * storage counter is built from (RN-SUB-021). Optional on the wire so an
   * envelope written before the counter existed still parses: the audit trail
   * is append-only, and an event already written has to stay readable.
   */
  storageDelta: z.number().int().default(0),
  /**
   * The id of the request that caused this event, carried to everything that
   * reads it — the relay, the projector, the audit consumer and the workers —
   * so one operation is followed across every log it touched.
   * Optional, so an envelope written before it existed still parses, and so an
   * event no request caused carries none.
   */
  correlationId: z.string().min(1).max(128).optional(),
  payload: z.record(z.string(), z.unknown()),
});

// ---- Payloads ---------------------------------------------------------------

export const subscriptionRequestedPayload = z.object({
  ownerId: userIdSchema,
  ownerEmail: z.string().email(),
  status: subscriptionStatusSchema,
  type: subscriptionTypeSchema,
  quota: storageQuotaSchema,
});

export const subscriptionStatusChangedPayload = z.object({
  from: subscriptionStatusSchema,
  to: subscriptionStatusSchema,
  reviewedBy: userIdSchema.optional(),
  reason: z.string().optional(),
});

/**
 * The status was set directly by the platform, without walking the transition
 * machine. `from` and `to` may be any pair, including one the machine forbids,
 * which is exactly why this is not a SubscriptionApproved.
 */
export const subscriptionStatusSetPayload = z.object({
  from: subscriptionStatusSchema,
  to: subscriptionStatusSchema,
  reviewedBy: userIdSchema.optional(),
});

export const subscriptionPlanChangedPayload = z.object({
  from: z.object({ type: subscriptionTypeSchema, quota: storageQuotaSchema }),
  to: z.object({ type: subscriptionTypeSchema, quota: storageQuotaSchema }),
  reviewedBy: userIdSchema.optional(),
  /** The enterprise subscription a subscription was linked to, as a member's storage (#707). */
  enterpriseId: ulidSchema.optional(),
});

export const ownershipTransferredPayload = z.object({
  fromUserId: userIdSchema,
  toUserId: userIdSchema,
});

/** Retired with the workspace level; kept so the trail stays parseable. */
export const workspaceCreatedPayload = z.object({
  workspaceId: ulidSchema,
  name: z.string().min(1),
  slug: slugSchema,
  isDefault: z.boolean(),
});

export const memberInvitedPayload = z.object({
  inviteeEmail: z.string().email(),
  role: membershipRoleSchema,
  expiresAt: instantSchema,
});

export const memberJoinedPayload = z.object({
  userId: userIdSchema,
  role: membershipRoleSchema,
});

export const memberRoleChangedPayload = z.object({
  userId: userIdSchema,
  from: membershipRoleSchema,
  to: membershipRoleSchema,
});

export const memberRemovedPayload = z.object({
  userId: userIdSchema,
});

export const notebookRoleLimitPayload = z.object({
  notebookId: ulidSchema,
  userId: userIdSchema,
  limit: notebookRoleLimitSchema.optional(),
});

/**
 * A share of a notebook with a person who holds another subscription
 * (RN-ACC-024). The grantee is named by identifier and e-mail, because the
 * trail is read by the owner, who shared with an e-mail.
 */
export const notebookSharePayload = z.object({
  notebookId: ulidSchema,
  granteeUserId: userIdSchema,
  granteeEmail: z.string(),
  /** On an entry written before the profiles (#347), the only access there was. */
  access: z.enum(['read', 'read-write']).optional(),
  /** What the share grants once this happened (#347). */
  profile: z.enum(['model-reader', 'reader', 'content-editor', 'notebook-editor']).optional(),
  /** An increase waiting for the grantee's renewed acceptance, or null. */
  pendingProfile: z
    .enum(['model-reader', 'reader', 'content-editor', 'notebook-editor'])
    .nullable()
    .optional(),
  /** On a change of profile or an answer to an increase: the profile before it. */
  from: z.enum(['model-reader', 'reader', 'content-editor', 'notebook-editor']).optional(),
  /** On an answer to an increase: the profile that was offered. */
  offered: z.enum(['model-reader', 'reader', 'content-editor', 'notebook-editor']).optional(),
  /** On a change of profile: whether it waits for the grantee's acceptance. */
  pending: z.boolean().optional(),
  /** On a departure only: whether the grantee chose to tell the owner (RN-ACC-028). */
  notifyOwner: z.boolean().optional(),
});

export const notebookCreatedPayload = z.object({
  notebookId: ulidSchema,
  name: z.string().min(1),
  slug: slugSchema,
  description: z.string(),
  /** The model it was created from, by its name then (#446); absent on any other creation. */
  fromModel: z.object({ name: z.string().min(1) }).optional(),
});

export const notebookRenamedPayload = z.object({
  notebookId: ulidSchema,
  name: z.string().min(1),
  slug: slugSchema,
});

/**
 * Deleting a notebook is REVERSIBLE and destroys no byte, exactly as deleting a
 * note is (RN-KNW-033): the notebook leaves every listing, its slug goes back to
 * being available, and the content it points at is untouched.
 */
export const notebookDeletedPayload = z.object({
  notebookId: ulidSchema,
  slug: slugSchema,
  noteCount: z.number().int().nonnegative(),
});

export const notebookRestoredPayload = z.object({
  notebookId: ulidSchema,
  slug: slugSchema,
});

/**
 * `created` says the write brought the slot into existence rather than
 * replacing it, which is what the count of the space a subscription holds
 * moves by (#197). Optional so an event written before it stays parseable.
 */
const slotCreatedSchema = z.boolean().optional();

export const guidanceUpdatedPayload = z.object({
  notebookId: ulidSchema,
  created: slotCreatedSchema,
});

/**
 * The Guidance of a notebook was deleted, and the notebook stays (RN-KNW-045).
 * The envelope carries the `ContentRef` that was live and a negative
 * `storageDelta`: the bytes leave the count of the subscription, and the trail
 * keeps naming the content nothing points at any more.
 */
export const guidanceDeletedPayload = z.object({
  notebookId: ulidSchema,
});

/**
 * An agent profile of a notebook was written (#586, RN-KNW-105): created, or
 * a new revision of its body or a new description. Filed under the notebook,
 * like its Guidance; the envelope carries the `ContentRef` of its body.
 */
export const agentProfileUpdatedPayload = z.object({
  notebookId: ulidSchema,
  profile: z.string().min(1).max(40),
  created: slotCreatedSchema,
  /** False when only its description changed: no new revision of its body. */
  revised: z.boolean().optional(),
});

/** An agent profile of a notebook was deleted, and the notebook stays (RN-KNW-105). */
export const agentProfileDeletedPayload = z.object({
  notebookId: ulidSchema,
  profile: z.string().min(1).max(40),
});

export const folderAddedPayload = z.object({
  notebookId: ulidSchema,
  folderId: ulidSchema,
  parentFolderId: ulidSchema.nullable(),
  name: z.string().min(1),
  slug: slugSchema,
  description: z.string().min(1).max(500),
  position: positionSchema,
});

export const folderRenamedPayload = z.object({
  notebookId: ulidSchema,
  folderId: ulidSchema,
  name: z.string().min(1),
  slug: slugSchema,
});

export const folderDescribedPayload = z.object({
  notebookId: ulidSchema,
  folderId: ulidSchema,
  description: z.string().min(1).max(500),
});

export const folderNotesOrderedPayload = z.object({
  notebookId: ulidSchema,
  folderId: ulidSchema,
  noteOrder: z.enum(NOTE_ORDERS),
});

/** How the notebook's notes are drawn and printed, whole, as it now is (#493). */
export const notebookStyledPayload = z.object({
  notebookId: ulidSchema,
  style: notebookStyleSchema,
});

/** The notebook's own tags, whole, as they now are (#601, RN-KNW-111). */
export const notebookTaggedPayload = z.object({
  notebookId: ulidSchema,
  tags: z.array(z.string()),
});

/** A model notebook published to the community catalog, or published again. */
export const modelPublishedPayload = z.object({
  notebookId: ulidSchema,
  publicId: ulidSchema,
  language: z.string().min(1),
});

/** A model notebook withdrawn from the community catalog by its owner. */
export const modelWithdrawnPayload = z.object({
  notebookId: ulidSchema,
  publicId: ulidSchema,
});

/**
 * A model notebook withdrawn from the community catalog by the operator of the
 * installation (RN-PRT-100), with the reason its owner reads.
 */
export const modelWithdrawnByOperatorPayload = z.object({
  notebookId: ulidSchema,
  publicId: ulidSchema,
  reason: z.string().min(1).max(500),
});

export const folderMovedPayload = z.object({
  notebookId: ulidSchema,
  folderId: ulidSchema,
  fromParentFolderId: ulidSchema.nullable(),
  toParentFolderId: ulidSchema.nullable(),
  position: positionSchema,
});

export const folderReorderedPayload = z.object({
  notebookId: ulidSchema,
  folderId: ulidSchema,
  position: positionSchema,
});

/**
 * `noteCount` is what the counters of the removed subtree said at the moment
 * of the removal (ADR-010). It is there because the notebook counter has to drop
 * by it: nothing under the folder is written, so no note event will say so.
 * Eventually consistent in, eventually consistent out.
 */
export const folderRemovedPayload = z.object({
  notebookId: ulidSchema,
  folderId: ulidSchema,
  removedFolderIds: z.array(ulidSchema),
  noteCount: z.number().int().nonnegative().optional(),
});

export const templateUpdatedPayload = z.object({
  notebookId: ulidSchema,
  folderId: ulidSchema,
  created: slotCreatedSchema,
});

/** The Template of a folder was deleted, and the folder stays (RN-KNW-045). */
export const templateDeletedPayload = z.object({
  notebookId: ulidSchema,
  folderId: ulidSchema,
});

/**
 * The purge destroyed a unit: every revision of its content in the store, and
 * its item in the table (RN-KNW-047). The envelope carries the `ContentRef`
 * that was live, so the trail keeps naming what stopped existing, and a
 * `storageDelta` that is negative only when those bytes were still counted —
 * a unit deleted on its own freed them at the deletion, and freeing them
 * twice would make the counter of the subscription lie.
 */
/**
 * What the counters of the space of a subscription move by when a unit is
 * purged (#197): `live` says the unit was still counted when the purge found
 * it — invalidated by its parent rather than deleted on its own — and
 * `revisions` how many revisions of its content the purge destroyed. Both are
 * optional so an event written before them stays parseable.
 */
const purgedUnitShape = {
  live: z.boolean().optional(),
  revisions: z.number().int().nonnegative().optional(),
};

export const notePurgedPayload = z.object({
  notebookId: ulidSchema,
  noteId: ulidSchema,
  folderId: ulidSchema,
  ...purgedUnitShape,
});

export const templatePurgedPayload = z.object({
  notebookId: ulidSchema,
  folderId: ulidSchema,
  ...purgedUnitShape,
});

export const guidancePurgedPayload = z.object({
  notebookId: ulidSchema,
  ...purgedUnitShape,
});

export const agentProfilePurgedPayload = z.object({
  notebookId: ulidSchema,
  profile: z.string().min(1).max(40),
  ...purgedUnitShape,
});

/**
 * The last event of a notebook: nothing of it is left in any table.
 * `folderCount` is how many folders the tree still held, which no
 * `FolderRemoved` will ever say are gone (#197).
 */
export const notebookPurgedPayload = z.object({
  notebookId: ulidSchema,
  folderCount: z.number().int().nonnegative().optional(),
});

/**
 * The name is the `name:` the frontmatter of the content states (§5.3), and
 * it is `null` when the note has none a link could use (RN-KNW-036). It travels
 * here because a projector has to show a note before it has read its body, and
 * it carries no slug: a note is addressed by its identifier, and what a link
 * resolves against is the name itself.
 */
/**
 * The version of the note the write produced, which only grows. Every note
 * event carries it, because the bus promises delivery and not order: it is what
 * a projection compares to leave an older event delivered late without effect.
 * Optional only so an event written before it existed stays parseable.
 */
const noteVersionSchema = z.number().int().positive().optional();

/**
 * A file a notebook keeps, kept and deleted (#166). There is no `FileUpdated`:
 * bytes are replaced by keeping them again under the same name, which is a
 * `FileKept` of its own with the content reference of the new bytes.
 */
export const fileKeptPayload = z.object({
  notebookId: ulidSchema,
  fileId: ulidSchema,
  name: z.string().min(1),
  mimeType: z.string().min(1),
  path: z.string(),
});

export const fileDeletedPayload = fileKeptPayload;

/**
 * A Table of a notebook (#366). What changed is said in words, `changes`,
 * because a schema change is read by a person in the trail and is not
 * replayed by anybody.
 */
export const tableCreatedPayload = z.object({
  notebookId: ulidSchema,
  tableId: ulidSchema,
  name: z.string().min(1),
  columns: z.array(z.string()),
});

export const tableAlteredPayload = z.object({
  notebookId: ulidSchema,
  tableId: ulidSchema,
  name: z.string().min(1),
  changes: z.array(z.string()),
});

export const tableDeletedPayload = z.object({
  notebookId: ulidSchema,
  tableId: ulidSchema,
  name: z.string().min(1),
  rows: z.number().int().nonnegative(),
});

/**
 * Rows written by one operation (#366): which rows and which columns, and
 * never a value, so deleting a row leaves no copy of it in the trail (INV-06,
 * INV-08). Every event of one operation, a call or an import, shares its
 * `operationId`.
 */
export const rowsChangedPayload = z.object({
  notebookId: ulidSchema,
  tableId: ulidSchema,
  table: z.string().min(1),
  operationId: z.string().min(1),
  rows: z.array(z.object({ rowId: z.string().min(1), columns: z.array(z.string()) })),
});

/** A Dashboard of a notebook (#368): named, and never its definition, which is data. */
export const dashboardPayload = z.object({
  notebookId: ulidSchema,
  dashboardId: ulidSchema,
  name: z.string().min(1),
});

/**
 * Whether the note is archived (#740), on every event a projection reads the
 * state of a note from: the bus promises no order, so each one says the whole
 * of it. Absent when it is not.
 */
const archivedMark = z.literal(true).optional();

export const noteCreatedPayload = z.object({
  notebookId: ulidSchema,
  noteId: ulidSchema,
  folderId: ulidSchema,
  name: z.string().min(1).nullable(),
  position: positionSchema,
  version: noteVersionSchema,
});

export const noteUpdatedPayload = z.object({
  notebookId: ulidSchema,
  noteId: ulidSchema,
  folderId: ulidSchema,
  name: z.string().min(1).nullable(),
  /** The line its author left about the change (RN-AUD-012). */
  message: z.string().optional(),
  /** The edit session of the interface the save belongs to (RN-AUD-013). */
  session: ulidSchema.optional(),
  archived: archivedMark,
  version: noteVersionSchema,
});

export const noteReorderedPayload = z.object({
  notebookId: ulidSchema,
  noteId: ulidSchema,
  folderId: ulidSchema,
  position: positionSchema,
  version: noteVersionSchema,
});

/** Carries BOTH sides, because whoever consumes it needs both. */
export const noteMovedPayload = z.object({
  noteId: ulidSchema,
  fromNotebookId: ulidSchema,
  fromFolderId: ulidSchema,
  toNotebookId: ulidSchema,
  toFolderId: ulidSchema,
  position: positionSchema,
  archived: archivedMark,
  version: noteVersionSchema,
});

/**
 * A note set aside, and one brought back (#740). They carry the reference of
 * the content, as a move does, so a projection rebuilds the note from them.
 */
export const noteArchivedPayload = z.object({
  notebookId: ulidSchema,
  noteId: ulidSchema,
  folderId: ulidSchema,
  version: noteVersionSchema,
});

export const noteDeletedPayload = z.object({
  notebookId: ulidSchema,
  noteId: ulidSchema,
  folderId: ulidSchema,
  archived: archivedMark,
  version: noteVersionSchema,
});

export const noteRestoredPayload = z.object({
  notebookId: ulidSchema,
  noteId: ulidSchema,
  folderId: ulidSchema,
  position: positionSchema,
});

export const noteLinksResolvedPayload = z.object({
  notebookId: ulidSchema,
  noteId: ulidSchema,
  resolved: z.array(z.object({ toNoteId: ulidSchema, slug: slugSchema })),
  pending: z.array(slugSchema),
});

export const noteIndexedPayload = z.object({
  notebookId: ulidSchema,
  noteId: ulidSchema,
  chunkCount: z.number().int().nonnegative(),
});

export const linkBrokenPayload = z.object({
  notebookId: ulidSchema,
  fromNoteId: ulidSchema,
  slug: slugSchema,
});

/** Payload schema per event type, for validation on both ends of the bus. */
export const eventPayloadSchemas = {
  SubscriptionRequested: subscriptionRequestedPayload,
  SubscriptionApproved: subscriptionStatusChangedPayload,
  SubscriptionRejected: subscriptionStatusChangedPayload,
  SubscriptionSuspended: subscriptionStatusChangedPayload,
  SubscriptionReactivated: subscriptionStatusChangedPayload,
  SubscriptionCanceled: subscriptionStatusChangedPayload,
  SubscriptionStatusSet: subscriptionStatusSetPayload,
  SubscriptionPlanChanged: subscriptionPlanChangedPayload,
  OwnershipTransferred: ownershipTransferredPayload,
  WorkspaceCreated: workspaceCreatedPayload,
  MemberInvited: memberInvitedPayload,
  MemberJoined: memberJoinedPayload,
  MemberRoleChanged: memberRoleChangedPayload,
  MemberRemoved: memberRemovedPayload,
  NotebookRoleLimitSet: notebookRoleLimitPayload,
  NotebookRoleLimitCleared: notebookRoleLimitPayload,
  NotebookShared: notebookSharePayload,
  NotebookShareAccepted: notebookSharePayload,
  NotebookShareRejected: notebookSharePayload,
  NotebookShareRevoked: notebookSharePayload,
  NotebookShareLeft: notebookSharePayload,
  NotebookShareProfileChanged: notebookSharePayload,
  NotebookShareIncreaseAccepted: notebookSharePayload,
  NotebookShareIncreaseRejected: notebookSharePayload,
  NotebookCreated: notebookCreatedPayload,
  NotebookRenamed: notebookRenamedPayload,
  NotebookDeleted: notebookDeletedPayload,
  NotebookRestored: notebookRestoredPayload,
  GuidanceUpdated: guidanceUpdatedPayload,
  GuidanceDeleted: guidanceDeletedPayload,
  AgentProfileUpdated: agentProfileUpdatedPayload,
  AgentProfileDeleted: agentProfileDeletedPayload,
  FolderAdded: folderAddedPayload,
  FolderRenamed: folderRenamedPayload,
  FolderDescribed: folderDescribedPayload,
  FolderNotesOrdered: folderNotesOrderedPayload,
  NotebookStyled: notebookStyledPayload,
  NotebookTagged: notebookTaggedPayload,
  FolderMoved: folderMovedPayload,
  FolderReordered: folderReorderedPayload,
  FolderRemoved: folderRemovedPayload,
  TemplateUpdated: templateUpdatedPayload,
  TemplateDeleted: templateDeletedPayload,
  NotePurged: notePurgedPayload,
  TemplatePurged: templatePurgedPayload,
  GuidancePurged: guidancePurgedPayload,
  AgentProfilePurged: agentProfilePurgedPayload,
  NotebookPurged: notebookPurgedPayload,
  FileKept: fileKeptPayload,
  FileDeleted: fileDeletedPayload,
  TableCreated: tableCreatedPayload,
  TableAltered: tableAlteredPayload,
  TableDeleted: tableDeletedPayload,
  RowsInserted: rowsChangedPayload,
  RowsUpdated: rowsChangedPayload,
  RowsDeleted: rowsChangedPayload,
  DashboardCreated: dashboardPayload,
  DashboardChanged: dashboardPayload,
  DashboardDeleted: dashboardPayload,
  NoteCreated: noteCreatedPayload,
  NoteUpdated: noteUpdatedPayload,
  NoteReordered: noteReorderedPayload,
  NoteMoved: noteMovedPayload,
  NoteArchived: noteArchivedPayload,
  NoteUnarchived: noteArchivedPayload,
  NoteDeleted: noteDeletedPayload,
  NoteRestored: noteRestoredPayload,
  NoteLinksResolved: noteLinksResolvedPayload,
  NoteIndexed: noteIndexedPayload,
  LinkBroken: linkBrokenPayload,
  ModelPublished: modelPublishedPayload,
  ModelWithdrawn: modelWithdrawnPayload,
  ModelWithdrawnByOperator: modelWithdrawnByOperatorPayload,
} as const;

export type DomainEventTypeName = z.infer<typeof domainEventTypeSchema>;
export type EventEnvelope = z.infer<typeof eventEnvelopeSchema>;

/**
 * Validates an envelope AND its payload against the schema of its own type.
 * Consumers call this before projecting; producers call it before publishing.
 */
export function parseEvent(raw: unknown): EventEnvelope {
  const envelope = eventEnvelopeSchema.parse(raw);
  const payloadSchema = eventPayloadSchemas[envelope.type];
  payloadSchema.parse(envelope.payload);
  return envelope;
}
