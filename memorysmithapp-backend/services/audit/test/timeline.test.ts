/**
 * The query of the Audit page over its sources (#602, RN-AUD-016): merged
 * newest first, each line once, filtered, and paged by a cursor that loses
 * no line and repeats none.
 */

import { describe, expect, it } from 'vitest';
import { readTimelineQuery, type TimelineLineDto } from '@memorysmithapp/contracts';
import { Instant } from '@memorysmithapp/kernel';
import { GetTimeline, type TimelineSource } from '../src/adapters/inbound/timeline.js';

function line(id: string, at: string, notebookId: string, extra: Partial<TimelineLineDto> = {}) {
  return {
    id,
    at,
    kind: 'NoteCreated',
    notebookId,
    subject: 'NOTE',
    subjectId: id,
    userId: 'user-a',
    you: true,
    agent: null,
    profile: null,
    session: null,
    detail: {},
    ...extra,
  } satisfies TimelineLineDto;
}

function source(notebookId: string, lines: TimelineLineDto[]): TimelineSource & { asked: number } {
  const made = {
    asked: 0,
    notebook: { notebookId, name: notebookId, deleted: false, shared: false },
    lines: async (from: Instant | null, to: Instant | null) => {
      made.asked += 1;
      return lines.filter(
        (each) => (!from || each.at >= from.toISOString()) && (!to || each.at <= to.toISOString()),
      );
    },
  };
  return made;
}

const query = (written: string) => readTimelineQuery(new URLSearchParams(written));
const NOW = Instant.fromISO('2026-12-04T12:00:00.000Z');

describe('the timeline over its sources', () => {
  const a = source('A', [
    line('a1', '2026-12-01T10:00:00.000Z', 'A'),
    line('a2', '2026-12-03T10:00:00.000Z', 'A', {
      agent: 'Claude',
      profile: 'Smith',
      session: 'S1',
    }),
    line('s1#start', '2026-12-03T09:00:00.000Z', 'A', {
      kind: 'WorkSessionStarted',
      session: 'S1',
    }),
  ]);
  const b = source('B', [
    line('b1', '2026-12-02T10:00:00.000Z', 'B', { kind: 'NotebookRenamed', userId: 'user-b' }),
    // The same session, touching a second notebook: one line.
    line('s1#start', '2026-12-03T09:00:00.000Z', 'B', {
      kind: 'WorkSessionStarted',
      session: 'S1',
    }),
  ]);
  const timeline = () =>
    new GetTimeline(
      async () => [a, b],
      () => (NOW.ok ? NOW.value : Instant.now()),
    );

  it('merges the notebooks newest first, each line once', async () => {
    const page = await timeline().execute(query(''));
    if (!page.ok) throw new Error('page');
    expect(page.value.lines.map((each) => each.id)).toEqual(['a2', 's1#start', 'b1', 'a1']);
    expect(page.value.next).toBeNull();
  });

  it('reads only the notebooks filtered, and filters by kind, who, profile and session', async () => {
    a.asked = 0;
    b.asked = 0;
    const onlyB = await timeline().execute(query('notebook=B'));
    expect(onlyB.ok && onlyB.value.lines.map((each) => each.id)).toEqual(['s1#start', 'b1']);
    expect([a.asked, b.asked]).toEqual([0, 1]);
    const ids = async (written: string) => {
      const page = await timeline().execute(query(written));
      return page.ok ? page.value.lines.map((each) => each.id) : null;
    };
    expect(await ids('kind=NotebookRenamed,WorkSessionStarted')).toEqual(['s1#start', 'b1']);
    expect(await ids('who=person:user-b')).toEqual(['b1']);
    expect(await ids('who=agent:Claude')).toEqual(['a2']);
    expect(await ids('profile=smith')).toEqual(['a2']);
    expect(await ids('session=s1')).toEqual(['a2', 's1#start']);
    expect(await ids('from=2026-12-02&to=2026-12-02')).toEqual(['b1']);
  });

  it('pages by a cursor that loses no line and repeats none', async () => {
    const seen: string[] = [];
    let before = '';
    for (let pages = 0; pages < 5; pages++) {
      const page = await timeline().execute(
        query(`limit=1${before ? `&before=${encodeURIComponent(before)}` : ''}`),
      );
      if (!page.ok) throw new Error('page');
      seen.push(...page.value.lines.map((each) => each.id));
      if (!page.value.next) break;
      before = page.value.next;
    }
    expect(seen).toEqual(['a2', 's1#start', 'b1', 'a1']);
  });

  it('pages oldest first by a cursor going forward, losing no line and repeating none (#629)', async () => {
    const seen: string[] = [];
    let after = '';
    for (let pages = 0; pages < 5; pages++) {
      const page = await timeline().execute(
        query(`order=oldest&limit=1${after ? `&after=${encodeURIComponent(after)}` : ''}`),
      );
      if (!page.ok) throw new Error('page');
      seen.push(...page.value.lines.map((each) => each.id));
      if (!page.value.next) break;
      after = page.value.next;
    }
    expect(seen).toEqual(['a1', 'b1', 's1#start', 'a2']);
    // A cursor written for the other order is not read as this one's.
    const ignored = await timeline().execute(
      query('order=oldest&before=2026-12-02T10:00:00.000Z|b1'),
    );
    expect(ignored.ok && ignored.value.lines.map((each) => each.id)).toEqual([
      'a1',
      'b1',
      's1#start',
      'a2',
    ]);
  });

  it('reads the last ninety days when no period is given', async () => {
    const old = source('C', [line('c1', '2026-08-01T10:00:00.000Z', 'C')]);
    const page = await new GetTimeline(
      async () => [old],
      () => (NOW.ok ? NOW.value : Instant.now()),
    ).execute(query(''));
    expect(page.ok && page.value.lines).toEqual([]);
  });
});
