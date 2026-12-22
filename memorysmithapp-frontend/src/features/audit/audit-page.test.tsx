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

const api = vi.hoisted(() => ({
  timeline: vi.fn(),
  connections: vi.fn(),
  disconnect: vi.fn(),
}));
vi.mock('../../shared/api/source', () => ({
  getAuditTimeline: api.timeline,
  listConnections: api.connections,
  disconnectConnection: api.disconnect,
}));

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
    expect(api.timeline).toHaveBeenCalledWith('who=agent%3AClaude&kind=NoteCreated&limit=20');
    const chips = [...host.querySelectorAll('.chip-select-chip')].map((each) => each.textContent);
    expect(chips).toEqual(['Notes created']);
  });

  it('writes a filter in the address, and a session from its line', async () => {
    await mount('/audit');
    await act(async () => {
      host.querySelector<HTMLButtonElement>('.audit-line-session')?.click();
    });
    expect(new URLSearchParams(where).get('session')).toBe('01J8X2K9QZ3M4N5P6R7S8T9V0S');
    expect(api.timeline).toHaveBeenLastCalledWith('session=01J8X2K9QZ3M4N5P6R7S8T9V0S&limit=20');
  });

  it('narrows to a profile from its line, says so as a chip, and its × takes it out (#631)', async () => {
    await mount('/audit');
    expect(host.querySelector('.audit-filters input:not([type="date"], [role])')).toBeNull();
    await act(async () => {
      host.querySelector<HTMLButtonElement>('.audit-line-profile')?.click();
    });
    expect(new URLSearchParams(where).get('profile')).toBe('Smith');
    const chip = host.querySelector('.audit-narrowed .chip-select-chip');
    expect(chip?.textContent).toContain('Agent profile: Smith');
    await act(async () => {
      chip?.querySelector<HTMLButtonElement>('.chip-select-remove')?.click();
    });
    expect(new URLSearchParams(where).get('profile')).toBeNull();
    expect(host.querySelector('.audit-narrowed')).toBeNull();
  });

  const notebooksField = () =>
    host.querySelectorAll<HTMLElement>('.chip-select')[0] ?? document.createElement('div');

  it('chooses notebooks as chips from a list, and takes each out by its × (#629)', async () => {
    await mount('/audit');
    const field = notebooksField();
    expect(field.querySelector('[role="listbox"]')).toBeNull();
    await act(async () => {
      field.querySelector<HTMLButtonElement>('.chip-select-toggle')?.click();
    });
    const option = field.querySelector<HTMLElement>('[role="option"]');
    expect(option?.textContent).toBe('Normas');
    await act(async () => {
      option?.dispatchEvent(new MouseEvent('mousedown', { bubbles: true }));
    });
    expect(
      [...field.querySelectorAll('.chip-select-chip')].map((each) => each.textContent),
    ).toEqual(['Normas']);
    expect(field.querySelector('[role="option"]')?.getAttribute('aria-selected')).toBe('true');
    await act(async () => {
      field.querySelector<HTMLButtonElement>('.chip-select-remove')?.click();
    });
    expect(field.querySelectorAll('.chip-select-chip')).toHaveLength(0);
  });

  it('narrows the list by what is typed, ignoring case and accents, and Backspace takes the last chip out', async () => {
    await mount('/audit');
    const kinds = host.querySelectorAll<HTMLElement>('.chip-select')[1];
    const input = kinds?.querySelector<HTMLInputElement>('input') ?? null;
    const type = async (value: string) =>
      act(async () => {
        if (!input) return;
        const set = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set;
        set?.call(input, value);
        input.dispatchEvent(new Event('input', { bubbles: true }));
      });
    await act(async () => input?.focus());
    await type('SEARCH');
    const shown = [...(kinds?.querySelectorAll('[role="option"]') ?? [])].map(
      (each) => each.textContent,
    );
    expect(shown).toEqual(['Searches by agents']);
    await act(async () => {
      input?.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
    });
    expect(kinds?.querySelectorAll('.chip-select-chip')).toHaveLength(1);
    await act(async () => {
      input?.dispatchEvent(new KeyboardEvent('keydown', { key: 'Backspace', bubbles: true }));
    });
    expect(kinds?.querySelectorAll('.chip-select-chip')).toHaveLength(0);
  });

  it('offers Clear once anything is chosen, applied or not, and it empties both (#629)', async () => {
    await mount('/audit');
    const clear = () =>
      [...host.querySelectorAll<HTMLButtonElement>('.audit-filters-foot button')].find(
        (each) => each.textContent === 'Clear',
      );
    expect(clear()?.disabled).toBe(true);
    const field = notebooksField();
    await act(async () => {
      field.querySelector<HTMLButtonElement>('.chip-select-toggle')?.click();
    });
    await act(async () => {
      field
        .querySelector<HTMLElement>('[role="option"]')
        ?.dispatchEvent(new MouseEvent('mousedown', { bubbles: true }));
    });
    expect(clear()?.disabled).toBe(false);
    await act(async () => clear()?.click());
    expect(notebooksField().querySelectorAll('.chip-select-chip')).toHaveLength(0);
    expect(where).toBe('');
  });

  it('reads oldest first when asked, in the address, and pages forward (#629)', async () => {
    api.timeline.mockResolvedValueOnce({ ...PAGE, next: '2026-12-03T12:00:00.000Z|e3' });
    await mount('/audit');
    const order = host.querySelector<HTMLButtonElement>('.audit-order .select-menu-button');
    expect(order?.value).toBe('newest');
    api.timeline.mockResolvedValue({ ...PAGE, next: '2026-12-03T12:00:00.000Z|e3' });
    await act(async () => {
      order?.click();
    });
    await act(async () => {
      host
        .querySelector('.audit-order [data-value="oldest"]')
        ?.dispatchEvent(new MouseEvent('mousedown', { bubbles: true }));
    });
    expect(new URLSearchParams(where).get('order')).toBe('oldest');
    expect(api.timeline).toHaveBeenLastCalledWith('order=oldest&limit=20');
    // The pager of the product, its Next the second button (#647).
    const next = () =>
      host.querySelectorAll<HTMLButtonElement>('.tables-grid-pages button')[1] ?? null;
    for (let tries = 0; tries < 50 && !next(); tries++) {
      await act(async () => {
        await new Promise((resolve) => setTimeout(resolve, 10));
      });
    }
    await act(async () => next()?.click());
    expect(api.timeline).toHaveBeenLastCalledWith(
      `order=oldest&limit=20&after=${encodeURIComponent('2026-12-03T12:00:00.000Z|e3')}`,
    );
  });

  it('says what the account itself saw: an assistant disconnected and its attempts refused (#695)', async () => {
    api.timeline.mockResolvedValue({
      lines: [
        {
          id: 'C1#refused#2026-12-16T13:00:00.000Z',
          at: '2026-12-16T13:20:00.000Z',
          kind: 'ConnectorRefused',
          notebookId: '',
          subject: 'CONNECTION',
          subjectId: 'C1',
          userId: 'user-a',
          you: true,
          agent: 'Claude',
          profile: null,
          session: null,
          detail: { count: 3, path: '/knowledge/notebooks' },
        },
        {
          id: 'C1#disconnected',
          at: '2026-12-16T12:00:00.000Z',
          kind: 'ConnectorDisconnected',
          notebookId: '',
          subject: 'CONNECTION',
          subjectId: 'C1',
          userId: 'user-a',
          you: true,
          agent: 'Claude',
          profile: null,
          session: null,
          detail: {},
        },
      ],
      next: null,
      notebooks: [],
    });
    await mount('/audit');
    const lines = [...host.querySelectorAll('.audit-line')].map((each) => each.textContent ?? '');
    expect(lines[0]).toContain('Your account');
    expect(lines[0]).toContain('3 attempts refused');
    expect(lines[0]).toContain('Claude');
    expect(lines[1]).toContain('Assistant disconnected');
  });

  it('says the operator of the installation withdrew a model, and why (RN-PRT-100)', async () => {
    api.timeline.mockResolvedValue({
      lines: [
        {
          id: 'w1',
          at: '2026-12-20T10:00:00.000Z',
          kind: 'ModelWithdrawnByOperator',
          notebookId: NOTEBOOK,
          subject: 'NOTEBOOK',
          subjectId: NOTEBOOK,
          userId: 'platform-admin',
          you: false,
          agent: null,
          profile: null,
          session: null,
          detail: { reason: 'Exposes the personal data of a third party' },
        },
      ],
      next: null,
      notebooks: [{ notebookId: NOTEBOOK, name: 'Normas', deleted: false, shared: false }],
    });
    await mount('/audit');
    const line = host.querySelector('.audit-line')?.textContent ?? '';
    expect(line).toContain(
      'Model withdrawn from the community by the operator of this installation',
    );
    expect(line).toContain('Reason: Exposes the personal data of a third party');
    expect(line).toContain('by the operator of this installation');
    expect(line).not.toContain('by a person');
  });

  it('lists the connected assistants, says which was allowed at unexpected addresses, and disconnects one after asking (#695, #708)', async () => {
    api.connections.mockReset().mockResolvedValue([
      {
        connectionId: 'C1',
        clientName: 'Claude',
        clientId: 'https://claude.ai/oauth/mcp-oauth-client-metadata',
        connectedAt: '2026-12-01T10:00:00.000Z',
        lastUsedAt: '2026-12-16T09:00:00.000Z',
        unexpectedAddresses: null,
      },
      {
        connectionId: 'C2',
        clientName: 'Helper',
        clientId: 'https://agent.example/client.json',
        connectedAt: '2026-12-02T10:00:00.000Z',
        lastUsedAt: '2026-12-16T08:00:00.000Z',
        unexpectedAddresses: { publishedAt: 'agent.example', sentTo: 'http://127.0.0.1:8787' },
      },
    ]);
    api.disconnect.mockReset().mockResolvedValue(undefined);
    await mount('/audit');
    const open = [...host.querySelectorAll('button')].find(
      (button) => button.textContent === 'Connected assistants',
    );
    await act(async () => open?.click());
    for (let tries = 0; tries < 50 && !document.querySelector('.connections-item'); tries++) {
      await act(async () => {
        await new Promise((resolve) => setTimeout(resolve, 10));
      });
    }
    const item = document.querySelector('.connections-item');
    expect(item?.textContent).toContain('Claude');
    // The one allowed at addresses no known assistant has says so, and which (#708).
    expect(item?.querySelector('.connections-unexpected')).toBeNull();
    const unexpected = document.querySelectorAll('.connections-item')[1];
    expect(unexpected?.querySelector('.connections-unexpected')?.textContent).toBe(
      'Allowed at addresses that match no assistant MemorySmith knows: published at agent.example, access sent to http://127.0.0.1:8787.',
    );
    const ask = [...(item?.querySelectorAll('button') ?? [])].find(
      (button) => button.textContent === 'Disconnect',
    );
    await act(async () => ask?.click());
    expect(document.body.textContent).toContain('Disconnect Claude?');
    expect(api.disconnect).not.toHaveBeenCalled();
    const confirm = [...document.querySelectorAll<HTMLButtonElement>('dialog button')].find(
      (button) => button.textContent === 'Disconnect',
    );
    await act(async () => confirm?.click());
    expect(api.disconnect).toHaveBeenCalledWith('C1');
  });
});
