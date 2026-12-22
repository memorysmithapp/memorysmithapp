/**
 * HTTP surface of svc-audit:
 *
 *   GET /notebooks/:v/notes/:n/history
 *   GET /notebooks/:v/notes/:n/revisions/:versionId
 *   GET /notebooks/:v/notes/:n/revisions?asOf=
 *   GET /notebooks/:v/activity?from=&to=
 *   GET /timeline?from=&to=&notebook=&kind=&who=&profile=&session=&before=
 *
 * Everything here is a read. There is no write route, because the only writer
 * is the event consumer, and there is no update route anywhere, because the
 * table refuses one by IAM.
 *
 * A read of the trail is about a note OF A NOTEBOOK. The trail is indexed by
 * the note alone, because a note keeps its history across a move (RN-AUD-004),
 * and that is a fact of the store, never of the surface: a caller addresses a
 * note where it lives, and is answered about the note that lives there.
 */

import { Hono, type Context } from 'hono';
import {
  DomainError,
  httpStatusFor,
  type Result,
  type SubscriptionContext,
} from '@memorysmithapp/kernel';
import { readTimelineQuery } from '@memorysmithapp/contracts';
import type { AuditEvent } from '../../domain/index.js';
import type {
  GetNoteHistory,
  GetNotebookActivity,
  GetNotebookHistory,
  ReadRevision,
} from '../../application/index.js';
import { SAID, type GetTimeline, type TimelineSource } from './timeline.js';

/**
 * The verified context travels with the request. Passing the subscription as a
 * bare string would mean rebuilding it downstream, and a value object that can
 * be rebuilt from a string is no longer the guarantee PE2 relies on.
 */
export interface AuditRequest {
  readonly subscription: SubscriptionContext;
  /**
   * Whether that notebook still holds that note, LIVE: the note itself, the
   * folder it lives in and the notebook above it (RN-KNW-046). Deleting is one
   * write on the unit deleted and nothing under it is rewritten, so the trail
   * cannot answer this out of its own entries — what is invalid left no event
   * of its own, and waiting for the purge to say so is what let a deleted note
   * serve its history and its content for a minute.
   */
  readonly holdsNote: (notebookId: string, noteId: string) => Promise<boolean>;
  /**
   * Why the content of that note is not given to whoever asks, or null when it
   * is: an agent reads no revision of an archived note, past ones included
   * (RN-KNW-121). The rule is Knowledge's, and so is the refusal.
   */
  readonly contentRefusal?: (notebookId: string, noteId: string) => Promise<DomainError | null>;
  /** Whether the person asking reads that notebook, live (#446). */
  readonly canRead: (notebookId: string) => Promise<boolean>;
  /**
   * Whether the person asking reaches this subscription as a guest, through a
   * share of one of its notebooks (RN-ACC-026), and not as one of its own
   * people. A guest reads a notebook's trail only while they read the
   * notebook; the subscription's own people read a deleted one's too.
   */
  readonly guest: boolean;
  /**
   * The notebooks of the Audit page, each read under its own subscription
   * (#602): those the person reaches today, and for the owner the life of the
   * ones deleted. None where the composition gives none.
   */
  readonly timelineSources?: () => Promise<TimelineSource[]>;
}

export interface AuditUseCases {
  readonly noteHistory: (request: AuditRequest) => GetNoteHistory;
  readonly notebookActivity: (request: AuditRequest) => GetNotebookActivity;
  readonly notebookHistory: (request: AuditRequest) => GetNotebookHistory;
  readonly readRevision: (request: AuditRequest) => ReadRevision;
  /** The timeline of every notebook the person reaches (#602). */
  readonly timeline: (request: AuditRequest) => GetTimeline;
}

export { GetTimeline, lineOfEvent, type TimelineSource } from './timeline.js';

type Variables = { audit: AuditRequest };

/**
 * What of a payload an entry says: what a line of the timeline says, and
 * whether the write created what it names, which the connector reads.
 * Never an address: a share's event names the person it was made with,
 * whom another reader of the notebook does not see.
 */
const ENTRY_SAID: readonly string[] = [...SAID, 'created'];

function payloadOf(event: AuditEvent): Record<string, unknown> {
  const said: Record<string, unknown> = {};
  for (const key of ENTRY_SAID) {
    const value = event.payload[key];
    if (
      typeof value === 'string' ||
      typeof value === 'number' ||
      typeof value === 'boolean' ||
      Array.isArray(value)
    ) {
      said[key] = value;
    }
  }
  return said;
}

function entryToDto(event: AuditEvent): Record<string, unknown> {
  return {
    eventId: event.eventId,
    type: event.type,
    subject: event.subject,
    subjectId: event.subjectId,
    occurredAt: event.occurredAt.toISOString(),
    authorship: event.authorship.toJSON(),
    contentRef: event.contentRef ? event.contentRef.toJSON() : null,
    message: typeof event.payload['message'] === 'string' ? event.payload['message'] : null,
    session: typeof event.payload['session'] === 'string' ? event.payload['session'] : null,
    payload: payloadOf(event),
  };
}

function fail(c: Context, error: DomainError): Response {
  return c.json({ code: error.code, message: error.message }, httpStatusFor(error) as 400);
}

function present<T, U>(c: Context, result: Result<T, DomainError>, map: (value: T) => U): Response {
  return result.ok ? c.json(map(result.value) as object, 200) : fail(c, result.error);
}

/**
 * A note under anything deleted answers as missing here too, the instant it is
 * deleted and not when the purge gets to it, and so does a note addressed
 * through a notebook that does not hold it.
 */
async function guardNote(
  request: AuditRequest,
  notebookId: string,
  noteId: string,
): Promise<DomainError | null> {
  return (await request.holdsNote(notebookId, noteId))
    ? null
    : DomainError.notFound('Note not found');
}

export function createAuditRoutes(useCases: AuditUseCases): Hono<{ Variables: Variables }> {
  const app = new Hono<{ Variables: Variables }>();

  app.get('/notebooks/:v/notes/:n/history', async (c) => {
    const request = c.get('audit');
    const noteId = c.req.param('n') ?? '';
    const denied = await guardNote(request, c.req.param('v') ?? '', noteId);
    if (denied) return fail(c, denied);

    return present(c, await useCases.noteHistory(request).execute(noteId), (entries) => ({
      noteId,
      entries: entries.map(entryToDto),
    }));
  });

  /** The revision in force on a date, rebuilt from the trail (RN-AUD-005). */
  app.get('/notebooks/:v/notes/:n/revisions', async (c) => {
    const request = c.get('audit');
    const noteId = c.req.param('n') ?? '';
    const denied = await guardNote(request, c.req.param('v') ?? '', noteId);
    if (denied) return fail(c, denied);
    const refused = await request.contentRefusal?.(c.req.param('v') ?? '', noteId);
    if (refused) return fail(c, refused);

    const read = await useCases.readRevision(request).execute({
      noteId,
      asOf: c.req.query('asOf'),
    });
    return present(c, read, ({ event, content }) => ({
      noteId,
      occurredAt: event.occurredAt.toISOString(),
      authorship: event.authorship.toJSON(),
      contentRef: event.contentRef?.toJSON(),
      content,
    }));
  });

  app.get('/notebooks/:v/notes/:n/revisions/:versionId', async (c) => {
    const request = c.get('audit');
    const noteId = c.req.param('n') ?? '';
    const denied = await guardNote(request, c.req.param('v') ?? '', noteId);
    if (denied) return fail(c, denied);
    const refused = await request.contentRefusal?.(c.req.param('v') ?? '', noteId);
    if (refused) return fail(c, refused);

    const read = await useCases.readRevision(request).execute({
      noteId,
      versionId: c.req.param('versionId'),
    });
    return present(c, read, ({ event, content }) => ({
      noteId,
      occurredAt: event.occurredAt.toISOString(),
      authorship: event.authorship.toJSON(),
      contentRef: event.contentRef?.toJSON(),
      content,
    }));
  });

  /**
   * The history of a notebook as its overview shows it (#446): from its
   * creation, the model it came from included, to its last change.
   */
  app.get('/notebooks/:v/history', async (c) => {
    const history = await useCases.notebookHistory(c.get('audit')).execute(c.req.param('v') ?? '');
    return present(c, history, (value) => value);
  });

  app.get('/notebooks/:v/activity', async (c) => {
    const request = c.get('audit');
    const notebookId = c.req.param('v') ?? '';
    /**
     * The subscription's own people get no check of the notebook, and that is
     * the point: the activity of a notebook somebody DELETED is what a trail
     * exists to answer, the deletion itself included, and the subscription is
     * what bounds their read. A guest reads it only while they read the
     * notebook, and anything else answers as missing (INV-09).
     */
    if (request.guest && !(await request.canRead(notebookId))) {
      return fail(c, DomainError.notFound('Notebook not found'));
    }
    const activity = await useCases.notebookActivity(request).execute({
      notebookId,
      from: c.req.query('from'),
      to: c.req.query('to'),
    });
    return present(c, activity, (entries) => ({
      notebookId,
      entries: entries.map(entryToDto),
    }));
  });

  /**
   * The Audit page (#602, RN-AUD-016): every notebook the person reaches,
   * newest first. Which notebooks those are is the composition root's
   * question, asked anew on every page, so a notebook that left the person's
   * reach leaves the timeline at once (INV-09).
   */
  app.get('/timeline', async (c) => {
    const url = new URL(c.req.url);
    const page = await useCases
      .timeline(c.get('audit'))
      .execute(readTimelineQuery(url.searchParams));
    return present(c, page, (value) => value);
  });

  return app;
}
