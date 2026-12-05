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
 * A name as a collision of names compares it: whatever its case and its
 * accents, so `direito imobiliario` meets `Direito Imobiliário`.
 */
export function nameKey(name: string): string {
  return name.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase().trim();
}

/**
 * The name a refused name collided with, as its holder is called (#594): the
 * holder the refusal names, else the one whose name meets it, else the name
 * as it was typed.
 */
export function heldName(
  typed: string,
  holders: ReadonlyArray<{ id: string; name: string }>,
  holderId?: string,
): string {
  const named = holderId === undefined ? undefined : holders.find((each) => each.id === holderId);
  if (named) return named.name;
  const key = nameKey(typed);
  return holders.find((each) => nameKey(each.name) === key)?.name ?? typed;
}

/** The notebook a refusal of a name says holds it, when it says so. */
function holderOf(error: ApiError): string | undefined {
  const details = error.details;
  if (typeof details !== 'object' || details === null) return undefined;
  const id = (details as Record<string, unknown>)['notebookId'];
  return typeof id === 'string' ? id : undefined;
}

/**
 * What the dialog says when the rename is refused: a name another notebook of
 * the subscription holds (RN-KNW-032), named as that notebook is called, the
 * refusal of someone who may not rename it, or what the error means.
 */
export function renameRefusal(
  error: unknown,
  t: TFunction,
  name: string,
  notebooks: ReadonlyArray<{ id: string; name: string }> = [],
): string {
  if (error instanceof ApiError) {
    if (error.code === 'CONFLICT')
      return t('notebookRename.nameTaken', {
        name: heldName(name, notebooks, holderOf(error)),
      });
    if (error.status === 403) return error.message;
  }
  return t(messageKeyOf(error));
}
