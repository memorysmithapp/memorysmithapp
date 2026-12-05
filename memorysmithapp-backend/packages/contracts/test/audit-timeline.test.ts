/**
 * The query of the Audit page as its address writes it (#602).
 */

import { describe, expect, it } from 'vitest';
import {
  readTimelineQuery,
  readTimelineWho,
  TIMELINE_PAGE,
  TIMELINE_PAGE_MAX,
  writeTimelineWho,
} from '../src/api/audit-timeline.js';

describe('the query of the timeline', () => {
  it('reads a day as its first instant for from and its last for to', () => {
    const read = readTimelineQuery(new URLSearchParams('from=2026-12-01&to=2026-12-03'));
    expect(read.from).toBe('2026-12-01T00:00:00.000Z');
    expect(read.to).toBe('2026-12-03T23:59:59.999Z');
    expect(readTimelineQuery(new URLSearchParams('from=yesterday')).from).toBeNull();
  });

  it('reads notebooks and kinds repeated or separated by commas', () => {
    const read = readTimelineQuery(
      new URLSearchParams('notebook=A&notebook=B&kind=NoteCreated,AgentSearch'),
    );
    expect(read.notebooks).toEqual(['A', 'B']);
    expect(read.kinds).toEqual(['NoteCreated', 'AgentSearch']);
  });

  it('reads who as a person or a connector, and writes it back the same', () => {
    expect(readTimelineWho('person:user-a')).toEqual({ person: 'user-a' });
    expect(readTimelineWho('agent:Claude')).toEqual({ agent: 'Claude' });
    expect(readTimelineWho('somebody')).toBeNull();
    expect(writeTimelineWho({ agent: 'Claude' })).toBe('agent:Claude');
  });

  it('bounds the page and upper-cases the session', () => {
    expect(readTimelineQuery(new URLSearchParams('')).limit).toBe(TIMELINE_PAGE);
    expect(readTimelineQuery(new URLSearchParams('limit=9999')).limit).toBe(TIMELINE_PAGE_MAX);
    expect(readTimelineQuery(new URLSearchParams('limit=-1')).limit).toBe(TIMELINE_PAGE);
    expect(readTimelineQuery(new URLSearchParams('session=01abc')).session).toBe('01ABC');
  });

  it('reads the order, newest first unless oldest is asked, and the cursor of that order (#629)', () => {
    const read = (written: string) => readTimelineQuery(new URLSearchParams(written));
    expect(read('')).toMatchObject({ order: 'newest', cursor: null });
    expect(read('order=sideways&before=x')).toMatchObject({ order: 'newest', cursor: 'x' });
    expect(read('order=oldest&after=y&before=x')).toMatchObject({ order: 'oldest', cursor: 'y' });
  });
});
