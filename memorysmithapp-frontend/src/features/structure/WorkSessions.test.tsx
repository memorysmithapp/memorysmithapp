// @vitest-environment happy-dom
/**
 * The Work sessions of a notebook, a tab of its overview (#577, RN-KNW-103):
 * each session with how it stands, the agent and the person, every intent with
 * its steps done and pending, and what it ran, in both languages.
 */

import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { WorkSessionDto } from '@memorysmithapp/contracts';
import i18n from '../../i18n';
import { NotebookWorkSessions } from './WorkSessions';

const PARTIAL: WorkSessionDto = {
  sessionId: '01JBQ2X0000000000000000WS1',
  status: 'closed',
  userId: 'u-ana',
  agent: { clientId: 'https://claude.ai/mcp', clientName: 'Claude' },
  intents: [
    {
      kind: 'keep-files',
      description: 'Keep the photo of the whiteboard',
      profile: null,
      notebooks: ['01JBQ2X00000000000000000V1'],
      releases: ['keep_file'],
      steps: [
        { id: 'read-skill', does: 'Read the skill keep-files', done: true },
        { id: 'upload', does: 'Upload the file', done: true },
        { id: 'reference', does: 'Write the note that references the file', done: false },
      ],
      ran: ['keep_file'],
      addedAt: '2026-12-03T10:00:00.000Z',
    },
  ],
  reads: [],
  startedAt: '2026-12-03T10:00:00.000Z',
  lastCallAt: '2026-12-03T10:05:00.000Z',
  expiresAt: '2026-12-03T12:05:00.000Z',
  finishedAt: '2026-12-03T10:06:00.000Z',
  result: 'partial',
  summary: 'Kept the photo; the note is still to write.',
  pending: [],
};

/** A session whose one intent worked as an agent profile (#586). */
const AS_SMITH: WorkSessionDto = {
  ...PARTIAL,
  sessionId: '01JBQ2X0000000000000000WS2',
  intents: [
    {
      kind: 'write-notes',
      description: 'Audit the entries of March',
      profile: 'Smith',
      notebooks: ['01JBQ2X00000000000000000V1'],
      releases: ['create_note'],
      steps: [
        { id: 'read-profile', does: 'Read the agent profile Smith', done: true },
        { id: 'read-skill', does: 'Read the skill write-notes', done: true },
      ],
      ran: ['create_note'],
      addedAt: '2026-12-03T11:00:00.000Z',
    },
  ],
};

/**
 * A session over two notebooks (#588): it declared Smith and wrote as Smith in
 * V1, and renamed V2 as no profile.
 */
const ACROSS: WorkSessionDto = {
  ...PARTIAL,
  sessionId: '01JBQ2X0000000000000000WS3',
  summary: 'Declared Smith, wrote as Smith, renamed the other notebook.',
  intents: [
    {
      ...AS_SMITH.intents[0]!,
      kind: 'design-notebook',
      description: 'Declare the profile Smith',
      profile: null,
      steps: [{ id: 'read-skill', does: 'Read the skill design-notebook', done: true }],
      ran: ['set_agent_profile'],
    },
    { ...AS_SMITH.intents[0]!, description: 'Write an opinion as Smith' },
    {
      ...AS_SMITH.intents[0]!,
      kind: 'design-notebook',
      description: 'Rename the other notebook',
      profile: null,
      notebooks: ['01JBQ2X00000000000000000V2'],
      steps: [{ id: 'read-context', does: 'Read the context of each notebook', done: true }],
      ran: ['update_notebook'],
    },
  ],
};

const listed = vi.hoisted(() => ({ sessions: [] as WorkSessionDto[] }));

vi.mock('../../shared/api/source', () => ({
  getNotebookWorkSessions: vi.fn(async () => ({ sessions: listed.sessions })),
}));

beforeEach(() => {
  listed.sessions = [PARTIAL, AS_SMITH];
});

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

afterEach(async () => {
  document.body.innerHTML = '';
  await i18n.changeLanguage('en_US');
});

async function rendered(
  language: string,
  notebookId = '01JBQ2X00000000000000000V1',
): Promise<string> {
  await i18n.changeLanguage(language);
  const host = document.createElement('div');
  document.body.append(host);
  const root = createRoot(host);
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  await act(async () => {
    root.render(
      <QueryClientProvider client={client}>
        <NotebookWorkSessions notebookId={notebookId} pageSize={10} />
      </QueryClientProvider>,
    );
  });
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
  const text = host.textContent ?? '';
  act(() => root.unmount());
  return text;
}

describe('the Work sessions of a notebook', () => {
  it('shows how a session ended, who worked, its steps and what it ran', async () => {
    const text = await rendered('en_US');
    expect(text).toContain('Partial');
    expect(text).toContain('Claude for a person');
    expect(text).toContain('2 of 3 steps done');
    expect(text).toContain('Keep files');
    expect(text).toContain('Keep the photo of the whiteboard');
    expect(text).toContain('Read the skill keep-files');
    expect(text).toContain('Pending: Write the note that shows the file');
    expect(text).toContain('Ran: keep_file');
  });

  it('says the agent profile an intent worked as, and its read (#586)', async () => {
    const text = await rendered('en_US');
    expect(text).toContain('Claude as Smith for a person');
    expect(text).toContain('as Smith');
    expect(text).toContain('Read the agent profile Smith');
    const portuguese = await rendered('pt_BR');
    expect(portuguese).toContain('Claude como Smith por');
    expect(portuguese).toContain('Ler o perfil de agente Smith');
  });

  it('shows in each notebook only its own intents, and a profile only when all of them worked as it (#588)', async () => {
    listed.sessions = [ACROSS];
    const first = await rendered('en_US');
    expect(first).toContain('Claude for a person');
    expect(first).not.toContain('Claude as Smith for');
    expect(first).toContain('as Smith');
    expect(first).toContain('Declare the profile Smith');
    expect(first).toContain('Write an opinion as Smith');
    expect(first).not.toContain('Rename the other notebook');

    const second = await rendered('en_US', '01jbq2x00000000000000000v2');
    expect(second).toContain('Claude for a person');
    expect(second).not.toContain('Claude as Smith');
    expect(second).not.toContain('Write an opinion as Smith');
    expect(second).toContain('Rename the other notebook');
    expect(second).toContain('1 of 1 step done');
    expect(second).not.toContain('Declare the profile Smith');
  });

  it('in Portuguese, with no key left unsaid', async () => {
    const text = await rendered('pt_BR');
    expect(text).toContain('Parcial');
    expect(text).toContain('Guardar arquivos');
    expect(text).toContain('Pendente: Escrever a nota que mostra o arquivo');
    expect(text).not.toMatch(/workSessions\./);
  });
});
