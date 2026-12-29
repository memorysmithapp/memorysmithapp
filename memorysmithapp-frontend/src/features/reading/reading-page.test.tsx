// @vitest-environment happy-dom
/**
 * Reading mode as a person meets it (#745): notes arrive as they come near the
 * screen, nothing on the page writes, one note that fails leaves the others, an
 * entry of the contents is held while the notes above it land, and the links of
 * two headings of the same name stay in their own note.
 */

import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter, Outlet, Route, Routes } from 'react-router-dom';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { DEFAULT_NOTEBOOK_STYLE } from '@memorysmithapp/contracts';
import type * as Source from '../../shared/api/source';
import type { NotebookStructure } from '../../shared/types/api';
import { QUIET_MS } from './arrival';
import { folder, note } from './reading-fixtures';

const NOTEBOOK = '01J8X2K9QZ3M4N5P6R7S8T9V0A';
const FOLDER = '01J8X2K9QZ3M4N5P6R7S8T9VF1';
const INNER = '01J8X2K9QZ3M4N5P6R7S8T9VF2';
const FIRST = '01J8X2K9QZ3M4N5P6R7S8T9VN1';
const SECOND = '01J8X2K9QZ3M4N5P6R7S8T9VN2';
const THIRD = '01J8X2K9QZ3M4N5P6R7S8T9VN3';

const TEXT: Record<string, string> = {
  [FIRST]:
    '---\nstatus: secret-property\n---\n## Summary\n\nThe first text.\n\n- [ ] a task\n\n[see](#summary) [elsewhere](#only-in-second)\n',
  [SECOND]: '## Summary\n\nThe second text.\n\n## Only in second\n\n[see](#summary)\n',
  [THIRD]: 'The third text, after [[Second]], [[Twice]] and [[nickname]].\n',
};

const structure: NotebookStructure = {
  notebook: { id: NOTEBOOK, name: 'Field notes' } as NotebookStructure['notebook'],
  guidance: null,
  guidanceRevision: null,
  structureRevision: 's1',
  // Every permission, so that nothing offered to write is for lack of a role.
  permissions: { writeContent: true, maintain: true, administer: true },
  style: DEFAULT_NOTEBOOK_STYLE,
  effectiveRole: 'owner',
  folders: [
    folder(FOLDER, 'Plans', {
      notes: [note(SECOND, 'Second'), note(THIRD, 'Third')],
      children: [folder(INNER, 'Inner', { notes: [note(FIRST, 'First')] })],
    }),
  ],
};

const api = vi.hoisted(() => ({ getNote: vi.fn() }));

vi.mock('../../shared/api/source', async (original) => ({
  ...(await original<typeof Source>()),
  getNote: api.getNote,
  // The names the page of the notebook loaded, which a link is resolved against.
  notesReaching: (_notebook: string, name: string) =>
    name === 'Second' ? [SECOND] : name === 'Twice' ? [SECOND, FIRST] : [],
  // Asked when the link is clicked: a name two notes carry, or an alias.
  resolveLinkTarget: vi.fn(async (_notebook: string, name: string) => ({
    by: name === 'Twice' ? 'name' : 'alias',
    notes: (name === 'Twice' ? [FIRST, SECOND] : [SECOND]).map((noteId) => ({ noteId, name })),
  })),
  resolveNoteUrl: (notebook: string, name: string) =>
    name === 'Second' ? `/notebooks/${notebook.toLowerCase()}/notes/${SECOND.toLowerCase()}` : null,
  getNotebookStructure: vi.fn(async () => structure),
  getNotebookFiles: vi.fn(async () => []),
  listDashboards: vi.fn(async () => []),
}));
vi.mock('../../shared/api/is-model', () => ({ useIsModel: () => false }));
// The stylesheets of the renderer, which happy-dom never loads.
vi.mock('../../shared/lib/reading-styles', () => ({
  readingStyles: () => fulfilled,
}));
const fulfilled = Object.assign(Promise.resolve(), { status: 'fulfilled', value: undefined });

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

class FakeIntersection {
  static all = new Set<FakeIntersection>();
  private watched: Element[] = [];
  constructor(private readonly report: IntersectionObserverCallback) {
    FakeIntersection.all.add(this);
  }
  observe(element: Element) {
    this.watched.push(element);
  }
  disconnect() {
    FakeIntersection.all.delete(this);
  }
  static near(element: Element) {
    for (const observer of [...FakeIntersection.all]) {
      if (!observer.watched.includes(element)) continue;
      observer.report(
        [{ target: element, isIntersecting: true } as IntersectionObserverEntry],
        observer as unknown as IntersectionObserver,
      );
    }
  }
}

class FakeResize {
  static all = new Set<FakeResize>();
  constructor(private readonly report: () => void) {}
  observe() {
    FakeResize.all.add(this);
  }
  disconnect() {
    FakeResize.all.delete(this);
  }
  static changed() {
    for (const observer of [...FakeResize.all]) observer.report();
  }
}

/** The elements scrolled to, in order. */
let scrolled: Element[];
let fetched: ReturnType<typeof vi.fn>;
/** The words of the locale in force, for a key. */
let said: (key: string) => string;
let host: HTMLDivElement;
let root: Root;

beforeAll(async () => {
  const { default: i18n } = await import('../../i18n');
  await i18n.changeLanguage('en_US');
  said = (key) => i18n.t(key);
  await import('./ReadingPage');
}, 30_000);

beforeEach(() => {
  api.getNote.mockReset();
  api.getNote.mockImplementation(async (_notebook: string, id: string) => ({
    id,
    notebookId: NOTEBOOK,
    folderId: FOLDER,
    name: id,
    frontmatter: { status: 'secret-property' },
    listProperties: [],
    body: TEXT[id],
    raw: TEXT[id],
    revision: 'r1',
    updatedAt: '2026-12-28T10:00:00.000Z',
  }));
  scrolled = [];
  fetched = vi.fn(async () => {
    throw new Error('no request leaves the test');
  });
  vi.stubGlobal('fetch', fetched);
  vi.stubGlobal('IntersectionObserver', FakeIntersection);
  vi.stubGlobal('ResizeObserver', FakeResize);
  HTMLElement.prototype.scrollIntoView = function (this: HTMLElement) {
    scrolled.push(this);
  };
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
});

afterEach(() => {
  act(() => root.unmount());
  document.body.innerHTML = '';
  FakeIntersection.all.clear();
  FakeResize.all.clear();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

async function open(
  path = `/notebooks/${NOTEBOOK}/read`,
  folders = structure.folders,
  client = new QueryClient({ defaultOptions: { queries: { retry: false } } }),
  style = structure.style,
) {
  const { ReadingPage } = await import('./ReadingPage');
  await act(async () => {
    root.render(
      <QueryClientProvider client={client}>
        <MemoryRouter initialEntries={[path]}>
          <Routes>
            <Route
              path="/notebooks/:notebookId"
              element={<Outlet context={{ structure: { ...structure, folders, style } }} />}
            >
              <Route path="read" element={<ReadingPage />} />
              <Route path="folders/:folderId/read" element={<ReadingPage />} />
            </Route>
          </Routes>
        </MemoryRouter>
      </QueryClientProvider>,
    );
  });
}

const section = (id: string) => host.querySelector<HTMLElement>(`#reading-note-${id}`)!;
const settle = () => act(async () => new Promise((done) => setTimeout(done, 20)));
async function approach(...ids: string[]) {
  await act(async () => ids.forEach((id) => FakeIntersection.near(section(id))));
  await settle();
}
const asked = () => api.getNote.mock.calls.map((call) => call[1]);
const link = (within: Element, text: string) =>
  [...within.querySelectorAll('a')].find((each) => each.textContent === text)!;
const click = (element: Element) => {
  const event = new MouseEvent('click', { bubbles: true, cancelable: true, button: 0 });
  act(() => void element.dispatchEvent(event));
  return event;
};

/** The contents, open in its panel over the text. */
async function openContents(): Promise<HTMLElement> {
  await act(async () =>
    host.querySelector<HTMLButtonElement>('.reading-now button[aria-expanded]')?.click(),
  );
  return host.querySelector<HTMLElement>('.reading-panel')!;
}

describe('reading mode (#745)', () => {
  it('names every folder and note in order, and asks for none until it comes near', async () => {
    await open();
    const names = [...host.querySelectorAll('.reading-folder-name, .reading-note-name')].map(
      (each) => each.textContent,
    );
    expect(names).toEqual(['Plans', 'Inner', 'First', 'Second', 'Third']);
    const contents = await openContents();
    expect([...contents.querySelectorAll('li')].map((li) => li.textContent)).toEqual(names);
    expect(link(section(SECOND), 'Second').getAttribute('href')).toBe(
      `/notebooks/${NOTEBOOK.toLowerCase()}/notes/${SECOND.toLowerCase()}`,
    );
    expect(asked()).toEqual([]);

    await approach(SECOND);
    expect(asked()).toEqual([SECOND]);
    expect(section(SECOND).textContent).toContain('The second text.');
    expect(section(FIRST).querySelector('[data-reading="waiting"]')).not.toBeNull();
  });

  it('holds in a folder what is inside it, the notes after a subfolder too', async () => {
    await open();
    const folders = [...host.querySelectorAll('.reading-folder')];
    expect(
      folders.map((folder) =>
        [...folder.children]
          .filter((each) => each.matches('.reading-note, .reading-folder'))
          .map(
            (each) => each.querySelector('.reading-folder-name, .reading-note-name')?.textContent,
          ),
      ),
    ).toEqual([['Inner', 'Second', 'Third'], ['First']]);
  });

  it('offers nothing to write, and shows no property', async () => {
    await open();
    await approach(FIRST);
    expect(section(FIRST).textContent).toContain('The first text.');
    expect(host.textContent).not.toContain('secret-property');
    const box = section(FIRST).querySelector<HTMLInputElement>('input[type="checkbox"]')!;
    expect(box.disabled).toBe(true);
    click(box);
    await settle();
    expect(box.checked).toBe(false);
    expect(host.querySelector('textarea, [contenteditable="true"], .note-corner')).toBeNull();
    expect(fetched).not.toHaveBeenCalled();
  });

  it('says in its place that a note failed, and draws the others', async () => {
    const answer = api.getNote.getMockImplementation()!;
    api.getNote.mockImplementation(async (notebook: string, id: string) => {
      if (id === SECOND) throw new Error('gone');
      return answer(notebook, id);
    });
    await open();
    await approach(FIRST, SECOND, THIRD);
    expect(section(SECOND).querySelector('[role="alert"]')?.textContent).toBeTruthy();
    expect(section(FIRST).textContent).toContain('The first text.');
    expect(section(THIRD).textContent).toContain('The third text');
    expect(host.querySelectorAll('[role="alert"]')).toHaveLength(1);
  });

  it('keeps the links of two headings of the same name in their own note', async () => {
    await open();
    await approach(FIRST, SECOND);
    for (const id of [SECOND, FIRST]) {
      scrolled = [];
      expect(click(link(section(id), 'see')).defaultPrevented).toBe(true);
      expect(scrolled).toHaveLength(1);
      expect(section(id).contains(scrolled[0]!)).toBe(true);
      expect(scrolled[0]!.textContent).toBe('Summary');
    }
    // A heading only another note has: the browser would go to it.
    scrolled = [];
    expect(click(link(section(FIRST), 'elsewhere')).defaultPrevented).toBe(true);
    expect(scrolled).toEqual([]);
  });

  it('holds the chosen entry while the notes above it land, until the person moves', async () => {
    await open();
    const contents = await openContents();
    expect(click(link(contents, 'Third')).defaultPrevented).toBe(true);
    expect(scrolled).toEqual([section(THIRD)]);
    await approach(FIRST, SECOND);
    act(() => FakeResize.changed());
    expect(scrolled.filter((each) => each === section(THIRD)).length).toBeGreaterThan(1);

    act(() => void window.dispatchEvent(new Event('wheel')));
    scrolled = [];
    act(() => FakeResize.changed());
    expect(scrolled).toEqual([]);
  });

  it('lets the entry go only once no note is loading and the page has been still', async () => {
    let land: () => void = () => undefined;
    const answer = api.getNote.getMockImplementation()!;
    api.getNote.mockImplementation(async (notebook: string, id: string) => {
      await new Promise<void>((done) => (land = done));
      return answer(notebook, id);
    });
    await open();
    const contents = await openContents();
    vi.useFakeTimers();
    click(link(contents, 'Third'));
    await act(async () => FakeIntersection.near(section(SECOND)));
    act(() => void vi.advanceTimersByTime(QUIET_MS * 3));
    scrolled = [];
    act(() => FakeResize.changed());
    expect(scrolled).toEqual([section(THIRD)]);

    await act(async () => {
      land();
      await vi.advanceTimersByTimeAsync(50);
    });
    act(() => void vi.advanceTimersByTime(QUIET_MS * 3));
    scrolled = [];
    act(() => FakeResize.changed());
    expect(scrolled).toEqual([]);
  });

  it('takes the focus to the chosen entry, so the keyboard goes on from there', async () => {
    await open();
    click(link(await openContents(), 'Third'));
    expect(document.activeElement).toBe(section(THIRD));
    click(link(await openContents(), 'Inner'));
    expect(document.activeElement?.textContent).toBe('Inner');
  });

  it('arrives at the entry its address names', async () => {
    await open(`/notebooks/${NOTEBOOK}/read#reading-note-${THIRD}`);
    expect(scrolled).toContain(section(THIRD));
  });

  it('draws nothing that moves for a note still far from the screen', async () => {
    await open();
    expect(host.querySelectorAll('[data-reading="waiting"]')).toHaveLength(3);
    expect(host.querySelector('.skeleton')).toBeNull();
  });

  it('draws in a note only the contents it writes, and none in the page', async () => {
    const own = '## Own heading\n\n```contents\n```\n';
    api.getNote.mockImplementation(async (_notebook: string, id: string) => ({
      id,
      raw: id === THIRD ? own : TEXT[id],
      revision: 'r1',
    }));
    const style = { ...DEFAULT_NOTEBOOK_STYLE, contents: { headings: { depth: 2 } } };
    const { getNotebookStructure } = await import('../../shared/api/source');
    vi.mocked(getNotebookStructure).mockResolvedValue({ ...structure, style });
    await open(undefined, undefined, undefined, style);
    await approach(SECOND, THIRD);
    expect(section(SECOND).textContent).toContain('Only in second');
    expect(section(SECOND).querySelector('.contents')).toBeNull();
    expect(section(THIRD).querySelector('.contents')?.textContent).toContain('Own heading');
    vi.mocked(getNotebookStructure).mockResolvedValue(structure);
  });

  it('goes from folder to folder from the band, to either end and no further', async () => {
    const other = '01J8X2K9QZ3M4N5P6R7S8T9VF3';
    const fourth = '01J8X2K9QZ3M4N5P6R7S8T9VN4';
    await open(undefined, [
      ...structure.folders,
      folder(other, 'Other', { notes: [note(fourth, 'Fourth')] }),
    ]);
    await settle();
    const band = host.querySelector<HTMLElement>('.reading-now')!;
    const step = (key: string) =>
      band.querySelector<HTMLButtonElement>(`button[aria-label="${said(`reading.${key}`)}"]`)!;
    const off = () =>
      ['first', 'previous', 'next', 'last'].filter(
        (key) => step(key).getAttribute('aria-disabled') === 'true',
      );
    const folderShown = () => band.querySelector('.reading-now-folder')?.getAttribute('title');
    const press = async (key: string) => {
      await act(async () => step(key).click());
      await settle();
      return [scrolled.at(-1)?.id, folderShown()];
    };
    // Nothing has a place in happy-dom, so the page is taken to its start.
    expect(await press('first')).toEqual([`reading-folder-${FOLDER}`, 'Plans']);
    expect(off()).toEqual(['first', 'previous']);
    expect(await press('next')).toEqual([`reading-folder-${INNER}`, 'Plans / Inner']);
    expect(await press('next')).toEqual([`reading-folder-${other}`, 'Other']);
    expect(off()).toEqual(['next', 'last']);
    const before = scrolled.length;
    await press('next');
    expect(scrolled).toHaveLength(before);
    expect(await press('previous')).toEqual([`reading-folder-${INNER}`, 'Plans / Inner']);
    expect(await press('last')).toEqual([`reading-folder-${other}`, 'Other']);

    // From inside a note, the one before is the start of the folder it is in.
    click(link(await openContents(), 'First'));
    await settle();
    expect(folderShown()).toBe('Plans / Inner');
    expect(await press('previous')).toEqual([`reading-folder-${INNER}`, 'Plans / Inner']);
  });

  it('opens the contents over the text whatever the style says, and closes it', async () => {
    await open();
    const button = host.querySelector<HTMLButtonElement>('.reading-now button[aria-expanded]')!;
    const panel = () => host.querySelector<HTMLElement>('.reading-panel');
    expect(panel()).toBeNull();
    await act(async () => button.click());
    expect([...panel()!.querySelectorAll('li')].map((li) => li.textContent)).toEqual([
      'Plans',
      'Inner',
      'First',
      'Second',
      'Third',
    ]);
    act(() => void document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' })));
    expect(panel()).toBeNull();
    expect(document.activeElement).toBe(button);

    await act(async () => button.click());
    click(link(panel()!, 'Third'));
    expect(panel()).toBeNull();
    expect(scrolled.at(-1)?.id).toBe(`reading-note-${THIRD}`);
    expect(document.activeElement?.id).toBe(`reading-note-${THIRD}`);
  });

  it('follows a link to a note that is read here without leaving the page', async () => {
    await open();
    await approach(THIRD);
    scrolled = [];
    expect(click(link(section(THIRD), 'Second')).defaultPrevented).toBe(true);
    expect(scrolled).toEqual([section(SECOND)]);
    expect(document.activeElement).toBe(section(SECOND));
    // Still reading mode, and not the page of the note.
    expect(host.querySelectorAll('.reading-note')).toHaveLength(3);
  });

  it('follows a name two notes carry, once one is chosen, and closes the choice', async () => {
    await open();
    await approach(THIRD);
    click(link(section(THIRD), 'Twice'));
    await settle();
    const options = [...section(THIRD).querySelectorAll('.link-choice-option')];
    expect(options).toHaveLength(2);
    scrolled = [];
    click(options[1]!);
    await settle();
    expect(section(THIRD).querySelector('dialog')).toBeNull();
    expect(scrolled).toEqual([section(SECOND)]);
    expect(host.querySelectorAll('.reading-note')).toHaveLength(3);
  });

  it('follows an alias to a note that is read here without leaving the page', async () => {
    await open();
    await approach(THIRD);
    scrolled = [];
    click(link(section(THIRD), 'nickname'));
    await settle();
    expect(scrolled).toEqual([section(SECOND)]);
    expect(host.querySelectorAll('.reading-note')).toHaveLength(3);
  });

  it('leaves to the browser a link asked for in a tab of its own', async () => {
    await open();
    await approach(THIRD);
    scrolled = [];
    const event = new MouseEvent('click', { bubbles: true, cancelable: true, ctrlKey: true });
    act(() => void link(section(THIRD), 'Second').dispatchEvent(event));
    expect(event.defaultPrevented).toBe(false);
    expect(scrolled).toEqual([]);
  });

  it('keeps the note a person leaves from, so going back arrives at it', async () => {
    window.history.replaceState(null, '', '#');
    await open();
    click(link(section(SECOND), 'Second'));
    expect(window.location.hash).toBe(`#reading-note-${SECOND}`);
  });

  it('leaves the page at its top for whatever is opened next', async () => {
    host.style.overflowY = 'auto';
    await open();
    host.scrollTop = 900;
    act(() => root.unmount());
    root = createRoot(host);
    expect(host.scrollTop).toBe(0);
  });

  it('shows what was written since, the next time it is opened', async () => {
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    await open(undefined, undefined, client);
    await approach(THIRD);
    act(() => root.unmount());
    root = createRoot(host);
    const answer = api.getNote.getMockImplementation()!;
    api.getNote.mockImplementation(async (notebook: string, id: string) => ({
      ...(await answer(notebook, id)),
      raw: 'Written since.\n',
      revision: 'r2',
    }));
    await open(undefined, undefined, client);
    await approach(THIRD);
    expect(section(THIRD).textContent).toContain('Written since.');
  });

  it('reads one folder with what is under it alone', async () => {
    await open(`/notebooks/${NOTEBOOK}/folders/${INNER.toLowerCase()}/read`);
    expect(host.querySelectorAll('.reading-note')).toHaveLength(1);
    expect(section(FIRST)).not.toBeNull();
    expect(host.querySelector('.reading-folder-name')?.textContent).toBe('Inner');
  });

  it('offers the PDF of what is being read, the notebook or the folder (#746)', async () => {
    const offered = () =>
      [...host.querySelectorAll('.notebook-bar-actions a')].map((each) => [
        each.textContent,
        each.getAttribute('href'),
        each.getAttribute('target'),
      ]);
    const address = `/notebooks/${NOTEBOOK.toLowerCase()}`;

    await open();
    expect(offered()).toEqual([[said('print.short'), `${address}/pdf`, '_blank']]);
    act(() => root.unmount());
    root = createRoot(host);
    await open(`/notebooks/${NOTEBOOK}/folders/${INNER.toLowerCase()}/read`);
    expect(offered()).toEqual([
      [said('print.short'), `${address}/folders/${INNER.toLowerCase()}/pdf`, '_blank'],
    ]);
    act(() => root.unmount());
    root = createRoot(host);
    await open(`/notebooks/${NOTEBOOK}/read`, [folder(FOLDER, 'Plans')]);
    expect(offered()).toEqual([]);
  });

  it('says that there is nothing to read, or no such folder', async () => {
    await open(`/notebooks/${NOTEBOOK}/read`, [folder(FOLDER, 'Plans')]);
    expect(host.querySelector('.folder-empty')?.textContent).toBe(said('reading.emptyNotebook'));
    expect(host.querySelector('.reading-now')).toBeNull();
    act(() => root.unmount());
    root = createRoot(host);
    await open(`/notebooks/${NOTEBOOK}/folders/${FOLDER}/read`, [folder(FOLDER, 'Plans')]);
    expect(host.querySelector('.folder-empty')?.textContent).toBe(said('reading.emptyFolder'));
    act(() => root.unmount());
    root = createRoot(host);
    await open(`/notebooks/${NOTEBOOK}/folders/${INNER}/read`, []);
    expect(host.querySelector('.status')?.textContent).toBe(said('common.notFound'));
  });
});
