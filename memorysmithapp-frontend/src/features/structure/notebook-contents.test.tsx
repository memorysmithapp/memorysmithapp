// @vitest-environment happy-dom
/**
 * The content of a notebook in its menu, by folder or read whole (#745).
 */

import { afterEach, beforeAll, beforeEach, expect, it, vi } from 'vitest';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { Link, MemoryRouter, Route, Routes, useLocation } from 'react-router-dom';
import type { FolderNode } from '../../shared/types/api';
import { folder, note } from '../reading/reading-fixtures';
import { usePreferences } from '../../shared/store/preferences';
import { ContentsIcons, NotebookContents, useContentsView } from './NotebookContents';

const NOTEBOOK = '01J8X2K9QZ3M4N5P6R7S8T9V0A';
const FOLDER = '01J8X2K9QZ3M4N5P6R7S8T9VF1';
const home = `/notebooks/${NOTEBOOK.toLowerCase()}`;
const inFolder = `${home}/folders/${FOLDER.toLowerCase()}`;

const plans = (archived = false) => [
  folder(FOLDER, 'Plans', {
    notes: [
      note(
        '01J8X2K9QZ3M4N5P6R7S8T9VN1',
        'Plan A',
        archived ? { archivedAt: '2026-12-22T10:00:00.000Z' } : {},
      ),
    ],
  }),
];

let root: Root;
let host: HTMLElement;
let said: (key: string) => string;

function Address() {
  return <output>{useLocation().pathname}</output>;
}

beforeAll(async () => {
  const { default: i18n } = await import('../../i18n');
  said = (key) => i18n.t(key);
}, 30_000);

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  usePreferences.setState({ sidebarCollapsed: false });
  host = document.body.appendChild(document.createElement('div'));
  root = createRoot(host);
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  vi.unstubAllGlobals();
});

function Menu({ folders }: { folders?: FolderNode[] | undefined }) {
  const view = useContentsView(NOTEBOOK);
  const collapsed = usePreferences((state) => state.sidebarCollapsed);
  const Shown = collapsed ? ContentsIcons : NotebookContents;
  return <Shown notebookId={NOTEBOOK} folders={folders} view={view} />;
}

async function open(at: string, folders?: FolderNode[], outside = home) {
  const menu = (
    <>
      <Menu folders={folders} />
      <Link className="outside" to={outside} />
      <Address />
    </>
  );
  await act(async () =>
    root.render(
      <MemoryRouter initialEntries={[at]}>
        <Routes>
          <Route path="/notebooks/:notebookId/folders/:folderId/*" element={menu} />
          <Route path="*" element={menu} />
        </Routes>
      </MemoryRouter>,
    ),
  );
}
const address = () => host.querySelector('output')?.textContent;
const toggle = () => host.querySelector<HTMLInputElement>('[role="switch"]');
const title = () => host.querySelector('.sidebar-caption')?.textContent;
const row = (page: string) =>
  host.querySelector<HTMLAnchorElement>(`a.nav-row[href="${home}/${page}"]`);
const readAll = () => row('read');
const rootRow = () => row('folders');
const fold = () => host.querySelector<HTMLButtonElement>('.nav-fold');
const flip = () => act(async () => toggle()?.click());
const tree = () => {
  const drawn = host.querySelector('.tree-root');
  return drawn !== null && drawn.closest('[hidden]') === null;
};

it('changes the menu, and the page only when the row is chosen', async () => {
  await open(home, plans());
  expect([title(), toggle()?.checked, tree()]).toEqual([said('structure.content'), false, true]);
  expect(readAll()).toBeNull();

  await flip();
  expect([title(), toggle()?.checked, tree()]).toEqual([said('structure.content'), true, false]);
  expect(readAll()?.textContent).toBe(said('reading.openNotebook'));
  expect(address()).toBe(home);

  await act(async () => readAll()?.click());
  expect(address()).toBe(`${home}/read`);
  expect(readAll()?.getAttribute('aria-current')).toBe('page');

  await flip();
  expect([title(), tree()]).toEqual([said('structure.content'), true]);
  expect(address()).toBe(`${home}/read`);
});

it('gives the folders back as the person left them', async () => {
  await open(home, plans());
  const plan = () => host.querySelector<HTMLButtonElement>('.tree-toggle');
  await act(async () => plan()?.click());
  await flip();
  await flip();
  expect(plan()?.getAttribute('aria-expanded')).toBe('true');
});

it.each([`${home}/read/`, `/notebooks/${NOTEBOOK}/read`])(
  'arrives at %s with the row of the whole in sight',
  async (at) => {
    await open(at, plans());
    expect([title(), tree()]).toEqual([said('structure.content'), false]);
  },
);

it.each([`${home}/attachments`, inFolder, `${inFolder}/read`])(
  'arrives at %s with the structure',
  async (at) => {
    await open(at, plans());
    expect([title(), tree()]).toEqual([said('structure.content'), true]);
  },
);

it('is the plain title when there is nothing to read', async () => {
  await open(home, plans(true));
  expect(toggle()).toBeNull();
  expect(title()).toBe(said('structure.content'));
  expect(tree()).toBe(true);
});

it('stays while the notebook is read, even with nothing left to read', async () => {
  await open(`${home}/read`, []);
  expect(title()).toBe(said('structure.content'));
});

it('is there while the structure loads, over a tree still to come', async () => {
  await open(home);
  expect(toggle()).not.toBeNull();
  expect(tree()).toBe(false);
});

it('selects the root of the structure, and folds what is under it apart', async () => {
  await open(home, plans());
  expect(rootRow()?.textContent).toBe(said('structure.folders'));
  await act(async () => fold()?.click());
  expect([fold()?.getAttribute('aria-expanded'), tree(), address()]).toEqual([
    'false',
    false,
    home,
  ]);

  await act(async () => rootRow()?.click());
  expect(address()).toBe(`${home}/folders`);
  expect(rootRow()?.getAttribute('aria-current')).toBe('page');
  expect([fold()?.getAttribute('aria-expanded'), tree()]).toEqual(['true', true]);
});

it('leaves the switch as it was when the folders are opened from outside the content', async () => {
  await open(`${home}/read`, plans(), `${home}/folders`);
  expect(toggle()?.checked).toBe(true);
  await act(async () => host.querySelector<HTMLAnchorElement>('a.outside')?.click());
  expect(address()).toBe(`${home}/folders`);
  expect([toggle()?.checked, tree()]).toEqual([true, false]);
});

it('is two icons that say their names in the folded sidebar, which stays folded', async () => {
  usePreferences.setState({ sidebarCollapsed: true });
  await open(`${home}/read`, plans());
  expect(toggle()).toBeNull();
  expect(rootRow()?.getAttribute('aria-label')).toBe(said('structure.folders'));
  expect(rootRow()?.classList.contains('active')).toBe(false);
  expect(readAll()?.getAttribute('aria-label')).toBe(said('reading.openNotebook'));
  expect(readAll()?.getAttribute('aria-current')).toBe('page');

  await act(async () => rootRow()?.click());
  expect(address()).toBe(`${home}/folders`);
  expect(usePreferences.getState().sidebarCollapsed).toBe(true);

  // Unfolded afterwards, the menu shows the structure and not the whole.
  await act(async () => usePreferences.setState({ sidebarCollapsed: false }));
  expect([title(), tree()]).toEqual([said('structure.content'), true]);
});

it('marks the root at the root alone, and leaves out the text of nothing', async () => {
  usePreferences.setState({ sidebarCollapsed: true });
  await open(inFolder, plans(true));
  expect(rootRow()?.classList.contains('active')).toBe(false);
  expect(readAll()).toBeNull();
});
