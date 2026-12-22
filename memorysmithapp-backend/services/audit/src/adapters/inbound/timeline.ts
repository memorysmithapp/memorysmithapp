/**
 * The timeline of the Audit page (#602, RN-AUD-016 to RN-AUD-019): what
 * happened across every notebook a person reaches, newest first, paged.
 *
 * The trail is indexed by notebook (GSI1), never by subscription, so a page
 * reads each notebook it covers over the period and merges them. The sources
 * are handed in by the composition root, which alone knows which notebooks the
 * person reaches today and under which subscription each one is read; the
 * lines that are no entry of the trail — the Work sessions, the reads of the
 * agents — come through the same port, already as lines.
 */

import {
  compareTimelineLines,
  isPastTimelineCursor,
  lineAnswers,
  TIMELINE_DEFAULT_DAYS,
  timelineCursorOf,
  type TimelineLineDto,
  type TimelineNotebookDto,
  type TimelineQuery,
} from '@memorysmithapp/contracts';
import { Instant, ok, type DomainError, type Result } from '@memorysmithapp/kernel';
import type { AuditEvent } from '../../domain/index.js';

/**
 * One notebook of the timeline, and how its lines are read over a period. A
 * source of no notebook holds the lines of the person's account, such as the
 * assistants they disconnected (#695): a filter by notebook leaves it out.
 */
export interface TimelineSource {
  readonly notebook: TimelineNotebookDto | null;
  lines(from: Instant | null, to: Instant | null): Promise<TimelineLineDto[]>;
}

/** What of a payload a line says: names and identifiers, never an address or a content. */
export const SAID = [
  'name',
  'slug',
  'path',
  'title',
  'folderId',
  'noteId',
  'tableId',
  'table',
  'toNotebookId',
  'toFolderId',
  'from',
  'to',
  'message',
  'tags',
  'profile',
  'description',
  'role',
  'version',
  'rows',
  // Why the operator of the installation withdrew a model, which its owner reads (RN-PRT-100).
  'reason',
] as const;

/** An entry of the trail as a line of the timeline. */
export function lineOfEvent(
  event: AuditEvent,
  notebookId: string,
  asking: string,
): TimelineLineDto {
  const detail: Record<string, unknown> = {};
  for (const key of SAID) {
    const value = event.payload[key];
    if (typeof value === 'string' || typeof value === 'number' || Array.isArray(value)) {
      detail[key] = value;
    }
  }
  return {
    id: event.eventId,
    at: event.occurredAt.toISOString(),
    kind: event.type,
    notebookId,
    subject: event.subject,
    subjectId: event.subjectId,
    userId: event.authorship.user.value,
    you: event.authorship.user.value === asking,
    agent: event.authorship.agent?.clientName ?? null,
    profile: event.authorship.agentProfile ?? null,
    session: event.authorship.workSession ?? null,
    detail,
  };
}

export class GetTimeline {
  constructor(
    private readonly sources: () => Promise<TimelineSource[]>,
    private readonly now: () => Instant = () => Instant.now(),
  ) {}

  async execute(
    query: TimelineQuery,
  ): Promise<
    Result<
      { lines: TimelineLineDto[]; next: string | null; notebooks: TimelineNotebookDto[] },
      DomainError
    >
  > {
    const all = await this.sources();
    // A notebook out of reach is no filter at all: it narrows to nothing (INV-09).
    const read =
      query.notebooks.length > 0
        ? all.filter(
            (source) => source.notebook && query.notebooks.includes(source.notebook.notebookId),
          )
        : all;
    const cursorAt = query.cursor?.split('|')[0] ?? null;
    const oldest = query.order === 'oldest';
    // A page starts at the cursor: nothing on the side already read is read,
    // which is the end of the period newest first and its start oldest first.
    const fromWritten =
      oldest && cursorAt && (!query.from || cursorAt > query.from) ? cursorAt : query.from;
    const from = fromWritten
      ? Instant.fromISO(fromWritten)
      : ok(this.now().plusDays(-TIMELINE_DEFAULT_DAYS));
    const toWritten =
      !oldest && cursorAt && (!query.to || cursorAt < query.to) ? cursorAt : (query.to ?? null);
    const to = toWritten ? Instant.fromISO(toWritten) : null;
    const lower = from.ok ? from.value : null;
    const upper = to && to.ok ? to.value : null;

    const seen = new Set<string>();
    const lines = (await Promise.all(read.map((source) => source.lines(lower, upper))))
      .flat()
      // A session that touched two notebooks is one line, under the first.
      .filter((line) => (seen.has(line.id) ? false : (seen.add(line.id), true)))
      .filter((line) => lineAnswers(line, query))
      .filter((line) => !query.cursor || isPastTimelineCursor(line, query.cursor, query.order))
      .sort((left, right) => compareTimelineLines(left, right, query.order));

    const page = lines.slice(0, query.limit);
    const last = page[page.length - 1];
    return ok({
      lines: page,
      next: lines.length > query.limit && last ? timelineCursorOf(last) : null,
      notebooks: all
        .flatMap((source) => (source.notebook ? [source.notebook] : []))
        .sort((left, right) => left.name.localeCompare(right.name)),
    });
  }
}
