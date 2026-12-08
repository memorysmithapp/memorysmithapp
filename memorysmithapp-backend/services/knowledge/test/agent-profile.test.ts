/**
 * An agent profile of a notebook (#586, RN-KNW-105): a Content Slot with a
 * name and a description, written and deleted like the Guidance, and the read
 * an intent that works as it waits on (RN-KNW-106).
 */

import { describe, expect, it } from 'vitest';
import {
  WORK_KIND_SPECS,
  WORK_NOTEBOOKLESS,
  WORK_NOTE_WRITES,
  WORK_PROFILE_STEP,
  WORK_SESSION_IDLE_MS,
  WORK_SESSION_INTENT_LIMIT,
} from '@memorysmithapp/contracts';
import { AgentIdentity, Authorship, Instant, UserId } from '@memorysmithapp/kernel';
import { AgentProfile } from '../src/domain/content-slot/AgentProfile.js';
import { composeNotebookContext } from '../src/domain/services/NotebookContextComposer.js';
import { usageChangeOf } from '../src/domain/services/StorageUsage.js';
import {
  contextRead,
  profileRead,
  skillRead,
  WorkSession,
  type WorkRules,
} from '../src/domain/work/WorkSession.js';
import { authorship, contentRef, expectErr, newNotebook, unwrap, user } from './fixtures.js';

const RULES: WorkRules = {
  kinds: WORK_KIND_SPECS,
  noteWrites: WORK_NOTE_WRITES,
  notebookless: WORK_NOTEBOOKLESS,
  idleMs: WORK_SESSION_IDLE_MS,
  intentLimit: WORK_SESSION_INTENT_LIMIT,
  profileStep: WORK_PROFILE_STEP,
};

function smith(description = 'A financial auditor') {
  const notebook = newNotebook();
  const profile = unwrap(
    AgentProfile.create({
      subscriptionId: notebook.subscriptionId,
      notebookId: notebook.id,
      name: 'Smith',
      description,
      ref: contentRef('a'.repeat(64), 100),
      by: authorship(),
    }),
  );
  return { notebook, profile };
}

describe('an agent profile (RN-KNW-105)', () => {
  it('is named by one word, keyed by it whatever its case, and declares all its bytes', () => {
    const { profile } = smith();
    expect(profile.name).toBe('Smith');
    expect(profile.key).toBe('smith');
    expect(profile.role).toBe('PROFILE');
    const [event] = profile.pullEvents();
    expect(event?.type).toBe('AgentProfileUpdated');
    expect(event?.subject).toBe('NOTEBOOK');
    expect(event?.payload).toMatchObject({ profile: 'Smith', created: true });
    expect(event?.storageDelta).toBe(100);
  });

  it('refuses a name of two words, and a description that is empty or too long', () => {
    const notebook = newNotebook();
    const base = {
      subscriptionId: notebook.subscriptionId,
      notebookId: notebook.id,
      ref: contentRef(),
      by: authorship(),
    };
    expect(
      expectErr(AgentProfile.create({ ...base, name: 'Agent Smith', description: 'x' })).code,
    ).toBe('VALIDATION');
    expect(expectErr(AgentProfile.create({ ...base, name: 'Smith', description: ' ' })).code).toBe(
      'VALIDATION',
    );
    expect(
      expectErr(AgentProfile.create({ ...base, name: 'Smith', description: 'x'.repeat(301) })).code,
    ).toBe('VALIDATION');
  });

  it('takes a new description alone as a write that is no new revision of its body', () => {
    const { profile } = smith();
    profile.pullEvents();
    expect(unwrap(profile.rewrite(profile.ref, 'A financial auditor', authorship()))).toBe(false);
    expect(profile.hasChanges).toBe(false);
    expect(unwrap(profile.rewrite(profile.ref, 'An auditor of the entries', authorship()))).toBe(
      true,
    );
    const [event] = profile.pullEvents();
    expect(event?.payload).toMatchObject({ profile: 'Smith', revised: false });
    expect(event?.storageDelta).toBe(0);
    expect(
      usageChangeOf({
        type: event?.type ?? '',
        payload: event?.payload ?? {},
        storageDelta: event?.storageDelta ?? 0,
        contentRef: null,
      } as Parameters<typeof usageChangeOf>[0]).subscription.revisions,
    ).toBe(0);
  });

  it('is deleted once, freeing its bytes, and a second deletion finds nothing', () => {
    const { profile } = smith();
    profile.pullEvents();
    unwrap(profile.delete(authorship()));
    const [event] = profile.pullEvents();
    expect(event?.type).toBe('AgentProfileDeleted');
    expect(event?.storageDelta).toBe(-100);
    expect(expectErr(profile.delete(authorship())).code).toBe('NOT_FOUND');
  });

  it('is served in the notebook context after the Guidance, and nothing is when none is declared', () => {
    const { notebook } = smith();
    const composed = composeNotebookContext({
      notebook,
      guidance: '# Rules\n\nWrite in English.',
      profiles: [{ name: 'Smith', description: 'A financial auditor' }],
      reservedVocabulary: [],
    });
    expect(composed.indexOf('## Agent profiles')).toBeGreaterThan(composed.indexOf('# Rules'));
    expect(composed.indexOf('## Agent profiles')).toBeLessThan(composed.indexOf('## Structure'));
    expect(composed).toContain('- **Smith**: A financial auditor');
    expect(composed).toContain('takes the only one');
    expect(
      composeNotebookContext({ notebook, guidance: null, reservedVocabulary: [] }),
    ).not.toContain('Agent profiles');
  });
});

describe('an intent that works as an agent profile (RN-KNW-106)', () => {
  const agent = unwrap(AgentIdentity.create('https://claude.ai/connector', 'Claude'));
  const owner = unwrap(UserId.create(user.value));

  function begun(notebook: string, profile: { notebook: string; name: string } | null) {
    return unwrap(
      WorkSession.begin({
        rules: RULES,
        userId: owner,
        agent,
        intent: {
          kind: 'write-notes',
          description: 'Audit the entries',
          notebooks: [notebook],
          profile,
        },
      }),
    );
  }

  it('reads the profile first, and no write runs before it is read', () => {
    const notebook = newNotebook().id.value;
    const session = begun(notebook, { notebook, name: 'Smith' });
    expect(session.intents[0]?.profile).toEqual({ notebook, name: 'Smith' });
    const steps = session.stepsOf(RULES, 0);
    expect(steps[0]).toMatchObject({ id: 'read-profile', done: false });

    unwrap(session.read(RULES, skillRead('write-notes')));
    unwrap(session.read(RULES, contextRead(notebook)));
    const refused = expectErr(session.check(RULES, { tool: 'create_note', notebook }));
    expect(refused.details).toMatchObject({
      reason: 'reads-missing',
      missing: [profileRead(notebook, 'Smith')],
    });

    unwrap(session.read(RULES, profileRead(notebook, 'smith')));
    expect(unwrap(session.check(RULES, { tool: 'create_note', notebook }))).toBe(0);
    expect(session.stepsOf(RULES, 0)[0]).toMatchObject({ id: 'read-profile', done: true });
  });

  it('works as no profile when it names none, and takes no profile step', () => {
    const notebook = newNotebook().id.value;
    const session = begun(notebook, null);
    expect(session.intents[0]?.profile).toBeNull();
    expect(session.stepsOf(RULES, 0).some((step) => step.id === 'read-profile')).toBe(false);
  });

  it('refuses a profile of a notebook the intent does not name', () => {
    const notebook = newNotebook().id.value;
    const other = newNotebook().id.value;
    const refused = WorkSession.begin({
      rules: RULES,
      userId: owner,
      agent,
      intent: {
        kind: 'write-notes',
        description: 'Audit',
        notebooks: [notebook],
        profile: { notebook: other, name: 'Smith' },
      },
    });
    expect(expectErr(refused).code).toBe('VALIDATION');
  });
});

describe('the authorship of a write made as a profile', () => {
  it('keeps the person and the client, and adds the profile only inside a session', () => {
    const agent = unwrap(AgentIdentity.create('https://claude.ai/connector', 'Claude'));
    const by = Authorship.byAgent(user, agent, Instant.now());
    expect(by.inWorkSession('S1', 'Smith').toJSON()).toMatchObject({
      userId: user.value,
      agent: { clientName: 'Claude' },
      workSession: 'S1',
      agentProfile: 'Smith',
    });
    expect(by.inWorkSession(null, 'Smith').agentProfile).toBeNull();
    expect(by.inWorkSession('S1').toJSON()).not.toHaveProperty('agentProfile');
    expect(Authorship.byHuman(user).inWorkSession('S1', 'Smith').agentProfile).toBeNull();
  });
});
