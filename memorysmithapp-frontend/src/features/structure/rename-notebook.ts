import type { TFunction } from 'i18next';
import { ApiError, messageKeyOf } from '../../shared/api/error-mapper';
import type { NotebookStructure, NotebookSummary } from '../../shared/types/api';

/** The longest name a notebook takes, as the domain bounds it. */
export const NOTEBOOK_NAME_MAX = 120;

/** The name to send, or null while there is nothing to save: empty, or the same. */
export function renameOf(current: string, typed: string): string | null {
  const name = typed.trim();
  if (name.length === 0 || name.length > NOTEBOOK_NAME_MAX || name === current) return null;
  return name;
}

/** The structure with the notebook's new name, until the next read confirms it. */
export function structureRenamed(structure: NotebookStructure, name: string): NotebookStructure {
  return { ...structure, notebook: { ...structure.notebook, name } };
}

/** The shelf with the notebook's new name, until the next read confirms it. */
export function shelfRenamed(
  notebooks: readonly NotebookSummary[],
  notebookId: string,
  name: string,
): NotebookSummary[] {
  return notebooks.map((notebook) =>
    notebook.id === notebookId ? { ...notebook, name } : notebook,
  );
}

/**
 * What the dialog says when the rename is refused: a name another notebook of
 * the subscription holds (RN-KNW-032), the refusal of someone who may not
 * rename it, or what the error means.
 */
export function renameRefusal(error: unknown, t: TFunction, name: string): string {
  if (error instanceof ApiError) {
    if (error.code === 'CONFLICT') return t('notebookRename.nameTaken', { name });
    if (error.status === 403) return error.message;
  }
  return t(messageKeyOf(error));
}
