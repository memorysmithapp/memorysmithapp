// @vitest-environment happy-dom
/**
 * The tab that becomes a PDF (#746): it asks the server for the note, the folder
 * or the whole notebook, whichever its address names.
 */

import { act, type ReactNode } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type * as Http from '../../shared/api/http';
import { ApiError } from '../../shared/api/error-mapper';

const NOTEBOOK = '01J8X2K9QZ3M4N5P6R7S8T9V0A';
const FOLDER = '01J8X2K9QZ3M4N5P6R7S8T9VF1';
const NOTE = '01J8X2K9QZ3M4N5P6R7S8T9VN1';
const at = `/notebooks/${NOTEBOOK.toLowerCase()}`;

const api = vi.hoisted(() => ({ request: vi.fn() }));

vi.mock('../../shared/api/http', async (original) => ({
  ...(await original<typeof Http>()),
  request: api.request,
}));

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

/** The words of the locale in force, for a key. */
let said: (key: string) => string;
let host: HTMLDivElement;
let root: Root;

beforeAll(async () => {
  const { default: i18n } = await import('../../i18n');
  await i18n.changeLanguage('en_US');
  said = (key) => i18n.t(key);
  await import('./GeneratePdfPage');
}, 30_000);

beforeEach(() => {
  api.request.mockReset();
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
});

afterEach(() => {
  act(() => root.unmount());
  document.body.innerHTML = '';
  vi.useRealTimers();
});

async function render(path: string, route: string, element: ReactNode) {
  await act(async () => {
    root.render(
      <MemoryRouter initialEntries={[path]}>
        <Routes>
          <Route path={route} element={element} />
        </Routes>
      </MemoryRouter>,
    );
  });
}

async function tab(path: string, route: string) {
  const { GeneratePdfPage } = await import('./GeneratePdfPage');
  await render(path, route, <GeneratePdfPage />);
}

const TARGETS = [
  {
    what: 'note',
    path: `${at}/notes/${NOTE.toLowerCase()}/pdf`,
    route: '/notebooks/:notebookId/notes/:noteId/pdf',
    asked: `/portability/notebooks/${NOTEBOOK}/notes/${NOTE}/pdf`,
    words: 'pdf',
  },
  {
    what: 'folder',
    path: `${at}/folders/${FOLDER.toLowerCase()}/pdf`,
    route: '/notebooks/:notebookId/folders/:folderId/pdf',
    asked: `/portability/notebooks/${NOTEBOOK}/folders/${FOLDER}/pdf`,
    words: 'pdf.folder',
  },
  {
    what: 'notebook',
    path: `${at}/pdf`,
    route: '/notebooks/:notebookId/pdf',
    asked: `/portability/notebooks/${NOTEBOOK}/pdf`,
    words: 'pdf.notebook',
  },
];

describe('the tab that becomes a PDF (#746)', () => {
  it.each(TARGETS)('asks for the $what its address names', async (target) => {
    api.request.mockImplementation(() => new Promise(() => undefined));
    await tab(target.path, target.route);
    expect(api.request.mock.calls).toEqual([
      [target.asked, { method: 'POST', body: { locale: 'en_US' } }],
    ]);
    expect(host.querySelector('.login-note')?.textContent).toBe(said(`${target.words}.making`));
    expect(host.querySelector('.pdf-elapsed')?.textContent).toContain(said(`${target.words}.upTo`));
  });

  it.each(TARGETS)('says in its own words that the $what is gone', async (target) => {
    api.request.mockRejectedValue(new ApiError('NOT_FOUND', 'gone', 404));
    await tab(target.path, target.route);
    expect(host.querySelector('[role="alert"]')?.textContent).toBe(said(`${target.words}.gone`));
    expect(host.querySelector('button')).toBeNull();
  });

  it('asks for nothing when the folder of the address is no identifier', async () => {
    await tab(`${at}/folders/nothing/pdf`, '/notebooks/:notebookId/folders/:folderId/pdf');
    expect(api.request).not.toHaveBeenCalled();
    expect(host.querySelector('[role="alert"]')?.textContent).toBe(said('pdf.folder.gone'));
  });

  it('says what one PDF takes when it is too large, and offers no retry', async () => {
    vi.useFakeTimers();
    api.request.mockImplementation(async (path: string) =>
      path.startsWith('/portability/prints/')
        ? { printId: 'p1', status: 'failed', failure: 'TOO_LARGE' }
        : { printId: 'p1', status: 'running' },
    );
    await tab(`${at}/pdf`, '/notebooks/:notebookId/pdf');
    await act(async () => vi.advanceTimersByTimeAsync(2000));
    const alert = host.querySelector('[role="alert"]')?.textContent;
    expect(alert).toBe(said('pdf.tooLarge'));
    expect(alert).toContain('100 notes');
    expect(alert).toContain('200 KB');
    expect(host.querySelector('button')).toBeNull();
  });

  it('waits past the six minutes the server has before it gives up', async () => {
    vi.useFakeTimers();
    api.request.mockResolvedValue({ printId: 'p1', status: 'running' });
    await tab(`${at}/pdf`, '/notebooks/:notebookId/pdf');
    await act(async () => vi.advanceTimersByTimeAsync(6 * 60 * 1000 + 5000));
    expect(host.querySelector('[role="alert"]')).toBeNull();
    await act(async () => vi.advanceTimersByTimeAsync(30_000));
    expect(host.querySelector('[role="alert"]')?.textContent).toBe(said('pdf.timedOut'));
  });
});
