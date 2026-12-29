// @vitest-environment happy-dom
/**
 * The content of a notebook in its menu, by folder or read whole (#745).
 */

import { afterEach, beforeAll, beforeEach, expect, it, vi } from 'vitest';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { MemoryRouter, Route, Routes, useLocation } from 'react-router-dom';
import type { FolderNode } from '../../shared/types/api';
import { folder, note } from '../reading/reading-fixtures';
import { NotebookContents, ReadAllRow } from './NotebookContents';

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
  host = document.body.appendChild(document.createElement('div'));
  root = createRoot(host);
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  vi.unstubAllGlobals();
});

async function open(at: string, folders?: FolderNode[]) {
  const menu = (
    <>
      <NotebookContents notebookId={NOTEBOOK} folders={folders} />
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
const options = () => [...host.querySelectorAll<HTMLButtonElement>('[role="radio"]')];
const chosen = () =>
  options()
    .filter((option) => option.getAttribute('aria-checked') === 'true')
    .map((option) => option.textContent);
const choose = (at: number) => act(async () => options()[at]?.click());
const tree = () => {
  const drawn = host.querySelector('.tree-root');
  return drawn !== null && drawn.closest('[hidden]') === null;
};

it('reads the notebook whole without its folders, and brings them back', async () => {
  await open(home, plans());
  expect(options().map((option) => option.textContent)).toEqual([
    said('structure.content'),
    said('reading.openNotebook'),
  ]);
  expect([chosen(), tree()]).toEqual([[said('structure.content')], true]);

  await choose(1);
  expect(address()).toBe(`${home}/read`);
  expect([chosen(), tree()]).toEqual([[said('reading.openNotebook')], false]);

  await choose(0);
  expect(address()).toBe(home);
  expect([chosen(), tree()]).toEqual([[said('structure.content')], true]);
});

it('gives the folders back as the person left them', async () => {
  await open(home, plans());
  const plan = () => host.querySelector<HTMLButtonElement>('.tree-toggle');
  await act(async () => plan()?.click());
  await choose(1);
  await choose(0);
  expect(plan()?.getAttribute('aria-expanded')).toBe('true');
});

it.each([`${home}/read/`, `/notebooks/${NOTEBOOK}/read`])(
  'knows it is reading at %s',
  async (at) => {
    await open(at, plans());
    expect([chosen(), tree()]).toEqual([[said('reading.openNotebook')], false]);
    await choose(0);
    expect(address()).toBe(home);
  },
);

it.each([`${home}/attachments`, inFolder, `${inFolder}/read`])(
  'keeps the folders at %s, and choosing them again leads nowhere',
  async (at) => {
    await open(at, plans());
    expect([chosen(), tree()]).toEqual([[said('structure.content')], true]);
    await choose(0);
    expect(address()).toBe(at);
  },
);

it('is the plain title when there is nothing to read', async () => {
  await open(home, plans(true));
  expect(options()).toEqual([]);
  expect(host.querySelector('.sidebar-caption')?.textContent).toBe(said('structure.content'));
  expect(tree()).toBe(true);
});

it('stays while the notebook is read, even with nothing left to read', async () => {
  await open(`${home}/read`, []);
  expect(chosen()).toEqual([said('reading.openNotebook')]);
});

it('is there while the structure loads, over a tree still to come', async () => {
  await open(home);
  expect(options()).toHaveLength(2);
  expect(tree()).toBe(false);
});

it('is an icon that says its name in the sidebar folded to its icons', async () => {
  const draw = (folders: FolderNode[]) =>
    act(async () =>
      root.render(
        <MemoryRouter initialEntries={[`${home}/read`]}>
          <Routes>
            <Route
              path="/notebooks/:notebookId/read"
              element={<ReadAllRow notebookId={NOTEBOOK} folders={folders} />}
            />
          </Routes>
        </MemoryRouter>,
      ),
    );
  await draw(plans());
  const link = host.querySelector('a.nav-row');
  expect(link?.getAttribute('href')).toBe(`${home}/read`);
  expect(link?.getAttribute('aria-label')).toBe(said('reading.openNotebook'));
  expect(link?.getAttribute('title')).toBe(said('reading.openNotebook'));
  expect(link?.getAttribute('aria-current')).toBe('page');
});
