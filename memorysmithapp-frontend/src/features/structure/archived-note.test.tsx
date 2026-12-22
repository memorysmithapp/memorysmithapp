/**
 * What the lists of a notebook say of an archived note (#740, RN-KNW-122): the
 * name muted, and the state in words, since a colour alone says nothing to who
 * hears the page.
 */

import { beforeAll, describe, expect, it, vi } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import type { FolderNode } from '../../shared/types/api';
import { ApiError, isArchivedRefusal } from '../../shared/api/error-mapper';

vi.stubGlobal('localStorage', {
  getItem: () => null,
  setItem: () => undefined,
  removeItem: () => undefined,
});

const NOTEBOOK = '01J8X2K9QZ3M4N5P6R7S8T9V0A';
const FOLDER = '01J8X2K9QZ3M4N5P6R7S8T9VF1';
const note = (id: string, name: string) => ({
  id,
  name,
  folderId: FOLDER,
  updatedAt: '2026-12-22T10:00:00.000Z',
  updatedBy: { userId: 'user-1', agent: null },
});
const folders: FolderNode[] = [
  {
    id: FOLDER,
    parentId: null,
    name: 'Plans',
    slug: 'plans',
    description: '',
    position: 0,
    noteOrder: 'manual',
    hasTemplate: false,
    noteCount: 2,
    notes: [
      note('01J8X2K9QZ3M4N5P6R7S8T9VN1', 'Plan A'),
      { ...note('01J8X2K9QZ3M4N5P6R7S8T9VN2', 'Plan B'), archivedAt: '2026-12-22T10:00:00.000Z' },
    ],
    children: [],
  },
];

describe('an archived note in the side menu', () => {
  let draw: (locale: string) => Promise<string>;

  beforeAll(async () => {
    const { FolderTree } = await import('./FolderTree');
    const { default: i18n } = await import('../../i18n');
    draw = async (locale) => {
      await i18n.changeLanguage(locale);
      return renderToStaticMarkup(
        <MemoryRouter initialEntries={[`/f/${FOLDER}`]}>
          <Routes>
            <Route
              path="/f/:folderId"
              element={<FolderTree notebookId={NOTEBOOK} folders={folders} />}
            />
          </Routes>
        </MemoryRouter>,
      );
    };
  });

  it.each([
    ['en_US', 'Archived'],
    ['pt_BR', 'Arquivada'],
  ])('is muted and says so in words, in %s, and no other note is', async (locale, word) => {
    const html = await draw(locale);
    expect(html.match(/tree-note is-archived/g)).toHaveLength(1);
    expect(html).toContain(`<span class="visually-hidden">${word}</span></span>Plan B`);
    expect(html).not.toContain(`${word}</span></span>Plan A`);
  });
});

describe('the refusal of the content of an archived note', () => {
  it('is told from any other by its code', () => {
    const refused = (details: unknown) =>
      isArchivedRefusal(new ApiError('PRECONDITION_FAILED', 'no', 412, details));
    expect(refused({ code: 'ARCHIVED' })).toBe(true);
    expect(refused(null)).toBe(false);
    expect(isArchivedRefusal(new Error('ARCHIVED'))).toBe(false);
  });
});
