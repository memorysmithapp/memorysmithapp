/**
 * Where reading mode is offered (#745): the overview of a notebook and the page
 * of a folder, to whoever only reads, and only when there is something to read.
 */

import { beforeAll, describe, expect, it, vi } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { createMemoryRouter, Outlet, RouterProvider } from 'react-router-dom';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { DEFAULT_NOTEBOOK_STYLE } from '@memorysmithapp/contracts';
import type { FolderNode } from '../../shared/types/api';
import { folder, note } from './reading-fixtures';

const NOTEBOOK = '01J8X2K9QZ3M4N5P6R7S8T9V0A';
const FOLDER = '01J8X2K9QZ3M4N5P6R7S8T9VF1';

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

const withNote = [
  folder(FOLDER, 'Plans', { notes: [note('01J8X2K9QZ3M4N5P6R7S8T9VN1', 'Plan A')] }),
];
const allArchived = [
  folder(FOLDER, 'Plans', {
    notes: [
      note('01J8X2K9QZ3M4N5P6R7S8T9VN1', 'Plan A', { archivedAt: '2026-12-22T10:00:00.000Z' }),
    ],
  }),
];

let draw: (path: string, folders: FolderNode[]) => string;

beforeAll(async () => {
  const { FolderPage } = await import('../structure/FolderPage');
  const { NotebookOverview } = await import('../structure/NotebookOverview');
  draw = (path, folders) => {
    const structure = {
      notebook: { id: NOTEBOOK, name: 'Field notes' },
      guidance: null,
      // A Reader: nothing may be written.
      permissions: { writeContent: false, maintain: false, administer: false },
      style: DEFAULT_NOTEBOOK_STYLE,
      folders,
    };
    const router = createMemoryRouter(
      [
        {
          path: '/notebooks/:notebookId',
          element: <Outlet context={{ structure }} />,
          children: [
            { index: true, element: <NotebookOverview /> },
            { path: 'folders/:folderId', element: <FolderPage /> },
          ],
        },
      ],
      { initialEntries: [path] },
    );
    return renderToStaticMarkup(
      <QueryClientProvider client={new QueryClient()}>
        <RouterProvider router={router} />
      </QueryClientProvider>,
    );
  };
}, 30_000);

const overview = `/notebooks/${NOTEBOOK}`;
const folderPage = `${overview}/folders/${FOLDER}`;

describe('where reading mode is offered (#745)', () => {
  it.each([
    [overview, `href="/notebooks/${NOTEBOOK.toLowerCase()}/read"`],
    [
      folderPage,
      `href="/notebooks/${NOTEBOOK.toLowerCase()}/folders/${FOLDER.toLowerCase()}/read"`,
    ],
  ])('%s leads a Reader to it when there is something to read', (path, address) => {
    expect(draw(path, withNote)).toContain(address);
    expect(draw(path, allArchived)).not.toMatch(/\/read"/);
  });

  it.each([overview, folderPage])('opens from %s in the same tab', (path) => {
    const link = /<a [^>]*\/read"[^>]*>/.exec(draw(path, withNote))?.[0];
    expect(link).toBeDefined();
    expect(link).not.toContain('target=');
  });
});
