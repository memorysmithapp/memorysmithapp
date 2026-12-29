// @vitest-environment happy-dom
/**
 * The PDF of one note stays as it was (#746), now that the page shares its
 * sheet with the file of several: the note alone, its name as the title of the
 * tab, no contents, and ready once its pages are laid.
 */

import { act, Suspense } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { DEFAULT_NOTEBOOK_STYLE } from '@memorysmithapp/contracts';
import type * as Source from '../../shared/api/source';
import type * as Paginate from './paginate';

const NOTEBOOK = '01J8X2K9QZ3M4N5P6R7S8T9V0A';
const NOTE = '01J8X2K9QZ3M4N5P6R7S8T9VN1';
const RAW = '## Summary\n\nSee[^1].\n\n[^1]: A footnote.\n';

const api = vi.hoisted(() => ({
  getNote: vi.fn(),
  getNotebookStructure: vi.fn(),
}));
vi.mock('../../shared/api/source', async (original) => ({
  ...(await original<typeof Source>()),
  ...api,
  getNotebookNames: vi.fn(async () => []),
  getNotebookFiles: vi.fn(async () => []),
}));
vi.mock('../../shared/api/is-model', () => ({ useIsModel: () => false }));
const fulfilled = Object.assign(Promise.resolve(), { status: 'fulfilled', value: undefined });
vi.mock('../../shared/lib/reading-styles', () => ({ readingStyles: () => fulfilled }));
vi.mock('./drawn', () => ({ whenDrawn: vi.fn(async () => undefined) }));
vi.mock('./paginate', async (original) => ({
  ...(await original<typeof Paginate>()),
  unpaginate: vi.fn(),
}));
vi.mock('pagedjs', () => ({
  Previewer: class {
    polisher = { destroy: () => undefined };
    preview = async (content: Node, _styles: unknown, target: HTMLElement) => {
      target.append(content);
      return { total: 1 };
    };
  },
  Handler: class {},
  registerHandlers: () => undefined,
}));

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let host: HTMLDivElement;
let root: Root;

beforeAll(async () => {
  const { default: i18n } = await import('../../i18n');
  await i18n.changeLanguage('en_US');
  await import('./PrintNotePage');
}, 30_000);

beforeEach(() => {
  api.getNotebookStructure.mockReset().mockResolvedValue({
    notebook: { id: NOTEBOOK, name: 'Field notes' },
    style: DEFAULT_NOTEBOOK_STYLE,
    folders: [],
  });
  api.getNote.mockReset().mockResolvedValue({
    id: NOTE,
    notebookId: NOTEBOOK,
    name: 'Alone',
    frontmatter: {},
    listProperties: [],
    body: RAW,
    raw: RAW,
    revision: 'r1',
  });
  vi.stubGlobal(
    'ResizeObserver',
    class {
      observe() {}
      disconnect() {}
    },
  );
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
});

afterEach(() => {
  act(() => root.unmount());
  document.body.innerHTML = '';
  vi.unstubAllGlobals();
});

async function open() {
  const { PrintNotePage } = await import('./PrintNotePage');
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  await act(async () => {
    root.render(
      <QueryClientProvider client={client}>
        <MemoryRouter initialEntries={[`/notebooks/${NOTEBOOK}/notes/${NOTE}/print`]}>
          <Suspense fallback={null}>
            <Routes>
              <Route
                path="/notebooks/:notebookId/notes/:noteId/print"
                element={<PrintNotePage />}
              />
            </Routes>
          </Suspense>
        </MemoryRouter>
      </QueryClientProvider>,
    );
  });
}

async function until(found: () => boolean) {
  for (let pass = 0; pass < 300 && !found(); pass++) {
    await act(() => new Promise<void>((done) => setTimeout(done, 10)));
  }
  expect(found()).toBe(true);
}

describe('the PDF of one note (#746)', () => {
  it('lays the note alone, with the ids it always had and no contents', async () => {
    await open();
    await until(() => host.querySelector('.print-preview[data-ready="true"]') !== null);
    const preview = host.querySelector('.print-preview')!;
    expect(preview.querySelectorAll('.print-part')).toHaveLength(1);
    expect(preview.querySelector('.print-contents, .print-cover, [data-ids]')).toBeNull();
    expect(preview.querySelector('#printed-user-content-summary')).not.toBeNull();
    expect(preview.querySelector('a[href="#printed-user-content-fn-1"]')).not.toBeNull();
    expect(document.title).toBe('Alone');
  });

  it('answers not found for a note that cannot be read', async () => {
    api.getNote.mockRejectedValue(new Error('gone'));
    await open();
    await until(() => host.querySelector('p.status') !== null);
    expect(host.querySelector('[data-failure], [data-ready]')).toBeNull();
  });
});
