import { useState, type FormEvent, type RefObject } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { listNotebooks, renameNotebook } from '../../shared/api/source';
import { queryKeys } from '../../shared/api/query-keys';
import { Modal } from '../../shared/components/Modal';
import { Sheet } from '../../shared/components/Sheet';
import { useSheetLayout } from '../../shared/components/Menu';
import { Button } from '../../shared/components/Button';
import type { NotebookStructure, NotebookSummary } from '../../shared/types/api';
import {
  NOTEBOOK_NAME_MAX,
  renameOf,
  renameRefusal,
  shelfRenamed,
  structureRenamed,
} from './rename-notebook';

/**
 * The name of a notebook (#578, RN-KNW-099), from the bar of its page and only
 * for whoever administers it. A name another notebook of the subscription
 * holds is refused in place, and the dialog stays.
 */
export function RenameNotebookForm({
  name: current,
  busy,
  refusal,
  onSubmit,
  onCancel,
}: {
  name: string;
  busy: boolean;
  refusal: string | null;
  onSubmit: (name: string) => void;
  onCancel: () => void;
}) {
  const { t } = useTranslation();
  const [name, setName] = useState(current);
  const next = renameOf(current, name);

  function submit(event: FormEvent) {
    event.preventDefault();
    if (next) onSubmit(next);
  }

  return (
    <form className="move-form folder-edit-form" onSubmit={submit}>
      <div className="transfer-field">
        <label htmlFor="notebook-rename-name">{t('notebookRename.name')}</label>
        <input
          id="notebook-rename-name"
          value={name}
          maxLength={NOTEBOOK_NAME_MAX}
          aria-invalid={refusal ? true : undefined}
          aria-describedby={refusal ? 'notebook-rename-refusal' : undefined}
          onChange={(event) => setName(event.target.value)}
        />
      </div>
      <p className="hint">{t('notebookRename.explain')}</p>
      {refusal ? (
        <p id="notebook-rename-refusal" className="move-refusal" role="alert">
          {refusal}
        </p>
      ) : null}
      <div className="ask-dialog-foot">
        <Button variant="quiet" onClick={onCancel}>
          {t('common.cancel')}
        </Button>
        <Button type="submit" variant="primary" disabled={busy || next === null}>
          {busy ? t('notebookRename.saving') : t('notebookRename.save')}
        </Button>
      </div>
    </form>
  );
}

/**
 * Where the notebook is renamed: a modal on a computer, named after the
 * notebook, and a sheet on a phone, as a folder is edited.
 */
export function RenameNotebookDialog({
  open,
  onClose,
  notebook,
  returnFocus,
}: {
  open: boolean;
  onClose: () => void;
  notebook: { id: string; name: string };
  returnFocus: RefObject<HTMLElement | null>;
}) {
  const { t } = useTranslation();
  const sheet = useSheetLayout();
  const client = useQueryClient();
  const [busy, setBusy] = useState(false);
  const [refusal, setRefusal] = useState<string | null>(null);

  if (!open) return null;

  function close() {
    setRefusal(null);
    onClose();
  }

  async function save(name: string) {
    setBusy(true);
    setRefusal(null);
    try {
      await renameNotebook(notebook.id, name);
      // The bar, the trail and the shelf show it at once; the reads confirm.
      client.setQueryData<NotebookStructure>(queryKeys.notebookStructure(notebook.id), (current) =>
        current ? structureRenamed(current, name) : current,
      );
      client.setQueryData<NotebookSummary[]>(queryKeys.notebooks(), (current) =>
        current ? shelfRenamed(current, notebook.id, name) : current,
      );
      void client.invalidateQueries({ queryKey: queryKeys.notebookStructure(notebook.id) });
      void client.invalidateQueries({ queryKey: queryKeys.notebooks() });
      // A model is a notebook, and its card carries the name too (#418).
      void client.invalidateQueries({ queryKey: queryKeys.models() });
      close();
    } catch (error) {
      // Opened from its own address, the page has not read the shelf yet: read
      // it now, so the refusal names the holder as it is called (#594).
      const shelf = await client
        .ensureQueryData<NotebookSummary[]>({
          queryKey: queryKeys.notebooks(),
          queryFn: listNotebooks,
        })
        .catch(() => [] as NotebookSummary[]);
      setRefusal(
        renameRefusal(
          error,
          t,
          name,
          shelf.filter((each) => each.id !== notebook.id),
        ),
      );
    } finally {
      setBusy(false);
    }
  }

  const form = (
    <RenameNotebookForm
      name={notebook.name}
      busy={busy}
      refusal={refusal}
      onSubmit={(name) => void save(name)}
      onCancel={close}
    />
  );

  return sheet ? (
    <Sheet
      open
      onClose={close}
      label={t('notebookRename.title')}
      title={t('notebookRename.title')}
      className="move-sheet"
      returnFocus={returnFocus}
    >
      {form}
    </Sheet>
  ) : (
    <Modal
      open
      title={t('notebookRename.title')}
      subtitle={notebook.name}
      onClose={close}
      className="move-dialog"
    >
      {form}
    </Modal>
  );
}
