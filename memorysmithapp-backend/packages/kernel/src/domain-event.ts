/**
 * Domain events.
 *
 * Every event carries the subscriptionId and the Authorship. Content events
 * carry the COMPLETE ContentRef - contentId, versionId, sha256 and bytes - and
 * not just the versionId: that is what turns the audit trail into a recovery
 * index sufficient to rebuild the mapping between DynamoDB and S3 from scratch
 * (INV-04).
 *
 * Events are published through the transactional outbox (ADR-006), so
 * adding a consumer never touches the core.
 */

import type { Authorship } from './authorship.js';
import type { ContentRef } from './content-ref.js';
import type { SubscriptionId } from './ids.js';
import type { Instant } from './instant.js';
import { ulid } from './ulid.js';

export const ACCESS_EVENT_TYPES = [
  'SubscriptionRequested',
  'SubscriptionApproved',
  'SubscriptionRejected',
  'SubscriptionSuspended',
  'SubscriptionReactivated',
  'SubscriptionCanceled',
  /**
   * The platform set the status DIRECTLY, without walking the transition
   * machine, and the plan of a subscription changed. Both are administrative
   * acts of the platform surface (RN-SUB-008), and both
   * are events of their own precisely because they did not go through the
   * ordinary path: the trail has to say which one it was.
   */
  'SubscriptionStatusSet',
  'SubscriptionPlanChanged',
  'OwnershipTransferred',
  /**
   * RETIRED with the workspace level. It
   * stays in the list for the same reason a retired RN code is never reused:
   * the audit trail is append-only, and an event already written has to stay
   * parseable forever.
   */
  'WorkspaceCreated',
  /**
   * RETIRED in 0.6.0 with the invitation of a member, which left the API until
   * it comes back with a screen. It stays for the reason above.
   */
  'MemberInvited',
  'MemberJoined',
  'MemberRoleChanged',
  'MemberRemoved',
  'NotebookRoleLimitSet',
  'NotebookRoleLimitCleared',
  /**
   * The life of a share, the one door through the boundary of a subscription
   * (RN-ACC-024 to RN-ACC-028). Each is recorded under the subscription that
   * owns the notebook, about that notebook, because who could reach it is part
   * of its life.
   */
  'NotebookShared',
  'NotebookShareAccepted',
  'NotebookShareRejected',
  'NotebookShareRevoked',
  'NotebookShareLeft',
  /** What a share grants changed, or an increase was answered (#347). */
  'NotebookShareProfileChanged',
  'NotebookShareIncreaseAccepted',
  'NotebookShareIncreaseRejected',
] as const;

export const KNOWLEDGE_EVENT_TYPES = [
  'NotebookCreated',
  'NotebookRenamed',
  'NotebookDeleted',
  /** RETIRED in 0.6.0 with restoring; kept so the trail stays parseable. */
  'NotebookRestored',
  /**
   * What the purge destroyed, one event per unit (RN-KNW-047, RN-AUD-010).
   * Each carries the `ContentRef` that was live and the bytes it freed, and
   * each is recorded under the authorship of whoever deleted the unit above
   * it. They are the last thing the trail ever hears about that unit.
   */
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
  // How the notebook's notes are drawn and printed (#493).
  'NotebookStyled',
  // The notebook's own tags (#601).
  'NotebookTagged',
  'FolderAdded',
  'FolderRenamed',
  'FolderDescribed',
  'FolderNotesOrdered',
  'FolderMoved',
  'FolderReordered',
  'FolderRemoved',
  'TemplateUpdated',
  'TemplateDeleted',
  // A file of a notebook. There is no update: bytes are replaced by keeping
  // them again under the same name (#166).
  'FileKept',
  'FileDeleted',
  // A Table of a notebook and its rows (#366). A row event names the rows and
  // the columns it touched and never a value, so the trail keeps no copy of
  // what deleting a row destroys.
  'TableCreated',
  'TableAltered',
  'TableDeleted',
  'RowsInserted',
  'RowsUpdated',
  'RowsDeleted',
  // A Dashboard of a notebook (#368): its definition, kept whole each time.
  'DashboardCreated',
  'DashboardChanged',
  'DashboardDeleted',
  'NoteCreated',
  'NoteUpdated',
  'NoteReordered',
  'NoteMoved',
  // Set aside and brought back (#740): a state of the note, never a revision.
  'NoteArchived',
  'NoteUnarchived',
  'NoteDeleted',
  /**
   * RETIRED in 0.6.0 with restoring, which lost its object when deleting
   * became definitive (RN-KNW-029). It stays for the reason WorkspaceCreated
   * does: the audit trail is append-only, and an event already written has to
   * stay parseable forever.
   */
  'NoteRestored',
] as const;

export const DISCOVERY_EVENT_TYPES = ['NoteLinksResolved', 'NoteIndexed', 'LinkBroken'] as const;

/**
 * A model notebook published to the community catalog, and withdrawn from it,
 * by its owner or by the operator of the installation (RN-PRT-100): what
 * anybody on the internet reads, so the trail says who decided it.
 */
export const PORTABILITY_EVENT_TYPES = [
  'ModelPublished',
  'ModelWithdrawn',
  'ModelWithdrawnByOperator',
] as const;

export const DOMAIN_EVENT_TYPES = [
  ...ACCESS_EVENT_TYPES,
  ...KNOWLEDGE_EVENT_TYPES,
  ...DISCOVERY_EVENT_TYPES,
  ...PORTABILITY_EVENT_TYPES,
] as const;

export type DomainEventType = (typeof DOMAIN_EVENT_TYPES)[number];

/**
 * The audit trail is keyed BY SUBJECT, not by notebook, which is what makes the
 * timeline of a note survive it moving folder and notebook (INV-06).
 */
export type EventSubject =
  | 'SUBSCRIPTION'
  | 'WORKSPACE'
  | 'MEMBER'
  | 'NOTEBOOK'
  | 'FOLDER'
  | 'NOTE'
  // What a notebook keeps beside its notes: bytes with a name (#166).
  | 'FILE'
  // A schema and its rows, kept beside the notes (#366).
  | 'TABLE'
  // A layout of components drawn from the tables (#368).
  | 'DASHBOARD';

export interface DomainEvent<TPayload = Record<string, unknown>> {
  /** ULID: orders the outbox and the audit sort key by generation time. */
  readonly eventId: string;
  readonly type: DomainEventType;
  readonly occurredAt: Instant;
  readonly subscriptionId: SubscriptionId;
  readonly subject: EventSubject;
  readonly subjectId: string;
  readonly authorship: Authorship;
  /** Present on every event that changed content (RN-KNW-027). */
  readonly contentRef: ContentRef | null;
  /**
   * How many bytes of LIVE content this event added (positive) or released
   * (negative), which is what the storage counter of the subscription is built
   * from (RN-SUB-021).
   *
   * The aggregate declares it instead of the counter deriving it from the
   * event type, because the type does not carry the answer: `NoteUpdated` is
   * emitted both by a rename, which changes no content and moves nothing, and
   * by a new body, which moves the difference between two revisions. Only the
   * aggregate knows which of the two just happened.
   *
   * It counts LIVE content: the current revision of every note that is not
   * deleted, plus each guidance and template. Superseded revisions still exist
   * in the store, and are deliberately not counted (see RN-SUB-021 for why).
   */
  readonly storageDelta: number;
  readonly payload: TPayload;
}

export function createEvent<TPayload extends Record<string, unknown>>(input: {
  type: DomainEventType;
  subscriptionId: SubscriptionId;
  subject: EventSubject;
  subjectId: string;
  authorship: Authorship;
  payload: TPayload;
  contentRef?: ContentRef | null;
  storageDelta?: number;
  occurredAt?: Instant;
}): DomainEvent<TPayload> {
  return {
    eventId: ulid(),
    type: input.type,
    occurredAt: input.occurredAt ?? input.authorship.at,
    subscriptionId: input.subscriptionId,
    subject: input.subject,
    subjectId: input.subjectId,
    authorship: input.authorship,
    contentRef: input.contentRef ?? null,
    // Zero by default, so an event that moves no content says so by saying
    // nothing: renaming, reordering and moving are all storage-neutral.
    storageDelta: input.storageDelta ?? 0,
    payload: input.payload,
  };
}

/**
 * The outbound port every aggregate mutation ends at. The production adapter
 * writes into the outbox inside the SAME transaction as the state change; the
 * test adapter records in memory.
 */
export interface EventPublisher {
  publish(events: DomainEvent[]): Promise<void>;
}
