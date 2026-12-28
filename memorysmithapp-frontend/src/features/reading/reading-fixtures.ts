/** Folders and notes of the tests of reading mode (#745). */
import type { FolderNode, NoteSummary } from '../../shared/types/api';

export const note = (id: string, name: string, more: Partial<NoteSummary> = {}): NoteSummary => ({
  id,
  name,
  folderId: '',
  updatedAt: '2026-12-28T10:00:00.000Z',
  updatedBy: { userId: 'user-1', agent: null },
  ...more,
});

export const folder = (id: string, name: string, more: Partial<FolderNode> = {}): FolderNode => ({
  id,
  parentId: null,
  name,
  slug: name.toLowerCase(),
  description: '',
  position: 0,
  noteOrder: 'manual',
  hasTemplate: false,
  noteCount: more.notes?.length ?? 0,
  notes: [],
  children: [],
  ...more,
});
