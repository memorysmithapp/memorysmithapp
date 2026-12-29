/**
 * Reading a note asks for the note alone (#745): reading mode reads hundreds,
 * and each used to bring the whole notebook along for names nobody drew.
 */

import { expect, it, vi } from 'vitest';
import type * as Http from './http';

const asked = vi.hoisted(() => [] as string[]);
vi.mock('./http', async (original) => ({
  ...(await original<typeof Http>()),
  request: async (path: string) => {
    asked.push(path);
    return {
      noteId: 'N1',
      folderId: 'F1',
      name: 'Plan',
      content: '# Plan\n',
      revision: { versionId: 'v1' },
      updatedAt: '2026-12-28T10:00:00.000Z',
      folders: [],
    };
  },
}));

it('makes one request for a note', async () => {
  const { getNote } = await import('./backend');
  expect((await getNote('B1', 'N1')).revision).toBe('v1');
  expect(asked).toEqual(['/knowledge/notebooks/B1/notes/N1']);
});
