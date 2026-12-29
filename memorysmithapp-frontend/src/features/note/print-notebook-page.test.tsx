// @vitest-environment happy-dom
/**
 * The page the renderer opens to make the PDF of a folder or of a notebook
 * (#746): what goes in it and in which order, a contents whose every link
 * lands on one place, and what the renderer reads when there is no file.
 * Paged.js does not run here: its previewer is replaced by one that lays the
 * content it is handed in one box.
 */

import { act, Suspense } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { DEFAULT_NOTEBOOK_STYLE } from '@memorysmithapp/contracts';
import type * as Source from '../../shared/api/source';
import type { NotebookStructure } from '../../shared/types/api';
import { folder, note } from '../reading/reading-fixtures';
import type * as Paginate from './paginate';

const NOTEBOOK = '01J8X2K9QZ3M4N5P6R7S8T9V0A';
const PLANS = '01J8X2K9QZ3M4N5P6R7S8T9VF1';
const INNER = '01J8X2K9QZ3M4N5P6R7S8T9VF2';
const HOLLOW = '01J8X2K9QZ3M4N5P6R7S8T9VF3';
const OTHER = '01J8X2K9QZ3M4N5P6R7S8T9VF4';
const FIRST = '01J8X2K9QZ3M4N5P6R7S8T9VN1';
const SECOND = '01J8X2K9QZ3M4N5P6R7S8T9VN2';
const THIRD = '01J8X2K9QZ3M4N5P6R7S8T9VN3';
const ARCHIVED = '01J8X2K9QZ3M4N5P6R7S8T9VN4';
const FOURTH = '01J8X2K9QZ3M4N5P6R7S8T9VN5';

const SAME = '## Summary\n\nSee[^1] and [the summary](#summary).\n\n[^1]: A footnote.\n';

const FOLDERS = [
  folder(PLANS, 'Plans', {
    notes: [
      note(SECOND, 'Second'),
      note(ARCHIVED, 'Old', { archivedAt: '2026-11-01T00:00:00.000Z' }),
      note(THIRD, 'Third'),
    ],
    children: [
      folder(INNER, 'Inner', { notes: [note(FIRST, 'First')] }),
      folder(HOLLOW, 'Hollow', {
        notes: [note(ARCHIVED, 'Old', { archivedAt: '2026-11-01T00:00:00.000Z' })],
      }),
    ],
  }),
  folder(OTHER, 'Other', { notes: [note(FOURTH, 'Fourth')] }),
];

const api = vi.hoisted(() => ({
  getNote: vi.fn(),
  getNotebookStructure: vi.fn(),
  getNotebookNames: vi.fn(),
  getNotebookFiles: vi.fn(),
}));
const paged = vi.hoisted(() => ({ preview: vi.fn() }));
const spies = vi.hoisted(() => ({ paginate: vi.fn(), whenDrawn: vi.fn() }));

vi.mock('../../shared/api/source', async (original) => ({
  ...(await original<typeof Source>()),
  ...api,
}));
vi.mock('../../shared/api/is-model', () => ({ useIsModel: () => false }));
const fulfilled = Object.assign(Promise.resolve(), { status: 'fulfilled', value: undefined });
vi.mock('../../shared/lib/reading-styles', () => ({ readingStyles: () => fulfilled }));
vi.mock('./drawn', () => ({ whenDrawn: spies.whenDrawn }));
vi.mock('./paginate', async (original) => {
  const actual = await original<typeof Paginate>();
  spies.paginate.mockImplementation(actual.paginate);
  return { ...actual, paginate: spies.paginate };
});
vi.mock('pagedjs', () => ({
  Previewer: class {
    polisher = { destroy: () => undefined };
    preview = paged.preview;
  },
  Handler: class {},
  registerHandlers: () => undefined,
}));

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let said: (key: string) => string;
let host: HTMLDivElement;
let root: Root;
let client: QueryClient;
let text: Record<string, string>;

const structureOf = (
  folders = FOLDERS,
  style: NotebookStructure['style'] = { ...DEFAULT_NOTEBOOK_STYLE, contents: {} },
): NotebookStructure => ({
  notebook: { id: NOTEBOOK, name: 'Field notes' } as NotebookStructure['notebook'],
  guidance: null,
  guidanceRevision: null,
  structureRevision: 's1',
  permissions: { writeContent: true, maintain: true, administer: true },
  style,
  effectiveRole: 'owner',
  folders,
});

const detailOf = (id: string) => ({
  id,
  notebookId: NOTEBOOK,
  folderId: PLANS,
  name: `Name of ${id}`,
  frontmatter: {},
  listProperties: [],
  body: text[id] ?? `Text of ${id}.\n`,
  raw: text[id] ?? `Text of ${id}.\n`,
  revision: 'r1',
  updatedAt: '2026-12-28T10:00:00.000Z',
});

beforeAll(async () => {
  const { default: i18n } = await import('../../i18n');
  await i18n.changeLanguage('en_US');
  said = (key) => i18n.t(key);
  await import('./PrintNotebookPage');
}, 30_000);

beforeEach(() => {
  text = {};
  api.getNote.mockReset().mockImplementation(async (_n: string, id: string) => detailOf(id));
  api.getNotebookStructure.mockReset().mockImplementation(async () => structureOf());
  api.getNotebookNames.mockReset().mockResolvedValue([]);
  api.getNotebookFiles.mockReset().mockResolvedValue([]);
  paged.preview.mockReset().mockImplementation(async (content, _styles, target: HTMLElement) => {
    target.append(content as Node);
    return { total: 3 };
  });
  spies.paginate.mockClear();
  spies.whenDrawn.mockReset().mockResolvedValue(undefined);
  vi.stubGlobal(
    'fetch',
    vi.fn(async () => {
      throw new Error('no request leaves the test');
    }),
  );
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

async function open(path = `/notebooks/${NOTEBOOK}/print`) {
  const { PrintNotebookPage } = await import('./PrintNotebookPage');
  client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  await act(async () => {
    root.render(
      <QueryClientProvider client={client}>
        <MemoryRouter initialEntries={[path]}>
          <Suspense fallback={null}>
            <Routes>
              <Route path="/notebooks/:notebookId/print" element={<PrintNotebookPage />} />
              <Route
                path="/notebooks/:notebookId/folders/:folderId/print"
                element={<PrintNotebookPage />}
              />
            </Routes>
          </Suspense>
        </MemoryRouter>
      </QueryClientProvider>,
    );
  });
}

const folderPath = (id: string) => `/notebooks/${NOTEBOOK}/folders/${id.toLowerCase()}/print`;
const settle = (millis = 20) => act(() => new Promise<void>((done) => setTimeout(done, millis)));
async function until(found: () => boolean) {
  for (let pass = 0; pass < 500 && !found(); pass++) await settle(10);
  expect(found()).toBe(true);
}
const ready = () => host.querySelector('.print-preview[data-ready="true"]') !== null;
const failure = () => host.querySelector('[data-failure]')?.getAttribute('data-failure') ?? null;
const preview = () => host.querySelector<HTMLElement>('.print-preview')!;
const contents = () =>
  [...preview().querySelectorAll('.print-contents li')].map((li) => li.textContent);
const headings = () =>
  [...preview().querySelectorAll('.print-folder, .print-note .note-title')].map(
    (each) => each.textContent,
  );
const asked = () => api.getNote.mock.calls.map((call) => call[1] as string).sort();

describe('what goes in the file (#746)', () => {
  it('draws the notebook in the order of reading mode, without archived or empty', async () => {
    await open();
    await until(ready);
    expect(contents()).toEqual(['Plans', 'Inner', 'First', 'Second', 'Third', 'Other', 'Fourth']);
    expect(headings()).toEqual([
      'Plans',
      'Inner',
      `Name of ${FIRST}`,
      `Name of ${SECOND}`,
      `Name of ${THIRD}`,
      'Other',
      `Name of ${FOURTH}`,
    ]);
    expect(asked()).toEqual([FIRST, SECOND, THIRD, FOURTH].sort());
  });

  it('keeps that order when the notes answer the other way round', async () => {
    const delay: Record<string, number> = { [FIRST]: 40, [SECOND]: 30, [THIRD]: 20, [FOURTH]: 1 };
    api.getNote.mockImplementation(async (_n: string, id: string) => {
      await new Promise((done) => setTimeout(done, delay[id]));
      return detailOf(id);
    });
    await open();
    await until(ready);
    expect(headings().filter((name) => name?.startsWith('Name of'))).toEqual(
      [FIRST, SECOND, THIRD, FOURTH].map((id) => `Name of ${id}`),
    );
  });

  it('draws a folder with what is under it alone', async () => {
    await open(folderPath(PLANS));
    await until(ready);
    expect(contents()).toEqual(['Plans', 'Inner', 'First', 'Second', 'Third']);
    expect(asked()).toEqual([FIRST, SECOND, THIRD].sort());
    expect(preview().querySelector('.print-cover')?.textContent).toBe('Plans');
    expect(document.title).toBe('Field notes - Plans');
  });

  it('draws a subfolder alone, without the folder above it', async () => {
    await open(folderPath(INNER));
    await until(ready);
    expect(contents()).toEqual(['Inner', 'First']);
    expect(asked()).toEqual([FIRST]);
  });

  it('says that a folder with only archived notes has nothing to read', async () => {
    await open(folderPath(HOLLOW));
    await until(ready);
    expect(preview().textContent).toContain(said('reading.emptyFolder'));
    expect(preview().querySelector('.print-contents')).toBeNull();
    expect(api.getNote).not.toHaveBeenCalled();
  });

  it.each([
    ['no contents', null, null],
    ['a contents on the screen alone', { print: 'none' as const }, null],
    ['a contents at the end', { place: 'end' as const }, 'last'],
    ['a contents in print alone', { screen: 'none' as const }, 'first'],
  ])('prints the contents where the style says: %s', async (_name, contents, place) => {
    api.getNotebookStructure.mockResolvedValue(
      structureOf(FOLDERS, { ...DEFAULT_NOTEBOOK_STYLE, contents }),
    );
    await open();
    await until(ready);
    const parts = [...preview().querySelectorAll('.print-part')];
    const at = parts.findIndex((part) => part.querySelector('.print-contents'));
    expect(at === -1 ? null : at === 0 ? 'first' : at === parts.length - 1 ? 'last' : at).toBe(
      place,
    );
    expect(preview().querySelector('.print-cover')?.textContent).toBe('Field notes');
  });

  it('has one contents, and in a note only the one the note writes (#746)', async () => {
    text = {
      [FIRST]: '## Heading of first\n',
      [SECOND]: '## Heading of second\n\n```contents\n```\n',
    };
    api.getNotebookStructure.mockResolvedValue(
      structureOf(FOLDERS, { ...DEFAULT_NOTEBOOK_STYLE, contents: { headings: {} } }),
    );
    await open();
    await until(ready);
    expect(preview().querySelectorAll('.print-contents')).toHaveLength(1);
    const own = [...preview().querySelectorAll('.print-note .contents')];
    expect(own.map((each) => each.textContent)).toEqual([
      expect.stringContaining('Heading of second'),
    ]);
  });

  it('lays the pages with the style of the notebook', async () => {
    api.getNotebookStructure.mockResolvedValue(
      structureOf(FOLDERS, {
        ...DEFAULT_NOTEBOOK_STYLE,
        orientation: 'landscape',
        contentsPages: true,
      }),
    );
    await open();
    await until(ready);
    expect(spies.paginate.mock.calls[0]?.slice(2)).toEqual(['landscape', null, true]);
    expect(host.querySelector('.print-page')?.getAttribute('data-orientation')).toBe('landscape');
  });
});

describe('what each note keeps of its own PDF (#746)', () => {
  it('puts the properties at the end on a page of their own, and the next note on another', async () => {
    api.getNotebookStructure.mockResolvedValue(
      structureOf(FOLDERS, { ...DEFAULT_NOTEBOOK_STYLE, properties: { place: 'end' } }),
    );
    api.getNote.mockImplementation(async (_n: string, id: string) => {
      const raw = `---\nstatus: open\n---\n\nText of ${id}.\n`;
      return { ...detailOf(id), raw, frontmatter: { status: 'open' } };
    });
    await open(folderPath(PLANS));
    await until(ready);
    const notes = [...preview().querySelectorAll('.print-note')];
    expect(notes.map((each) => each.querySelectorAll('.print-end').length)).toEqual([1, 1, 1]);
    // Under the first is a folder's page or a note; the last two follow a note.
    expect(notes.map((each) => each.classList.contains('print-opens'))).toEqual([
      false,
      true,
      true,
    ]);
  });

  it('draws the notes it read when the notebook gains one meanwhile', async () => {
    let arrive: () => void = () => undefined;
    spies.whenDrawn.mockReturnValue(new Promise<void>((done) => (arrive = done)));
    await open(folderPath(OTHER));
    await until(() => spies.whenDrawn.mock.calls.length === 1);
    api.getNotebookStructure.mockResolvedValue(
      structureOf([
        folder(OTHER, 'Other', { notes: [note(FOURTH, 'Fourth'), note(THIRD, 'New')] }),
      ]),
    );
    await act(async () => void (await client.refetchQueries()));
    await act(async () => arrive());
    await until(ready);
    expect(contents()).toEqual(['Other', 'Fourth']);
    expectEveryEntryToLandOnce();
  });
});

/** Every entry of the contents, and whether its target is there exactly once. */
function expectEveryEntryToLandOnce() {
  const links = [...preview().querySelectorAll('.print-contents a')];
  const ids = [...preview().querySelectorAll('[id]')].map((each) => each.id);
  expect(links).toHaveLength(preview().querySelectorAll('.print-contents li').length);
  for (const link of links) {
    const target = link.getAttribute('href')!.slice(1);
    expect(ids.filter((id) => id === target)).toEqual([target]);
  }
}

describe('the contents and the links of the file (#746)', () => {
  it('lists every folder and note, each landing on one place among equal ids', async () => {
    text = { [FIRST]: SAME, [SECOND]: SAME };
    await open();
    await until(ready);
    expect(contents()).toHaveLength(7);
    expectEveryEntryToLandOnce();
    const ids = [...preview().querySelectorAll('[id]')].map((each) => each.id);
    expect(ids.filter((id, at) => ids.indexOf(id) !== at)).toEqual([]);
  });

  it('keeps the footnotes of a note, and its other links, inside that note', async () => {
    text = { [FIRST]: SAME, [SECOND]: SAME };
    await open();
    await until(ready);
    const articles = [...preview().querySelectorAll('.print-note')].slice(0, 2);
    for (const article of articles) {
      const links = [...article.querySelectorAll('a[href^="#"]')].map((link) =>
        link.getAttribute('href')!.slice(1),
      );
      // The footnote and the way back from it have a place to land.
      const footnotes = links.filter((target) => target.includes('user-content-fn'));
      expect(footnotes).toHaveLength(2);
      for (const target of footnotes) {
        expect(article.querySelector(`[id="${target}"]`), target).not.toBeNull();
      }
      // No link reaches an element of another part of the file.
      for (const target of links) {
        const reached = preview().querySelector(`[id="${target}"]`);
        if (reached) expect(article.contains(reached), target).toBe(true);
      }
    }
  });

  it('lands on the name of a note that has a heading "Name" of its own', async () => {
    text = { [FIRST]: '## Name\n\nSee [the section](#name).\n' };
    await open(folderPath(INNER));
    await until(ready);
    expectEveryEntryToLandOnce();
  });
});

describe('a file too large (#746)', () => {
  const many = (count: number, more = 0) => [
    folder(PLANS, 'Plans', {
      notes: [
        ...Array.from({ length: count }, (_, at) => note(`N${at}`, `Note ${at}`)),
        ...Array.from({ length: more }, (_, at) =>
          note(`A${at}`, `Archived ${at}`, { archivedAt: '2026-11-01T00:00:00.000Z' }),
        ),
      ],
    }),
  ];

  it('is refused above 100 notes without downloading any', async () => {
    api.getNotebookStructure.mockResolvedValue(structureOf(many(101)));
    await open();
    await until(() => failure() !== null);
    expect(failure()).toBe('TOO_LARGE');
    expect(api.getNote).not.toHaveBeenCalled();
    expect(spies.paginate).not.toHaveBeenCalled();
    expect(ready()).toBe(false);
  });

  it('does not count the archived notes against the 100', async () => {
    api.getNotebookStructure.mockResolvedValue(structureOf(many(100, 5)));
    // Never drawn: what is asked is whether it is refused.
    spies.whenDrawn.mockReturnValue(new Promise(() => undefined));
    await open();
    await until(() => api.getNote.mock.calls.length === 100);
    await settle();
    expect(failure()).toBeNull();
  }, 30_000);

  it('is refused above 200 KB of text', async () => {
    text = { [FIRST]: 'é'.repeat(100 * 1024 + 1) };
    await open();
    await until(() => failure() !== null);
    expect(failure()).toBe('TOO_LARGE');
    expect(spies.paginate).not.toHaveBeenCalled();
  });
});

describe('a file whose notes show others inside them (#746)', () => {
  it('is refused by what was drawn, before its pages are laid', async () => {
    // As a transclusion does: the text arrives after the note was read.
    spies.whenDrawn.mockImplementation(async (source: HTMLElement) => {
      source.querySelector('.print-note')!.append('a'.repeat(401 * 1024));
    });
    await open();
    await until(() => failure() !== null);
    expect(failure()).toBe('TOO_LARGE');
    expect(spies.paginate).not.toHaveBeenCalled();
  });
});

describe('a file that cannot be made (#746)', () => {
  it.each([
    [
      'a note',
      () =>
        api.getNote.mockImplementation(async (_n: string, id: string) => {
          if (id === THIRD) throw new Error('gone');
          return detailOf(id);
        }),
    ],
    ['the names', () => api.getNotebookNames.mockRejectedValue(new Error('down'))],
    ['the files', () => api.getNotebookFiles.mockRejectedValue(new Error('down'))],
  ])('says it failed when %s cannot be read, and draws nothing', async (_case, breaks) => {
    breaks();
    await open();
    await until(() => failure() !== null);
    expect(failure()).toBe('FAILED');
    expect(spies.paginate).not.toHaveBeenCalled();
    expect(host.querySelector('[data-ready]')).toBeNull();
  });

  it.each([
    ['a folder that does not exist', folderPath('01J8X2K9QZ3M4N5P6R7S8T9VZZ')],
    ['a folder that is no identifier', `/notebooks/${NOTEBOOK}/folders/plans/print`],
  ])('answers not found for %s', async (_case, path) => {
    await open(path);
    await until(() => host.querySelector('p.status') !== null);
    expect(host.querySelector('p.status')?.textContent).toBe(said('common.notFound'));
    expect(failure()).toBeNull();
    expect(api.getNote).not.toHaveBeenCalled();
  });

  it('answers not found for a notebook the person does not reach', async () => {
    for (const read of [api.getNotebookStructure, api.getNotebookNames, api.getNotebookFiles]) {
      read.mockRejectedValue(new Error('not found'));
    }
    await open();
    await settle();
    expect(host.querySelector('p.status')?.textContent).toBe(said('common.notFound'));
    expect(failure()).toBeNull();
  });

  it('never says it failed before it knows the notebook is not reached', async () => {
    // The renderer reads the page as soon as it says anything, and the three
    // requests of a notebook out of reach answer in any order.
    let refuse: () => void = () => undefined;
    api.getNotebookStructure.mockImplementation(
      () => new Promise((_done, reject) => (refuse = () => reject(new Error('not found')))),
    );
    api.getNotebookNames.mockRejectedValue(new Error('not found'));
    api.getNotebookFiles.mockRejectedValue(new Error('not found'));
    await open();
    await settle();
    const before = failure();
    await act(async () => refuse());
    await settle();
    expect(failure()).toBeNull();
    expect(before).toBeNull();
  });
});

describe('when the page says it is ready (#746)', () => {
  it('says so only once the pages are laid', async () => {
    let lay: () => void = () => undefined;
    paged.preview.mockImplementation(async (content, _styles, target: HTMLElement) => {
      await new Promise<void>((done) => (lay = done));
      target.append(content as Node);
      return { total: 3 };
    });
    await open();
    await until(() => paged.preview.mock.calls.length === 1);
    expect(ready()).toBe(false);
    expect(failure()).toBeNull();
    await act(async () => lay());
    await until(ready);
    expect(preview().dataset['pages']).toBe('3');
  });

  it('lays no page before what arrives late has arrived', async () => {
    let arrive: () => void = () => undefined;
    spies.whenDrawn.mockReturnValue(new Promise<void>((done) => (arrive = done)));
    await open();
    await until(() => spies.whenDrawn.mock.calls.length === 1);
    expect(spies.paginate).not.toHaveBeenCalled();
    expect(ready()).toBe(false);
    await act(async () => arrive());
    await until(ready);
  });

  it.each([
    ['fails', () => paged.preview.mockRejectedValue(new Error('no layout'))],
    ['lays no page', () => paged.preview.mockResolvedValue({ total: 0 })],
  ])('says it failed when the paginator %s', async (_case, breaks) => {
    breaks();
    await open();
    await until(() => failure() !== null);
    expect(failure()).toBe('FAILED');
    expect(host.querySelector('[data-ready]')).toBeNull();
  });
});
