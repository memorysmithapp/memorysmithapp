/**
 * Item shapes of mv-knowledge and the translation to and from the aggregates.
 *
 * This file is the only place that knows what an attribute is called. The
 * domain never sees an attribute name, and the item never sees a value object.
 */

import {
  Authorship,
  AgentIdentity,
  ContentId,
  ContentRef,
  type DomainError,
  FolderId,
  Instant,
  NoteId,
  Position,
  Slug,
  type SubscriptionId,
  UserId,
  NotebookId,
  NotebookRoleLimit,
  type DomainEvent,
} from '@memorysmithapp/kernel';
import { Folder } from '../../../domain/notebook/Folder.js';
import type { ContentSlot } from '../../../domain/content-slot/ContentSlot.js';
import { Guidance } from '../../../domain/content-slot/Guidance.js';
import { Template } from '../../../domain/content-slot/Template.js';
import { AgentProfile } from '../../../domain/content-slot/AgentProfile.js';
import { Note } from '../../../domain/note/Note.js';
import type { ContextPart, NoteContextRecord } from '../../../domain/note/NoteContext.js';
import { Notebook } from '../../../domain/notebook/Notebook.js';
import { FolderDescription, FolderName, ShortText, NotebookName } from '../../../domain/values.js';
import { currentCorrelationId } from '@memorysmithapp/observability';
import { notebookStyleOf } from '@memorysmithapp/contracts';

/** A raw item as the DynamoDB document client hands it over. */
export type Item = Record<string, unknown>;

export function unwrapOrThrow<T>(
  result: { ok: true; value: T } | { ok: false; error: DomainError },
): T {
  if (!result.ok) {
    // Stored data that no longer parses is a corrupted row, not a user error.
    throw new Error(`Corrupted item in mv-knowledge: ${result.error.message}`);
  }
  return result.value;
}

export function serializeContentRef(ref: ContentRef | null): Item | null {
  return ref ? ref.toJSON() : null;
}

export function parseContentRef(raw: unknown): ContentRef | null {
  if (!raw) return null;
  return unwrapOrThrow(ContentRef.fromJSON(raw));
}

export function serializeAuthorship(authorship: Authorship): Item {
  return authorship.toJSON();
}

export function parseAuthorship(raw: unknown): Authorship {
  const record = (raw ?? {}) as {
    userId?: string;
    agent?: { clientId: string; clientName: string } | null;
    at?: string;
    workSession?: string;
    agentProfile?: string;
  };
  const user = unwrapOrThrow(UserId.create(String(record.userId)));
  const at = unwrapOrThrow(Instant.fromISO(String(record.at)));
  if (!record.agent) return Authorship.byHuman(user, at);
  const agent = unwrapOrThrow(AgentIdentity.create(record.agent.clientId, record.agent.clientName));
  return Authorship.byAgent(user, agent, at).inWorkSession(
    record.workSession ?? null,
    record.agentProfile ?? null,
  );
}

// ---- Notebook ------------------------------------------------------------------

export function notebookMetaItem(notebook: Notebook, pk: string): Item {
  const item: Item = {
    PK: pk,
    SK: 'META',
    entity: 'NOTEBOOK',
    notebookId: notebook.id.value,
    name: notebook.name.value,
    slug: notebook.slug.value,
    description: notebook.description.value,
    style: { ...notebook.style },
    tags: [...notebook.tags],
    version: notebook.version + 1,
    createdBy: serializeAuthorship(notebook.createdBy),
    createdAt: notebook.createdBy.at.toISOString(),
    updatedAt: notebook.updatedAt.toISOString(),
  };
  // The repository projects this item into GSI1 only while the notebook is live,
  // exactly as a note leaves GSI2 when it is deleted: the listing needs no
  // filter, because a deleted notebook is not in the index at all.
  if (notebook.isDeleted) item['deletedAt'] = notebook.deletedAt?.toISOString();
  return item;
}

export function folderItem(folder: Folder, pk: string, sk: string): Item {
  return {
    PK: pk,
    SK: sk,
    entity: 'FOLDER',
    folderId: folder.id.value,
    parentFolderId: folder.parentFolderId?.value ?? null,
    name: folder.name.value,
    slug: folder.slug.value,
    description: folder.description.value,
    position: folder.position.value,
    noteOrder: folder.noteOrder,
    createdBy: serializeAuthorship(folder.createdBy),
    updatedAt: folder.updatedAt.toISOString(),
  };
}

export function parseFolder(item: Item): Folder {
  const parentRaw = item['parentFolderId'];
  return Folder.rehydrate({
    id: unwrapOrThrow(FolderId.create(String(item['folderId']))),
    parentFolderId: parentRaw ? unwrapOrThrow(FolderId.create(String(parentRaw))) : null,
    name: unwrapOrThrow(FolderName.create(String(item['name']))),
    slug: unwrapOrThrow(Slug.create(String(item['slug']))),
    description: unwrapOrThrow(FolderDescription.create(String(item['description']))),
    position: unwrapOrThrow(Position.create(String(item['position']))),
    // A folder written before folders declared an order has none: `manual`.
    noteOrder: item['noteOrder'] === 'alphabetical' ? 'alphabetical' : 'manual',
    createdBy: parseAuthorship(item['createdBy']),
    updatedAt: unwrapOrThrow(Instant.fromISO(String(item['updatedAt']))),
  });
}

/**
 * Rebuilds the aggregate from the items of ONE Query: the META item, the
 * folders, the counters and the ceilings, all from the same partition.
 */
export function parseNotebook(items: Item[], subscriptionId: SubscriptionId): Notebook | null {
  const meta = items.find((item) => item['SK'] === 'META');
  if (!meta) return null;

  const folders: Folder[] = [];
  const noteCounts = new Map<string, number>();
  const archivedCounts = new Map<string, number>();
  const limits = new Map<string, NotebookRoleLimit>();
  const templatedFolderIds = new Set<string>();
  let notebookNoteCount = 0;
  let contentChangedAt: Instant | null = null;
  let hasGuidance = false;

  for (const item of items) {
    const sk = String(item['SK']);
    if (sk.startsWith('FOLDER#')) folders.push(parseFolder(item));
    else if (sk === 'FSTAT') {
      notebookNoteCount = Number(item['noteCount'] ?? 0);
      // Absent until a note of the notebook changes after #546 shipped.
      const at = item['contentChangedAt']
        ? Instant.fromISO(String(item['contentChangedAt']))
        : null;
      contentChangedAt = at?.ok ? at.value : null;
    } else if (sk.startsWith('FSTAT#')) {
      noteCounts.set(sk.slice('FSTAT#'.length), Number(item['noteCount'] ?? 0));
      archivedCounts.set(sk.slice('FSTAT#'.length), Number(item['archivedCount'] ?? 0));
    } else if (sk.startsWith('FTPL#')) {
      // The Template items of the notebook. They are aggregates of their own
      // and are NOT loaded here: what the tree takes from them is which
      // folders carry one (RN-KNW-044).
      templatedFolderIds.add(sk.slice('FTPL#'.length));
    } else if (sk === 'GUIDANCE') hasGuidance = true;
    else if (sk.startsWith('LIMIT#')) {
      limits.set(sk.slice('LIMIT#'.length), NotebookRoleLimit.VIEWER);
    }
  }

  return Notebook.rehydrate({
    id: unwrapOrThrow(NotebookId.create(String(meta['notebookId']))),
    subscriptionId,
    name: unwrapOrThrow(NotebookName.create(String(meta['name']))),
    slug: unwrapOrThrow(Slug.create(String(meta['slug']))),
    description: unwrapOrThrow(ShortText.create(String(meta['description'] ?? ''))),
    folders,
    limits,
    noteCounts,
    archivedCounts,
    notebookNoteCount,
    templatedFolderIds,
    hasGuidance,
    version: Number(meta['version'] ?? 0),
    createdBy: parseAuthorship(meta['createdBy']),
    updatedAt: unwrapOrThrow(Instant.fromISO(String(meta['updatedAt']))),
    deletedAt: meta['deletedAt'] ? unwrapOrThrow(Instant.fromISO(String(meta['deletedAt']))) : null,
    // A notebook written before it had a style carries the default (#493).
    style: notebookStyleOf(meta['style']),
    // A notebook written before it had tags carries none (#601).
    tags: Array.isArray(meta['tags']) ? meta['tags'].map(String) : [],
    contentChangedAt,
  });
}

// ---- Content Slots: the Guidance of a notebook, the Template of a folder ----

/**
 * One shape for both, because what differs between them is the key and not the
 * item: a pointer to the revision in force, who wrote it and the version the
 * optimistic lock expects.
 */
export function contentSlotItem(slot: ContentSlot, pk: string, sk: string): Item {
  return {
    PK: pk,
    SK: sk,
    entity: slot.role,
    notebookId: slot.notebookId.value,
    ...(slot.folderId ? { folderId: slot.folderId.value } : {}),
    contentRef: serializeContentRef(slot.ref),
    createdBy: serializeAuthorship(slot.createdBy),
    updatedBy: serializeAuthorship(slot.updatedBy),
    updatedAt: slot.updatedBy.at.toISOString(),
    version: slot.version + 1,
  };
}

export function parseGuidance(item: Item, subscriptionId: SubscriptionId): Guidance {
  return Guidance.rehydrate({
    subscriptionId,
    notebookId: unwrapOrThrow(NotebookId.create(String(item['notebookId']))),
    ref: parseContentRef(item['contentRef']) as ContentRef,
    createdBy: parseAuthorship(item['createdBy']),
    updatedBy: parseAuthorship(item['updatedBy']),
    version: Number(item['version'] ?? 0),
  });
}

/** An agent profile (#586): the slot, plus the name and description a list shows. */
export function agentProfileItem(profile: AgentProfile, pk: string, sk: string): Item {
  return {
    ...contentSlotItem(profile, pk, sk),
    name: profile.name,
    description: profile.description,
  };
}

export function parseAgentProfile(item: Item, subscriptionId: SubscriptionId): AgentProfile {
  return AgentProfile.rehydrate({
    subscriptionId,
    notebookId: unwrapOrThrow(NotebookId.create(String(item['notebookId']))),
    name: String(item['name']),
    description: String(item['description'] ?? ''),
    ref: parseContentRef(item['contentRef']) as ContentRef,
    createdBy: parseAuthorship(item['createdBy']),
    updatedBy: parseAuthorship(item['updatedBy']),
    version: Number(item['version'] ?? 0),
  });
}

export function parseTemplate(item: Item, subscriptionId: SubscriptionId): Template {
  return Template.rehydrate({
    subscriptionId,
    notebookId: unwrapOrThrow(NotebookId.create(String(item['notebookId']))),
    folderId: unwrapOrThrow(FolderId.create(String(item['folderId']))),
    ref: parseContentRef(item['contentRef']) as ContentRef,
    createdBy: parseAuthorship(item['createdBy']),
    updatedBy: parseAuthorship(item['updatedBy']),
    version: Number(item['version'] ?? 0),
  });
}

// ---- Note -------------------------------------------------------------------

export function noteItem(
  note: Note,
  keys: { pk: string; sk: string; gsi2pk: string; gsi2sk: string },
): Item {
  const item: Item = {
    PK: keys.pk,
    SK: keys.sk,
    entity: 'NOTE',
    noteId: note.id.value,
    notebookId: note.notebookId.value,
    folderId: note.folderId.value,
    position: note.position.value,
    bodyRef: serializeContentRef(note.bodyRef),
    createdBy: serializeAuthorship(note.createdBy),
    updatedBy: serializeAuthorship(note.updatedBy),
    updatedAt: note.updatedBy.at.toISOString(),
    version: note.version + 1,
  };
  // The name is the `name:` the body states, and a note may have
  // none. The attribute is absent rather than empty in that case, because an
  // empty string is a name somebody wrote and this is the absence of one
  // (RN-KNW-036).
  if (note.name !== null) item['name'] = note.name;
  // The context the live revision was written against, when its caller
  // declared one (#348). On the note's own item: no other item enters the
  // transaction of a note (INV-10).
  if (note.context) {
    item['contextRead'] = { ...note.context.read };
    item['contextStale'] = [...note.context.stale];
  }
  // Absent when it is not archived, so a note written before #740 is a note
  // nobody archived. Only the authorship is kept: its instant is since when.
  if (note.archivedBy) item['archivedBy'] = serializeAuthorship(note.archivedBy);
  if (note.isDeleted) {
    item['deletedAt'] = note.deletedAt?.toISOString();
    item['deletedBy'] = serializeAuthorship(note.updatedBy);
  } else {
    // GSI2 is sparse: these two attributes exist only while the note is live,
    // so a deleted note disappears from every listing with no filter anywhere.
    item['GSI2PK'] = keys.gsi2pk;
    item['GSI2SK'] = keys.gsi2sk;
  }
  return item;
}

const CONTEXT_PARTS: readonly ContextPart[] = ['guidance', 'template', 'structure'];

function parseNoteContext(item: Item): NoteContextRecord | null {
  const read = item['contextRead'] as Record<string, unknown> | undefined;
  if (!read || typeof read !== 'object') return null;
  const text = (value: unknown): string | null => (typeof value === 'string' ? value : null);
  const stale = Array.isArray(item['contextStale'])
    ? (item['contextStale'] as unknown[]).filter((part): part is ContextPart =>
        CONTEXT_PARTS.includes(part as ContextPart),
      )
    : [];
  return {
    read: {
      guidance: text(read['guidance']),
      template: text(read['template']),
      structure: String(read['structure'] ?? ''),
    },
    stale,
  };
}

export function parseNote(item: Item, subscriptionId: SubscriptionId): Note {
  const deletedAt = item['deletedAt'];
  return Note.rehydrate({
    id: unwrapOrThrow(NoteId.create(String(item['noteId']))),
    subscriptionId,
    notebookId: unwrapOrThrow(NotebookId.create(String(item['notebookId']))),
    folderId: unwrapOrThrow(FolderId.create(String(item['folderId']))),
    name: item['name'] === undefined ? null : String(item['name']),
    position: unwrapOrThrow(Position.create(String(item['position']))),
    bodyRef: parseContentRef(item['bodyRef']) as ContentRef,
    createdBy: parseAuthorship(item['createdBy']),
    updatedBy: parseAuthorship(item['updatedBy']),
    deletedAt: deletedAt ? unwrapOrThrow(Instant.fromISO(String(deletedAt))) : null,
    context: parseNoteContext(item),
    archivedBy: item['archivedBy'] ? parseAuthorship(item['archivedBy']) : null,
    version: Number(item['version'] ?? 0),
  });
}

// ---- Outbox -----------------------------------------------------------------

/** Seven days, matching the outbox retention. */
const OUTBOX_TTL_DAYS = 7;

export function outboxItem(event: DomainEvent, pk: string, sk: string): Item {
  // The request that caused the event, read from the scope the edge opened:
  // the domain never sees it, and every reader of the event logs it.
  const correlationId = currentCorrelationId();
  return {
    PK: pk,
    SK: sk,
    entity: 'EVENT',
    eventId: event.eventId,
    type: event.type,
    occurredAt: event.occurredAt.toISOString(),
    subscriptionId: event.subscriptionId.value,
    subject: event.subject,
    subjectId: event.subjectId,
    authorship: serializeAuthorship(event.authorship),
    contentRef: serializeContentRef(event.contentRef),
    storageDelta: event.storageDelta,
    ...(correlationId ? { correlationId } : {}),
    payload: event.payload,
    ttl: event.occurredAt.plusDays(OUTBOX_TTL_DAYS).toEpochSeconds(),
  };
}

/** The wire shape the relay publishes to EventBridge (contracts package). */
export function eventEnvelopeFrom(item: Item): Item {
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
    ...(item['correlationId'] ? { correlationId: item['correlationId'] } : {}),
    payload: item['payload'] ?? {},
  };
}

export { ContentId };
