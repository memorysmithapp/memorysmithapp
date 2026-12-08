/**
 * The Audit page (#602): one timeline of what happened across the notebooks a
 * person reaches — the entries of the trail, the Work sessions of the
 * connector, and the reads the agents made — newest first, paged and filtered
 * (RN-AUD-016 to RN-AUD-019).
 */

import { z } from 'zod';

/** A line of the timeline that is no entry of the trail. */
export const TIMELINE_SESSION_KINDS = [
  'WorkSessionStarted',
  'WorkIntentAdded',
  'WorkSessionFinished',
] as const;
export const TIMELINE_READ_KINDS = ['AgentRead', 'AgentSearch'] as const;

/** The longest period one page reads, and the one it reads when none is given. */
export const TIMELINE_DEFAULT_DAYS = 90;
export const TIMELINE_PAGE = 50;
export const TIMELINE_PAGE_MAX = 200;

export const timelineLineSchema = z.object({
  /** Unique across the timeline: the event, the read, or the session and its step. */
  id: z.string(),
  at: z.string(),
  /** An event type of the trail, a step of a Work session, or a read. */
  kind: z.string(),
  notebookId: z.string(),
  /** What the line is about inside the notebook: a note, a folder, a table... */
  subject: z.string().nullable(),
  subjectId: z.string().nullable(),
  userId: z.string(),
  /** Whether the person asking is who did it. */
  you: z.boolean(),
  /** The connector, by the name it gave itself; none for a person in the interface. */
  agent: z.string().nullable(),
  profile: z.string().nullable(),
  session: z.string().nullable(),
  /** What the line says beyond its kind: a name, a title, a query, a tool, a result. */
  detail: z.record(z.string(), z.unknown()),
});
export type TimelineLineDto = z.infer<typeof timelineLineSchema>;

export const timelineNotebookSchema = z.object({
  notebookId: z.string(),
  name: z.string(),
  /** Gone from the shelf: only the lines of its life are left (RN-AUD-011). */
  deleted: z.boolean(),
  /** Shared with this person from another subscription. */
  shared: z.boolean(),
});
export type TimelineNotebookDto = z.infer<typeof timelineNotebookSchema>;

export const timelinePageSchema = z.object({
  lines: z.array(timelineLineSchema),
  /** The cursor of the next, older page; none when this is the last. */
  next: z.string().nullable(),
  /** The notebooks this person may read the timeline of, for the filter. */
  notebooks: z.array(timelineNotebookSchema),
});
export type TimelinePageDto = z.infer<typeof timelinePageSchema>;

/** Who did it, as the filter names it: a person, or a connector. */
export type TimelineWho = { person: string } | { agent: string };

export interface TimelineQuery {
  readonly from: string | null;
  readonly to: string | null;
  readonly notebooks: readonly string[];
  readonly kinds: readonly string[];
  readonly who: TimelineWho | null;
  readonly profile: string | null;
  readonly session: string | null;
  /** Newest first, the default, or oldest first (#629). */
  readonly order: TimelineOrder;
  /** Where the page before ended: `before=` newest first, `after=` oldest first. */
  readonly cursor: string | null;
  readonly limit: number;
}

export type TimelineOrder = 'newest' | 'oldest';

const DAY = /^\d{4}-\d{2}-\d{2}$/;

/**
 * A bound of the period as the address writes it: a day, read as its first
 * instant for `from` and its last for `to`, or an instant. Anything else is
 * no bound.
 */
export function readTimelineBound(written: string | null, edge: 'from' | 'to'): string | null {
  const trimmed = written?.trim() ?? '';
  if (trimmed === '') return null;
  const instant = DAY.test(trimmed)
    ? `${trimmed}T${edge === 'from' ? '00:00:00.000' : '23:59:59.999'}Z`
    : trimmed;
  const parsed = Date.parse(instant);
  return Number.isNaN(parsed) ? null : new Date(parsed).toISOString();
}

/** `person:{userId}` or `agent:{connector}`, as the filter is written in the address. */
export function readTimelineWho(written: string | null): TimelineWho | null {
  const match = /^(person|agent):(.+)$/.exec(written?.trim() ?? '');
  if (!match) return null;
  return match[1] === 'person' ? { person: match[2]! } : { agent: match[2]! };
}

export function writeTimelineWho(who: TimelineWho): string {
  return 'person' in who ? `person:${who.person}` : `agent:${who.agent}`;
}

/** The query of a timeline from the parameters of its address. */
export function readTimelineQuery(params: {
  get(name: string): string | null;
  getAll(name: string): string[];
}): TimelineQuery {
  const limit = Number(params.get('limit') ?? TIMELINE_PAGE);
  const order: TimelineOrder = params.get('order') === 'oldest' ? 'oldest' : 'newest';
  const many = (name: string) =>
    params
      .getAll(name)
      .flatMap((each) => each.split(','))
      .map((each) => each.trim())
      .filter((each) => each !== '');
  return {
    from: readTimelineBound(params.get('from'), 'from'),
    to: readTimelineBound(params.get('to'), 'to'),
    notebooks: many('notebook'),
    kinds: many('kind'),
    who: readTimelineWho(params.get('who')),
    profile: params.get('profile')?.trim() || null,
    session: params.get('session')?.trim().toUpperCase() || null,
    order,
    cursor: params.get(order === 'oldest' ? 'after' : 'before')?.trim() || null,
    limit:
      Number.isInteger(limit) && limit > 0 ? Math.min(limit, TIMELINE_PAGE_MAX) : TIMELINE_PAGE,
  };
}

/**
 * Newest first, or oldest first (#629); at the same instant, by identifier, so
 * the order and the cursor are stable.
 */
export function compareTimelineLines(
  left: TimelineLineDto,
  right: TimelineLineDto,
  order: TimelineOrder = 'newest',
): number {
  const by = (a: string, b: string): number => (a < b ? 1 : a > b ? -1 : 0);
  const newest = left.at !== right.at ? by(left.at, right.at) : by(left.id, right.id);
  return order === 'oldest' ? -newest : newest;
}

/** Where a page ends: the instant and the identifier of its last line. */
export function timelineCursorOf(line: TimelineLineDto): string {
  return `${line.at}|${line.id}`;
}

/**
 * Whether a line comes after the cursor in the order read: older than the line
 * it names newest first, newer oldest first.
 */
export function isPastTimelineCursor(
  line: TimelineLineDto,
  cursor: string,
  order: TimelineOrder = 'newest',
): boolean {
  const [at = '', id = ''] = cursor.split('|');
  return compareTimelineLines({ ...line, at, id }, line, order) < 0;
}

/** Whether a line answers every filter but the notebooks and the period, which bound the reads. */
export function lineAnswers(line: TimelineLineDto, query: TimelineQuery): boolean {
  if (query.kinds.length > 0 && !query.kinds.includes(line.kind)) return false;
  if (query.who) {
    if ('person' in query.who ? line.userId !== query.who.person : line.agent !== query.who.agent) {
      return false;
    }
  }
  if (query.profile && line.profile?.toLowerCase() !== query.profile.toLowerCase()) return false;
  if (query.session && line.session?.toUpperCase() !== query.session) return false;
  return true;
}
