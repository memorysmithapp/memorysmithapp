// @vitest-environment happy-dom
/**
 * The Audit page (#602): each line says when, what, where and who — the
 * connector, the profile and the session — and a filter applied is written in
 * the address and asked of the server.
 */

import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { MemoryRouter, Route, Routes, useLocation } from 'react-router-dom';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { TimelinePageDto } from '@memorysmithapp/contracts';

const NOTEBOOK = '01J8X2K9QZ3M4N5P6R7S8T9V0A';
const NOTE = '01J8X2K9QZ3M4N5P6R7S8T9V0B';

const PAGE: TimelinePageDto = {
  lines: [
    {
      id: 'e3',
      at: '2026-12-03T12:00:00.000Z',
      kind: 'NoteCreated',
      notebookId: NOTEBOOK,
      subject: 'NOTE',
      subjectId: NOTE,
      userId: 'user-a',
      you: true,
      agent: 'Claude',
      profile: 'Smith',
      session: '01J8X2K9QZ3M4N5P6R7S8T9V0S',
      detail: { name: 'Norma de férias' },
    },
    {
      id: 'r1',
      at: '2026-12-03T11:00:00.000Z',
      kind: 'AgentSearch',
      notebookId: NOTEBOOK,
      subject: null,
      subjectId: null,
      userId: 'user-a',
      you: true,
      agent: 'Claude',
      profile: null,
      session: null,
      detail: { tool: 'search_notes', query: 'férias' },
    },
    {
      id: 'e1',
      at: '2026-12-02T10:00:00.000Z',
      kind: 'NotebookRenamed',
      notebookId: NOTEBOOK,
      subject: 'NOTEBOOK',
      subjectId: NOTEBOOK,
      userId: 'user-b',
      you: false,
      agent: null,
      profile: null,
      session: null,
      detail: { name: 'Normas' },
    },
  ],
  next: null,
  notebooks: [{ notebookId: NOTEBOOK, name: 'Normas', deleted: false, shared: false }],
};

const api = vi.hoisted(() => ({ timeline: vi.fn() }));
vi.mock('../../shared/api/source', () => ({ getAuditTimeline: api.timeline }));

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let AuditPage: () => React.JSX.Element;
let host: HTMLDivElement;
let root: Root;
let where = '';

function Location() {
  where = useLocation().search;
  return null;
}

beforeAll(async () => {
  await (await import('../../i18n')).default.changeLanguage('en_US');
  ({ AuditPage } = await import('./AuditPage'));
}, 30_000);

beforeEach(() => {
  api.timeline.mockReset().mockResolvedValue(PAGE);
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
});

afterEach(() => {
  act(() => root.unmount());
  document.body.innerHTML = '';
});

async function mount(address: string): Promise<void> {
  await act(async () => {
    root.render(
      <QueryClientProvider
        client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}
      >
        <MemoryRouter initialEntries={[address]}>
          <Routes>
            <Route
              path="/audit"
              element={
                <>
                  <AuditPage />
                  <Location />
                </>
              }
            />
          </Routes>
        </MemoryRouter>
      </QueryClientProvider>,
    );
  });
  // Until the first page is drawn, or what the page says instead.
  for (let tries = 0; tries < 50 && !host.querySelector('.audit-line, .hint, .status'); tries++) {
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 10));
    });
  }
}

describe('the Audit page', () => {
  it('says of each line when, what, where and who, through what, as which profile, in which session', async () => {
    await mount('/audit');
    const lines = [...host.querySelectorAll('.audit-line')].map((each) => each.textContent ?? '');
    expect(lines).toHaveLength(3);
    expect(lines[0]).toContain('Note created');
    expect(lines[0]).toContain('Norma de férias');
    expect(lines[0]).toContain('by Claude as Smith for you');
    expect(lines[0]).toContain('session …8T9V0S');
    expect(lines[1]).toContain('Search by an agent');
    expect(lines[1]).toContain('férias');
    expect(lines[2]).toContain('by a person');
    expect(host.querySelector(`.audit-line a[href*="/notes/"]`)).not.toBeNull();
  });

  it('reads the filters from the address and asks the server for their kinds', async () => {
    await mount('/audit?kind=notes-created&who=agent:Claude');
    expect(api.timeline).toHaveBeenCalledWith('who=agent%3AClaude&kind=NoteCreated');
    const box = [...host.querySelectorAll<HTMLInputElement>('.audit-choice input')].find((input) =>
      input.parentElement?.textContent?.includes('Notes created'),
    );
    expect(box?.checked).toBe(true);
  });

  it('writes a filter in the address, and a session from its line', async () => {
    await mount('/audit');
    await act(async () => {
      host.querySelector<HTMLButtonElement>('.audit-line-session')?.click();
    });
    expect(new URLSearchParams(where).get('session')).toBe('01J8X2K9QZ3M4N5P6R7S8T9V0S');
    expect(api.timeline).toHaveBeenLastCalledWith('session=01J8X2K9QZ3M4N5P6R7S8T9V0S');
  });
});
