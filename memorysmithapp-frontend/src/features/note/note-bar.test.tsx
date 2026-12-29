/**
 * The bar of a note (#746): *Generate PDF* makes the file of that note in one
 * click, in a tab of its own, and asks nothing first. A folder's file and the
 * whole notebook's are made in reading mode.
 */

import { beforeAll, expect, it, vi } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { createMemoryRouter, Outlet, RouterProvider } from 'react-router-dom';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { DEFAULT_NOTEBOOK_STYLE } from '@memorysmithapp/contracts';
import { queryKeys } from '../../shared/api/query-keys';
import type { NoteDetail } from '../../shared/types/api';
import { folder, note } from '../reading/reading-fixtures';

const NOTEBOOK = '01J8X2K9QZ3M4N5P6R7S8T9V0A';
const FOLDER = '01J8X2K9QZ3M4N5P6R7S8T9VF1';
const NOTE = '01J8X2K9QZ3M4N5P6R7S8T9VN1';

// The stores read the browser when they are imported.
vi.stubGlobal('localStorage', {
  getItem: () => null,
  setItem: () => undefined,
  removeItem: () => undefined,
});
vi.stubGlobal('matchMedia', () => ({
  matches: false,
  addEventListener: () => undefined,
  removeEventListener: () => undefined,
}));

let bar: string;

beforeAll(async () => {
  const { NotePage } = await import('./NotePage');
  const structure = {
    notebook: { id: NOTEBOOK, name: 'Field notes' },
    guidance: null,
    permissions: { writeContent: false, maintain: false, administer: false },
    style: DEFAULT_NOTEBOOK_STYLE,
    folders: [folder(FOLDER, 'Plans', { notes: [note(NOTE, 'Plan A')] })],
  };
  const client = new QueryClient({ defaultOptions: { queries: { staleTime: Infinity } } });
  client.setQueryData(queryKeys.note(NOTEBOOK, NOTE), {
    id: NOTE,
    folderId: FOLDER,
    name: 'Plan A',
    notebookId: NOTEBOOK,
    frontmatter: { name: 'Plan A' },
    listProperties: [],
    body: 'Text.',
    raw: '---\nname: Plan A\n---\n\nText.\n',
    revision: '1',
    updatedAt: '2026-12-22T10:00:00.000Z',
  } satisfies NoteDetail);
  const router = createMemoryRouter(
    [
      {
        path: '/notebooks/:notebookId',
        element: <Outlet context={{ structure }} />,
        children: [{ path: 'notes/:noteId', element: <NotePage noteId={NOTE} /> }],
      },
    ],
    { initialEntries: [`/notebooks/${NOTEBOOK}/notes/${NOTE}`] },
  );
  const html = renderToStaticMarkup(
    <QueryClientProvider client={client}>
      <RouterProvider router={router} />
    </QueryClientProvider>,
  );
  bar = html.slice(0, html.indexOf('<article'));
}, 30_000);

it('makes the PDF of the note in one click, with no menu beside it', () => {
  const links = [...bar.matchAll(/<a [^>]*\/pdf"[^>]*>/g)].map(([link]) => link);
  expect(links).toHaveLength(1);
  expect(links[0]).toContain(
    `href="/notebooks/${NOTEBOOK.toLowerCase()}/notes/${NOTE.toLowerCase()}/pdf"`,
  );
  expect(links[0]).toContain('target="_blank"');
  expect(bar).not.toContain('aria-haspopup');
});
