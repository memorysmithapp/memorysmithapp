import { useRef, useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import type { IncomingShareDto } from '@memorysmithapp/contracts';
import { messageKeyOf } from '../../shared/api/error-mapper';
import { sharedModelAddress } from '../../shared/api/note-address';
import { answerShare, answerShareIncrease, leaveShare } from '../../shared/api/source';
import { Menu, MenuDivider, MenuItem } from '../../shared/components/Menu';
import { MoreIcon } from '../../shared/components/icons';
import type { NotebookSummary } from '../../shared/types/api';
import { CardGraphDrawing } from '../dashboard/card-graphs';
import { NotebookCard } from '../dashboard/NotebookCard';
import { OwnershipMark } from './OwnershipMark';
import { profileKey, sharesChanged } from './shares';
import { Button } from '../../shared/components/Button';
import { sharedTagsOf, TagsDialog } from '../tags/TagsDialog';

/**
 * A notebook shared with me and accepted, as a card of Home (#256): what a
 * notebook of mine shows, plus whose it is and what I may do in it. Behind its
 * `⋯`, exporting it to my own Transfers and leaving it (RN-ACC-028). An
 * increase its owner offered waits on the card for my answer, granting
 * nothing until I accept it (RN-ACC-033).
 */
export function AcceptedShareCard({
  share,
  strip,
  onExport,
}: {
  share: IncomingShareDto;
  strip: 'blue' | 'orange';
  onExport: (notebookId: string) => void;
}) {
  const { t } = useTranslation();
  const client = useQueryClient();
  const trigger = useRef<HTMLButtonElement>(null);
  const [open, setOpen] = useState(false);
  const [leaving, setLeaving] = useState(false);
  const [tagging, setTagging] = useState(false);
  const [notifyOwner, setNotifyOwner] = useState(true);
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState<string | null>(null);

  const modelOnly = share.profile === 'model-reader';
  const notebook: NotebookSummary = {
    id: share.notebookId,
    slug: '',
    name: share.name,
    description: share.description,
    noteCount: share.noteCount ?? 0,
    updatedAt: share.updatedAt ?? share.sharedAt,
    effectiveRole: 'VIEWER',
    // A server from before tags answers none (#601).
    tags: share.tags ?? [],
  };

  async function answerIncrease(accept: boolean): Promise<void> {
    setBusy(true);
    setFailure(null);
    try {
      await answerShareIncrease(share.notebookId, accept);
      await sharesChanged(client);
    } catch (error) {
      setFailure(t(messageKeyOf(error)));
    } finally {
      setBusy(false);
    }
  }

  async function leave(): Promise<void> {
    setBusy(true);
    setFailure(null);
    try {
      await leaveShare(share.notebookId, notifyOwner);
      await sharesChanged(client);
    } catch (error) {
      setFailure(t(messageKeyOf(error)));
      setBusy(false);
    }
  }

  return (
    <NotebookCard
      notebook={notebook}
      // A model reader reaches the model and never the notebook (#355).
      to={modelOnly ? sharedModelAddress(share.notebookId) : undefined}
      strip={leaving ? 'danger' : strip}
      byline={t('sharing.card.sharedAs', {
        owner: share.ownerEmail,
        profile: t(`sharing.profile.${profileKey(share.profile)}`),
      })}
      corner={
        leaving ? null : (
          <div className="notebook-card-corner">
            <OwnershipMark
              ownership="sharedWithMe"
              owner={share.ownerEmail}
              kind={modelOnly ? 'model' : 'notebook'}
            />
            <button
              ref={trigger}
              type="button"
              className="icon-button is-bare notebook-card-more"
              aria-label={t('dashboard.card.more')}
              aria-haspopup="menu"
              aria-expanded={open}
              onClick={() => setOpen((value) => !value)}
            >
              <MoreIcon />
            </button>
            <Menu
              open={open}
              onClose={() => setOpen(false)}
              trigger={trigger}
              label={t('dashboard.card.more')}
              title={share.name}
              className="notebook-card-menu"
            >
              {modelOnly ? null : (
                <>
                  <MenuItem
                    onSelect={() => {
                      setOpen(false);
                      onExport(share.notebookId);
                    }}
                  >
                    {t('dashboard.card.export')}
                  </MenuItem>
                  {/* The person's own tags on it, and its owner's to read (#601). */}
                  <MenuItem
                    onSelect={() => {
                      setOpen(false);
                      setTagging(true);
                    }}
                  >
                    {t('tags.menu')}
                  </MenuItem>
                  <MenuDivider />
                </>
              )}
              <MenuItem
                danger
                onSelect={() => {
                  setOpen(false);
                  setLeaving(true);
                }}
              >
                {t('sharing.card.leave')}
              </MenuItem>
            </Menu>
            {tagging ? (
              <TagsDialog
                open
                onClose={() => setTagging(false)}
                notebook={sharedTagsOf(share)}
                administers={false}
                returnFocus={trigger}
              />
            ) : null}
          </div>
        )
      }
    >
      {leaving ? (
        <div
          className="notebook-card-confirm"
          role="group"
          aria-labelledby={`leave-${share.notebookId}`}
        >
          <h2 id={`leave-${share.notebookId}`}>
            {t('sharing.card.leaveTitle', { name: share.name })}
          </h2>
          <p>{failure ?? t('sharing.card.leaveBody')}</p>
          <label className="share-notify">
            <input
              type="checkbox"
              checked={notifyOwner}
              onChange={(event) => setNotifyOwner(event.target.checked)}
            />
            <span>{t('sharing.card.notifyOwner', { owner: share.ownerEmail })}</span>
          </label>
          <div className="notebook-card-confirm-actions">
            <Button variant="quiet" small disabled={busy} onClick={() => setLeaving(false)}>
              {t('sharing.card.stay')}
            </Button>
            <Button variant="danger" confirming small disabled={busy} onClick={() => void leave()}>
              {t('sharing.card.leaveForGood')}
            </Button>
          </div>
        </div>
      ) : share.pendingProfile ? (
        <div
          className="notebook-card-confirm"
          role="group"
          aria-labelledby={`increase-${share.notebookId}`}
        >
          <h2 id={`increase-${share.notebookId}`}>{share.name}</h2>
          <p>
            {failure ??
              t('sharing.card.increaseOffered', {
                owner: share.ownerEmail,
                profile: t(`sharing.profile.${profileKey(share.pendingProfile)}`),
                current: t(`sharing.profile.${profileKey(share.profile)}`),
              })}
          </p>
          <div className="notebook-card-confirm-actions">
            <Button
              variant="quiet"
              small
              disabled={busy}
              onClick={() => void answerIncrease(false)}
            >
              {t('sharing.reject')}
            </Button>
            <Button
              variant="primary"
              small
              disabled={busy}
              onClick={() => void answerIncrease(true)}
            >
              {t('sharing.accept')}
            </Button>
          </div>
        </div>
      ) : undefined}
    </NotebookCard>
  );
}

/**
 * A notebook shared with me that waits for my answer (#256, RN-ACC-026):
 * disabled, its name and description and whose it is, and nothing opens it
 * until I accept.
 */
export function PendingShareCard({ share }: { share: IncomingShareDto }) {
  const { t } = useTranslation();
  const client = useQueryClient();
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState<string | null>(null);

  async function answer(accept: boolean): Promise<void> {
    setBusy(true);
    setFailure(null);
    try {
      await answerShare(share.notebookId, accept);
      await sharesChanged(client);
    } catch (error) {
      setFailure(t(messageKeyOf(error)));
      setBusy(false);
    }
  }

  return (
    <article
      className="notebook-card is-pending"
      data-strip="blue"
      aria-label={t('sharing.card.pendingLabel', { name: share.name })}
    >
      <div className="notebook-card-pending-body" aria-disabled="true">
        <CardGraphDrawing notebookId={share.notebookId} />
        <div className="notebook-card-text">
          <h2>{share.name}</h2>
          {share.description ? <p>{share.description}</p> : null}
          <p className="notebook-card-byline">
            {t('sharing.card.invitedBy', { owner: share.ownerEmail })}
          </p>
        </div>
      </div>
      <footer>
        <span className="notebook-card-meta">{failure ?? t('sharing.card.waiting')}</span>
        <span className="notebook-card-answer">
          <Button variant="quiet" small disabled={busy} onClick={() => void answer(false)}>
            {t('sharing.reject')}
          </Button>
          <Button variant="primary" small disabled={busy} onClick={() => void answer(true)}>
            {t('sharing.accept')}
          </Button>
        </span>
      </footer>
      <div className="notebook-card-corner">
        <OwnershipMark ownership="sharedWithMe" owner={share.ownerEmail} />
      </div>
    </article>
  );
}
