import { describe, expect, it } from 'vitest';
import type { WorkSessionDto } from '@memorysmithapp/contracts';
import type { WorkIntentDto } from '@memorysmithapp/contracts';
import { intentsOf, profileOf, sessionState, skillOfKind, stepCount } from './work-sessions';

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
    expect(stepCount(session({}).intents)).toEqual({ done: 2, of: 3 });
    expect(skillOfKind('keep-files')).toBe('keep-files');
    // Writing notes reads its skill as every other kind does (#659).
    expect(skillOfKind('write-notes')).toBe('write-notes');
  });
});

const V1 = '01JBQ2X00000000000000000V1';
const V2 = '01JBQ2X00000000000000000V2';

function intent(notebooks: string[], profile: string | null): WorkIntentDto {
  return {
    kind: 'write-notes',
    description: `In ${notebooks.join(', ') || 'no notebook'}`,
    profile,
    notebooks,
    releases: ['create_note'],
    steps: [{ id: 'write', does: 'Write the notes', done: true }],
    ran: ['create_note'],
    addedAt: '2026-12-03T10:00:00.000Z',
  };
}

describe('a Work session in the tab of one notebook (#588)', () => {
  const mixed = session({
    intents: [intent([V1], null), intent([V1], 'Smith'), intent([V2], null)],
  });

  it('keeps the intents that name the notebook, whatever the case of its identifier', () => {
    expect(intentsOf(mixed, V1.toLowerCase()).map((each) => each.description)).toEqual([
      `In ${V1}`,
      `In ${V1}`,
    ]);
    expect(intentsOf(mixed, V2).map((each) => each.description)).toEqual([`In ${V2}`]);
  });

  it('keeps an intent that names no notebook, which may have created this one', () => {
    const creating = session({ intents: [intent([], null), intent([V2], null)] });
    expect(intentsOf(creating, V1).map((each) => each.description)).toEqual(['In no notebook']);
  });

  it('keeps every intent when none of them names the notebook', () => {
    expect(intentsOf(mixed, '01JBQ2X00000000000000000V9')).toHaveLength(3);
  });

  it('names a profile only when every intent shown worked as it', () => {
    expect(profileOf([intent([V1], 'Smith')])).toBe('Smith');
    expect(profileOf([intent([V1], 'Smith'), intent([V1], 'Smith')])).toBe('Smith');
    expect(profileOf([intent([V1], null), intent([V1], 'Smith')])).toBeNull();
    expect(profileOf([intent([V1], 'Smith'), intent([V1], 'Alfred')])).toBeNull();
    expect(profileOf([])).toBeNull();
    expect(profileOf(intentsOf(mixed, V2))).toBeNull();
  });
});
