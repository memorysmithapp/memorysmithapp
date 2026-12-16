import { useState, type FormEvent, type RefObject } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import type {
  CommunityPersonalTagsDto,
  IncomingShareDto,
  PersonalTagsDto,
} from '@memorysmithapp/contracts';
import { messageKeyOf } from '../../shared/api/error-mapper';
import { queryKeys } from '../../shared/api/query-keys';
import { communityOn } from '../../shared/config/runtime-config';
import { setCommunityTags, setNotebookTags, setPersonalTags } from '../../shared/api/source';
import { Button } from '../../shared/components/Button';
import { useSheetLayout } from '../../shared/components/Menu';
import { Modal } from '../../shared/components/Modal';
import { Sheet } from '../../shared/components/Sheet';
import type { NotebookSummary } from '../../shared/types/api';
import { TagChips } from './TagChips';
import { TagEditor } from './TagEditor';

const same = (a: readonly string[], b: readonly string[]) =>
  a.length === b.length && a.every((tag, index) => tag === b[index]);

/**
 * The tags of a notebook (#601): its own, which whoever administers it writes
 * and everybody who reaches it sees, and the person's, which they write on any
 * notebook they reach and nobody else sees. Saving writes only the kind that
 * changed, and the shelf shows it at once.
 *
 * A community model of somebody else (#653) is read the same way: its own
 * tags are its author's, shown, and the person's are kept by the public
 * identifier of the model, the `id` given.
 */
export function TagsForm({
  notebook,
  administers,
  onDone,
  community = false,
}: {
  notebook: { id: string; name: string; tags: readonly string[] };
  /** Whether this person writes the notebook's own tags. */
  administers: boolean;
  onDone: () => void;
  /** A community model of somebody else, whose `id` is its public identifier. */
  community?: boolean;
}) {
  const { t } = useTranslation();
  const client = useQueryClient();
  const [storedPersonal] = useState<readonly string[]>(() =>
    community
      ? (client
          .getQueryData<CommunityPersonalTagsDto[]>(queryKeys.communityTags())
          ?.find((entry) => entry.publicId === notebook.id)?.tags ?? [])
      : (client
          .getQueryData<PersonalTagsDto[]>(queryKeys.personalTags())
          ?.find((entry) => entry.notebookId === notebook.id)?.tags ?? []),
  );
  const [own, setOwn] = useState<string[]>([...notebook.tags]);
  const [personal, setPersonal] = useState<string[]>([...storedPersonal]);
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState<string | null>(null);

  async function save(event: FormEvent) {
    event.preventDefault();
    setBusy(true);
    setFailure(null);
    try {
      if (administers && !same(own, notebook.tags)) {
        const kept = await setNotebookTags(notebook.id, own);
        // The card shows them at once; the reads confirm.
        client.setQueryData<NotebookSummary[]>(queryKeys.notebooks(), (current) =>
          current?.map((each) => (each.id === notebook.id ? { ...each, tags: kept } : each)),
        );
        void client.invalidateQueries({ queryKey: queryKeys.notebooks() });
      }
      if (community && !same(personal, storedPersonal)) {
        const kept = await setCommunityTags(notebook.id, personal);
        client.setQueryData<CommunityPersonalTagsDto[]>(queryKeys.communityTags(), (current) => [
          ...(current ?? []).filter((entry) => entry.publicId !== notebook.id),
          ...(kept.length > 0 ? [{ publicId: notebook.id, tags: kept }] : []),
        ]);
        void client.invalidateQueries({ queryKey: queryKeys.communityTags() });
      } else if (!same(personal, storedPersonal)) {
        const kept = await setPersonalTags(notebook.id, personal);
        client.setQueryData<PersonalTagsDto[]>(queryKeys.personalTags(), (current) => [
          ...(current ?? []).filter((entry) => entry.notebookId !== notebook.id),
          ...(kept.length > 0 ? [{ notebookId: notebook.id, tags: kept }] : []),
        ]);
        void client.invalidateQueries({ queryKey: queryKeys.personalTags() });
      }
      onDone();
    } catch (error) {
      setFailure(t(messageKeyOf(error)));
    } finally {
      setBusy(false);
    }
  }

  return (
    <form className="move-form tags-form" onSubmit={(event) => void save(event)}>
      {administers ? (
        <TagEditor
          id={`notebook-tags-${notebook.id}`}
          label={t('tags.notebook')}
          hint={t('tags.notebookHint')}
          tags={own}
          onChange={setOwn}
        />
      ) : (
        <div className="transfer-field">
          <span className="tags-form-label">{t(community ? 'tags.model' : 'tags.notebook')}</span>
          {notebook.tags.length > 0 ? (
            <TagChips own={notebook.tags} />
          ) : (
            <p className="hint">{t('tags.noneOfItsOwn')}</p>
          )}
          <p className="hint">{t(community ? 'tags.modelReadOnly' : 'tags.notebookReadOnly')}</p>
        </div>
      )}
      <TagEditor
        id={`personal-tags-${notebook.id}`}
        label={t('tags.personal')}
        hint={t(community ? 'tags.personalModelHint' : 'tags.personalHint')}
        tags={personal}
        onChange={setPersonal}
      />
      {failure ? (
        <p className="move-refusal" role="alert">
          {failure}
        </p>
      ) : null}
      <div className="ask-dialog-foot">
        <Button variant="quiet" onClick={onDone}>
          {t('common.cancel')}
        </Button>
        <Button type="submit" variant="primary" disabled={busy}>
          {busy ? t('tags.saving') : t('tags.save')}
        </Button>
      </div>
    </form>
  );
}

/** Where the tags are written: a modal on a computer, a sheet on a phone, from the `⋯` of a card. */
export function TagsDialog({
  open,
  onClose,
  notebook,
  administers,
  returnFocus,
  community = false,
}: {
  open: boolean;
  onClose: () => void;
  notebook: { id: string; name: string; tags: readonly string[] };
  administers: boolean;
  returnFocus: RefObject<HTMLElement | null>;
  /** A community model of somebody else (#653). */
  community?: boolean;
}) {
  const { t } = useTranslation();
  const sheet = useSheetLayout();
  // A community model's tags are never written where the community is off.
  if (!open || (community && !communityOn())) return null;
  const form = (
    <TagsForm
      notebook={notebook}
      administers={administers}
      onDone={onClose}
      community={community}
    />
  );
  return sheet ? (
    <Sheet
      open
      onClose={onClose}
      label={t('tags.title')}
      title={t('tags.title')}
      className="move-sheet"
      returnFocus={returnFocus}
    >
      {form}
    </Sheet>
  ) : (
    <Modal
      open
      title={t('tags.title')}
      subtitle={notebook.name}
      onClose={onClose}
      className="move-dialog"
    >
      {form}
    </Modal>
  );
}

/** A notebook shared with me as the dialog reads it: its own tags are the owner's to write. */
export function sharedTagsOf(share: IncomingShareDto): {
  id: string;
  name: string;
  tags: string[];
} {
  return { id: share.notebookId, name: share.name, tags: share.tags ?? [] };
}
