/**
 * A Work session (#577): the plan an agent declares, the gate every write
 * passes, and the account it closes with (RN-KNW-100 to RN-KNW-102).
 */

import { describe, expect, it } from 'vitest';
import {
  WORK_KIND_SPECS,
  WORK_NOTEBOOKLESS,
  WORK_NOTE_WRITES,
  WORK_SESSION_IDLE_MS,
  WORK_SESSION_INTENT_LIMIT,
} from '@memorysmithapp/contracts';
import { AgentIdentity, Instant, UserId, ulid } from '@memorysmithapp/kernel';
import {
  contextRead,
  profileRead,
  skillRead,
  templateRead,
  WorkSession,
  type WorkRules,
} from '../src/domain/work/WorkSession.js';

const RULES: WorkRules = {
  kinds: WORK_KIND_SPECS,
  noteWrites: WORK_NOTE_WRITES,
  notebookless: WORK_NOTEBOOKLESS,
  idleMs: WORK_SESSION_IDLE_MS,
  intentLimit: WORK_SESSION_INTENT_LIMIT,
};

function need<T>(result: { ok: true; value: T } | { ok: false; error: { message: string } }): T {
  if (!result.ok) throw new Error(result.error.message);
  return result.value;
}

const USER = need(UserId.create('user-ana'));
const AGENT = need(AgentIdentity.create('https://claude.ai/connector', 'Claude'));
const NOTEBOOK = ulid();
const FOLDER = ulid();
// Now: a call that names no instant is made at the clock's.
const T0 = Instant.now();
const at = (minutes: number) => need(Instant.fromEpochMillis(T0.epochMillis + minutes * 60_000));

function begun(kind: string, notebooks: string[] = [NOTEBOOK]): WorkSession {
  return need(
    WorkSession.begin({
      rules: RULES,
      userId: USER,
      agent: AGENT,
      intent: { kind, description: 'What the person asked', notebooks },
      now: T0,
    }),
  );
}

function refusal(result: { ok: boolean; error?: { code: string; details?: unknown } }) {
  expect(result.ok).toBe(false);
  return { code: result.error?.code, details: result.error?.details as Record<string, unknown> };
}

describe('the plan of a Work session (RN-KNW-100)', () => {
  it('opens with its first intent, and names the notebooks each intent touches', () => {
    const session = begun('write-notes');
    expect(session.intents).toHaveLength(1);
    expect(session.notebooks).toEqual([NOTEBOOK]);
    expect(session.statusAt(RULES, T0)).toBe('open');
  });

  it('refuses a kind that is not in the table, and an intent with no notebook that needs one', () => {
    const unknown = WorkSession.begin({
      rules: RULES,
      userId: USER,
      agent: AGENT,
      intent: { kind: 'consult', description: 'Read', notebooks: [NOTEBOOK] },
    });
    expect(refusal(unknown).code).toBe('VALIDATION');
    const bare = WorkSession.begin({
      rules: RULES,
      userId: USER,
      agent: AGENT,
      intent: { kind: 'keep-files', description: 'A photo', notebooks: [] },
    });
    expect(refusal(bare).code).toBe('VALIDATION');
    // Designing a notebook may name none: it creates one.
    expect(begun('design-notebook', []).intents[0]?.notebooks).toEqual([]);
  });

  it('takes another intent, up to its limit', () => {
    const session = begun('design-notebook', []);
    expect(
      session.addIntent(
        RULES,
        { kind: 'keep-files', description: 'Then the photo', notebooks: [NOTEBOOK] },
        at(1),
      ).ok,
    ).toBe(true);
    expect(session.intents.map((each) => each.kind)).toEqual(['design-notebook', 'keep-files']);
    for (let index = session.intents.length; index < RULES.intentLimit; index++) {
      need(
        session.addIntent(RULES, {
          kind: 'write-notes',
          description: 'More',
          notebooks: [NOTEBOOK],
        }),
      );
    }
    const over = session.addIntent(RULES, {
      kind: 'write-notes',
      description: 'One too many',
      notebooks: [NOTEBOOK],
    });
    expect(refusal(over).code).toBe('LIMIT_EXCEEDED');
  });
});

describe('the gate of a Work session (RN-KNW-101)', () => {
  it('refuses an operation no intent releases, asking for the intent to be revised', () => {
    const session = begun('write-notes');
    const outside = session.check(RULES, { tool: 'create_table', notebook: NOTEBOOK }, at(1));
    const { code, details } = refusal(outside);
    expect(code).toBe('PRECONDITION_FAILED');
    expect(details).toMatchObject({ reason: 'outside-plan', tool: 'create_table' });
    expect(outside.ok ? '' : outside.error.message).toContain('add_intent');
  });

  it('refuses a write in a notebook the plan does not name', () => {
    const session = begun('write-notes');
    need(session.read(RULES, contextRead(NOTEBOOK)));
    const elsewhere = session.check(RULES, { tool: 'create_note', notebook: ulid() }, at(1));
    expect(refusal(elsewhere).details).toMatchObject({ reason: 'outside-plan' });
  });

  it('refuses a write whose reads are not done, naming them, and lets it through once they are', () => {
    const session = begun('keep-files');
    const before = session.check(RULES, { tool: 'begin_file_upload', notebook: NOTEBOOK }, at(1));
    expect(refusal(before).details).toMatchObject({
      reason: 'reads-missing',
      missing: [skillRead('keep-files'), contextRead(NOTEBOOK)],
    });
    need(session.read(RULES, skillRead('keep-files'), at(2)));
    need(session.read(RULES, contextRead(NOTEBOOK), at(3)));
    expect(
      need(session.check(RULES, { tool: 'begin_file_upload', notebook: NOTEBOOK }, at(4))),
    ).toBe(0);
  });

  it('refuses a note write before the skill write-notes is read, naming it (#659)', () => {
    const session = begun('write-notes');
    need(session.read(RULES, contextRead(NOTEBOOK)));
    const before = session.check(RULES, { tool: 'create_note', notebook: NOTEBOOK }, at(1));
    expect(refusal(before).details).toMatchObject({
      reason: 'reads-missing',
      missing: [skillRead('write-notes')],
    });
    need(session.read(RULES, skillRead('write-notes'), at(2)));
    expect(session.check(RULES, { tool: 'create_note', notebook: NOTEBOOK }, at(3)).ok).toBe(true);
  });

  it('asks a note write for the Template of the folder it lands in, when the folder has one', () => {
    const session = begun('write-notes');
    need(session.read(RULES, skillRead('write-notes')));
    need(session.read(RULES, contextRead(NOTEBOOK)));
    const templated = { folderId: FOLDER, hasTemplate: true };
    const waiting = session.check(RULES, {
      tool: 'create_note',
      notebook: NOTEBOOK,
      folder: templated,
    });
    expect(refusal(waiting).details).toMatchObject({
      missing: [templateRead(NOTEBOOK, FOLDER)],
    });
    // A folder with no Template asks for nothing more.
    expect(
      session.check(RULES, {
        tool: 'create_note',
        notebook: NOTEBOOK,
        folder: { folderId: FOLDER, hasTemplate: false },
      }).ok,
    ).toBe(true);
    need(session.read(RULES, templateRead(NOTEBOOK, FOLDER)));
    expect(
      session.check(RULES, { tool: 'create_note', notebook: NOTEBOOK, folder: templated }).ok,
    ).toBe(true);
  });

  it('lets a notebook it created be worked in without reading its context', () => {
    const session = begun('design-notebook', []);
    need(session.read(RULES, skillRead('design-notebook')));
    expect(session.check(RULES, { tool: 'create_notebook', notebook: null }).ok).toBe(true);
    const created = ulid();
    session.done(RULES, { tool: 'create_notebook', notebook: null, createdNotebook: created });
    expect(session.notebooks).toEqual([created]);
    expect(session.check(RULES, { tool: 'create_folder', notebook: created }).ok).toBe(true);
    // Keeping a file in it is another kind: it waits on its own reads.
    need(
      session.addIntent(RULES, { kind: 'keep-files', description: 'A file', notebooks: [created] }),
    );
    const upload = session.check(RULES, { tool: 'begin_file_upload', notebook: created });
    expect(refusal(upload).details).toMatchObject({
      missing: [skillRead('keep-files'), contextRead(created)],
    });
  });

  it('refuses every call of a session gone quiet past its idle time, as abandoned', () => {
    const session = begun('write-notes');
    const quiet = at(121);
    expect(session.statusAt(RULES, quiet)).toBe('abandoned');
    expect(
      refusal(session.check(RULES, { tool: 'create_note', notebook: NOTEBOOK }, quiet)).details,
    ).toMatchObject({
      reason: 'abandoned',
    });
    // A call keeps it open.
    const kept = begun('write-notes');
    need(kept.read(RULES, contextRead(NOTEBOOK), at(100)));
    expect(kept.statusAt(RULES, at(150))).toBe('open');
  });
});

describe('closing a Work session (RN-KNW-102)', () => {
  it('records partial, with the steps still pending, when a step is open', () => {
    const session = begun('keep-files');
    need(session.read(RULES, skillRead('keep-files')));
    need(session.read(RULES, contextRead(NOTEBOOK)));
    session.done(RULES, { tool: 'begin_file_upload', notebook: NOTEBOOK });
    session.done(RULES, { tool: 'finish_file_upload', notebook: null });
    session.finish(RULES, { result: 'done', summary: 'Kept the photo' }, at(5));
    expect(session.result).toBe('partial');
    expect(session.statusAt(RULES, at(6))).toBe('closed');
    expect(session.pending(RULES)).toEqual([
      {
        intent: 0,
        kind: 'keep-files',
        steps: [
          expect.objectContaining({
            id: 'reference',
            done: false,
            tools: ['create_note', 'update_note'],
          }),
        ],
      },
    ]);
  });

  it('records done when every step is, and given up as given up', () => {
    const session = begun('write-notes');
    need(session.read(RULES, skillRead('write-notes')));
    need(session.read(RULES, contextRead(NOTEBOOK)));
    session.done(RULES, { tool: 'create_note', notebook: NOTEBOOK });
    session.finish(RULES, { result: 'done', summary: 'Wrote it' });
    expect(session.result).toBe('done');

    const left = begun('write-notes');
    left.finish(RULES, { result: 'given-up', summary: 'The person changed their mind' });
    expect(left.result).toBe('given-up');
  });

  it('is never refused, an abandoned session included, and refuses calls after it', () => {
    const session = begun('write-notes');
    session.finish(RULES, { result: 'done', summary: 'Late' }, at(500));
    expect(session.result).toBe('partial');
    expect(refusal(session.read(RULES, contextRead(NOTEBOOK), at(501))).details).toMatchObject({
      reason: 'closed',
    });
  });
});

describe('a session as one notebook shows it (RN-KNW-103)', () => {
  const OTHER = ulid();

  function across(): WorkSession {
    const session = begun('write-notes', [NOTEBOOK, OTHER]);
    need(
      session.addIntent(RULES, {
        kind: 'write-notes',
        description: 'Elsewhere',
        notebooks: [OTHER],
        profile: { notebook: OTHER, name: 'Sommelier' },
      }),
    );
    for (const read of [
      skillRead('write-notes'),
      contextRead(NOTEBOOK),
      contextRead(OTHER),
      templateRead(OTHER, FOLDER),
      profileRead(OTHER, 'Sommelier'),
    ]) {
      need(session.read(RULES, read));
    }
    session.finish(RULES, { result: 'done', summary: 'Wrote in both' });
    return session;
  }

  it('keeps the intents, reads and profile of that notebook alone, and no summary of a wider session', () => {
    const shown = across().narrowedTo(NOTEBOOK);
    expect(shown.intents.map((intent) => [intent.description, intent.notebooks])).toEqual([
      ['What the person asked', [NOTEBOOK]],
    ]);
    expect(shown.reads).toEqual([skillRead('write-notes'), contextRead(NOTEBOOK)]);
    expect(shown.summary).toBeNull();
    expect(shown.result).toBe('partial');

    const there = across().narrowedTo(OTHER);
    expect(there.intents.map((intent) => intent.profile)).toEqual([
      null,
      { notebook: OTHER, name: 'Sommelier' },
    ]);
    expect(there.summary).toBeNull();
  });

  it('keeps the summary when every intent worked in that notebook alone', () => {
    const session = begun('write-notes');
    session.finish(RULES, { result: 'given-up', summary: 'Nothing to write' });
    expect(session.narrowedTo(NOTEBOOK).summary).toBe('Nothing to write');
  });
});

describe('intents that work as different agent profiles (#710, RN-KNW-107)', () => {
  /** A session of two intents writing notes in one notebook, as Enologo and as Sommelier, every read made. */
  function cellar(): WorkSession {
    const session = need(
      WorkSession.begin({
        rules: RULES,
        userId: USER,
        agent: AGENT,
        intent: {
          kind: 'write-notes',
          description: 'The tasting notes',
          notebooks: [NOTEBOOK],
          profile: { notebook: NOTEBOOK, name: 'Enologo' },
        },
        now: T0,
      }),
    );
    need(
      session.addIntent(RULES, {
        kind: 'write-notes',
        description: 'The pairings',
        notebooks: [NOTEBOOK],
        profile: { notebook: NOTEBOOK, name: 'Sommelier' },
      }),
    );
    for (const read of [
      skillRead('write-notes'),
      contextRead(NOTEBOOK),
      profileRead(NOTEBOOK, 'Enologo'),
      profileRead(NOTEBOOK, 'Sommelier'),
    ]) {
      need(session.read(RULES, read));
    }
    return session;
  }
  const write = { tool: 'create_note', notebook: NOTEBOOK };

  it('lets a write through by the intent of the profile it names, whatever its case', () => {
    const session = cellar();
    expect(need(session.check(RULES, { ...write, profile: 'SOMMELIER' }))).toBe(1);
    expect(need(session.check(RULES, { ...write, profile: 'Enologo' }))).toBe(0);
  });

  it('refuses a write that names no profile, listing those its intents work as', () => {
    const unnamed = cellar().check(RULES, write);
    expect(refusal(unnamed)).toMatchObject({
      code: 'PRECONDITION_FAILED',
      details: {
        reason: 'profile-required',
        tool: 'create_note',
        profiles: ['Enologo', 'Sommelier'],
      },
    });
    expect(unnamed.ok ? '' : unnamed.error.message).toContain('intent 2 as Sommelier');
  });

  it('refuses a write made as a profile no intent that releases it works as', () => {
    const stranger = cellar().check(RULES, { ...write, profile: 'Blue' });
    expect(refusal(stranger).details).toMatchObject({ reason: 'outside-plan', profile: 'Blue' });
  });

  it('credits the step to the intent the write was let through by, and closes done once each ran', () => {
    const session = cellar();
    session.done(RULES, { ...write, intent: 1 });
    expect(session.intents.map((intent) => intent.ran)).toEqual([[], ['create_note']]);
    expect(session.pending(RULES).map((each) => each.intent)).toEqual([0]);
    session.done(RULES, { ...write, profile: 'Enologo' });
    expect(session.intents.map((intent) => intent.ran)).toEqual([['create_note'], ['create_note']]);
    session.finish(RULES, { result: 'done', summary: 'Both wrote' });
    expect(session.result).toBe('done');
  });

  it('credits a note to every intent that releases it as the same profile, as keeping a file and writing notes', () => {
    const session = begun('keep-files');
    need(
      session.addIntent(RULES, {
        kind: 'write-notes',
        description: 'The notes',
        notebooks: [NOTEBOOK],
      }),
    );
    for (const read of [skillRead('keep-files'), skillRead('write-notes'), contextRead(NOTEBOOK)]) {
      need(session.read(RULES, read));
    }
    expect(session.credited(RULES, { ...write, intent: 0 })).toEqual({ by: 0, intents: [0, 1] });
  });
});
