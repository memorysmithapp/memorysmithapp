import { describe, expect, it } from 'vitest';
import type { WorkSessionDto } from '@memorysmithapp/contracts';
import { sessionState, skillOfKind, stepCount } from './work-sessions';

function session(overrides: Partial<WorkSessionDto>): WorkSessionDto {
  return {
    sessionId: '01JBQ2X0000000000000000WS1',
    status: 'open',
    userId: 'user-1',
    agent: { clientId: 'https://claude.ai/mcp', clientName: 'Claude' },
    intents: [
      {
        kind: 'keep-files',
        description: 'Keep the photo',
        profile: null,
        notebooks: ['01JBQ2X00000000000000000V1'],
        releases: ['keep_file'],
        steps: [
          { id: 'read-skill', does: 'Read the skill keep-files', done: true },
          { id: 'upload', does: 'Upload the file', done: true },
          { id: 'reference', does: 'Write the note', done: false },
        ],
        ran: ['keep_file'],
        addedAt: '2026-12-03T10:00:00.000Z',
      },
    ],
    reads: [],
    startedAt: '2026-12-03T10:00:00.000Z',
    lastCallAt: '2026-12-03T10:05:00.000Z',
    expiresAt: '2026-12-03T12:05:00.000Z',
    finishedAt: null,
    result: null,
    summary: null,
    pending: [],
    ...overrides,
  };
}

describe('a Work session as the notebook lists it (#577)', () => {
  it('stands open, abandoned, or as it ended once closed', () => {
    expect(sessionState(session({}))).toBe('open');
    expect(sessionState(session({ status: 'abandoned' }))).toBe('abandoned');
    expect(sessionState(session({ status: 'closed', result: 'partial' }))).toBe('partial');
    expect(sessionState(session({ status: 'closed', result: 'given-up' }))).toBe('given-up');
  });

  it('counts the steps done of every intent, and names the skill a kind reads', () => {
    expect(stepCount(session({}))).toEqual({ done: 2, of: 3 });
    expect(skillOfKind('keep-files')).toBe('keep-files');
    expect(skillOfKind('write-notes')).toBeNull();
  });
});
