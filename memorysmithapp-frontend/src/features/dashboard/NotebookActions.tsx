import { useRef, useState, type ReactNode } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { Trans, useTranslation } from 'react-i18next';
import { deleteNotebook } from '../../shared/api/source';
import { messageKeyOf } from '../../shared/api/error-mapper';
import { queryKeys } from '../../shared/api/query-keys';
import { Menu, MenuDivider, MenuItem } from '../../shared/components/Menu';
import { MoreIcon } from '../../shared/components/icons';
import type { NotebookSummary } from '../../shared/types/api';
import { NotebookCard } from './NotebookCard';
import { OwnershipMark } from '../sharing/OwnershipMark';
import { ShareDialog } from '../sharing/ShareDialog';
import { isOpenUpload, useTransfers } from '../portability/transfers';
import { Button } from '../../shared/components/Button';
import { TagsDialog } from '../tags/TagsDialog';
import { useInFree } from '../free/read-only';

type Phase = 'idle' | 'confirming' | 'deleting' | 'failed';

/**
 * A notebook card with what can be done to the notebook from it (#199): export
 * it, and — for its owner — share and delete it; the card of a model is the
 * card of a notebook too, and carries the same (#418). Both sit behind a `⋯` in the corner, so
 * the rest of the card still only opens the notebook.
 *
 * Deleting is definitive (RN-KNW-033), and it asks on the card itself, in the
 * pattern the product already uses for Guidance, Templates and exports: the
 * sentence of the consequence, "Manter" and "Apagar de vez", no browser dialog
 * and no name to type. Who sees the item is the role the API answered for
 * that notebook; the API refuses anybody else whatever a screen shows.
 */
export function NotebookActions({
  notebook,
  strip,
  onExport,
  sharedByMe = false,
  kind = 'notebook',
  renderCard,
}: {
  notebook: NotebookSummary;
  strip: 'blue' | 'orange';
  onExport: (notebookId: string) => void;
  /** Whether its owner shared it with somebody, which its mark says (#256). */
  sharedByMe?: boolean;
  /** What the card is, which its mark explains: a notebook, or a model (#418). */
  kind?: 'notebook' | 'model';
  /** The card it is drawn on, where it is not the notebook's: a model's (#418). */
  renderCard?: (parts: CardParts) => ReactNode;
}) {
  const { t } = useTranslation();
  const client = useQueryClient();
  const trigger = useRef<HTMLButtonElement>(null);
  const [open, setOpen] = useState(false);
  const [phase, setPhase] = useState<Phase>('idle');
  const [messageKey, setMessageKey] = useState('errors.unexpected');
  const [sharing, setSharing] = useState(false);
  const [tagging, setTagging] = useState(false);
  const owner = notebook.effectiveRole === 'OWNER';
  // The free subscription keeps no export and no tag of the person's (#705).
  const inFree = useInFree();
  /**
   * The uploads an agent has open for this notebook outlive it, and the
   * deletion says so where it is confirmed, as it says an export stays
   * (RN-PRT-021, RN-PRT-029). The list is read only once somebody asks.
   */
  const transfers = useTransfers(phase !== 'idle');
  const openUploads = (transfers.data?.transfers ?? []).filter(
    (transfer) => isOpenUpload(transfer) && transfer.notebookId === notebook.id,
  ).length;
  const keptExports = (transfers.data?.transfers ?? []).filter(
    (transfer) =>
      transfer.kind === 'export' &&
      transfer.status === 'ready' &&
      transfer.notebookId === notebook.id,
  ).length;

  function exportIt() {
    setOpen(false);
    onExport(notebook.id);
  }

  async function confirmed(): Promise<void> {
    setPhase('deleting');
    try {
      await deleteNotebook(notebook.id);
      // The card leaves the row, and the space says what is still held until
      // the purge ends: both read again.
      await client.invalidateQueries({ queryKey: queryKeys.notebooks() });
      // A model is a notebook, and its card leaves the models too (#418).
      void client.invalidateQueries({ queryKey: queryKeys.models() });
      void client.invalidateQueries({ queryKey: queryKeys.subscriptionUsage() });
    } catch (error) {
      setMessageKey(messageKeyOf(error));
      setPhase('failed');
    }
  }

  const asking = phase !== 'idle';

  return (
    <CardFrame
      render={renderCard}
      notebook={notebook}
      strip={asking ? 'danger' : strip}
      corner={
        asking ? null : (
          <div className="notebook-card-corner">
            <OwnershipMark ownership={sharedByMe ? 'sharedByMe' : 'own'} kind={kind} />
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
              title={notebook.name}
              className="notebook-card-menu"
            >
              {inFree ? null : (
                <MenuItem onSelect={exportIt}>{t('dashboard.card.export')}</MenuItem>
              )}
              {/* Its tags, and the person's own on it (#601). */}
              {inFree ? null : (
                <MenuItem
                  onSelect={() => {
                    setOpen(false);
                    setTagging(true);
                  }}
                >
                  {t('tags.menu')}
                </MenuItem>
              )}
              {/* Only the owner of the subscription shares (RN-ACC-024). */}
              {owner ? (
                <MenuItem
                  onSelect={() => {
                    setOpen(false);
                    setSharing(true);
                  }}
                >
                  {t('sharing.card.share')}
                </MenuItem>
              ) : null}
              {owner ? (
                <>
                  <MenuDivider />
                  <MenuItem
                    danger
                    onSelect={() => {
                      setOpen(false);
                      setPhase('confirming');
                    }}
                  >
                    {t('dashboard.card.delete')}
                  </MenuItem>
                </>
              ) : null}
            </Menu>
            {tagging ? (
              <TagsDialog
                open
                onClose={() => setTagging(false)}
                notebook={notebook}
                // Its own tags are written by whoever administers it (RN-KNW-111).
                administers={owner}
                returnFocus={trigger}
              />
            ) : null}
            {owner ? (
              <ShareDialog
                notebook={{ id: notebook.id, name: notebook.name }}
                open={sharing}
                onClose={() => setSharing(false)}
              />
            ) : null}
          </div>
        )
      }
    >
      {asking ? (
        <div
          className="notebook-card-confirm"
          role="group"
          aria-labelledby={`delete-${notebook.id}`}
        >
          <h2 id={`delete-${notebook.id}`}>
            {t('dashboard.card.confirmTitle', { name: notebook.name })}
          </h2>
          <p>
            {phase === 'failed' ? (
              t(messageKey)
            ) : (
              <Trans
                i18nKey="dashboard.card.confirmBody"
                components={{
                  b: <strong />,
                  export: <button type="button" className="link-button" onClick={exportIt} />,
                }}
              />
            )}
            {phase !== 'failed' && keptExports > 0 ? (
              <> {t('dashboard.card.confirmExports', { count: keptExports })}</>
            ) : null}
            {phase !== 'failed' && openUploads > 0 ? (
              <> {t('dashboard.card.confirmUploads', { count: openUploads })}</>
            ) : null}
          </p>
          <div className="notebook-card-confirm-actions">
            <Button
              variant="quiet"
              small
              disabled={phase === 'deleting'}
              onClick={() => setPhase('idle')}
            >
              {t('dashboard.card.keep')}
            </Button>
            <Button
              variant="danger"
              confirming
              small
              disabled={phase === 'deleting'}
              onClick={() => void confirmed()}
            >
              {phase === 'deleting'
                ? t('dashboard.card.deleting')
                : t('dashboard.card.deleteForGood')}
            </Button>
          </div>
        </div>
      ) : undefined}
    </CardFrame>
  );
}

/** What a card is drawn with: its strip, its corner, and what replaces its body. */
export interface CardParts {
  strip: 'blue' | 'orange' | 'danger';
  corner: ReactNode;
  children: ReactNode;
}

/** The notebook's card, or the one the caller draws (#418). */
function CardFrame({
  render,
  notebook,
  strip,
  corner,
  children,
}: CardParts & { render?: (parts: CardParts) => ReactNode; notebook: NotebookSummary }) {
  if (render) return <>{render({ strip, corner, children })}</>;
  return (
    <NotebookCard notebook={notebook} strip={strip} corner={corner}>
      {children}
    </NotebookCard>
  );
}
