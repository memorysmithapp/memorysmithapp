import { useEffect, useState } from 'react';
import { useLocation, useNavigate } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import { readShareLinkFragment, type ShareLinkRequest } from '@memorysmithapp/contracts';
import { Modal } from '../../shared/components/Modal';
import { ShareDialog } from './ShareDialog';

/**
 * The share an assistant prepared (#747, RN-ACC-052): a notebook opened by its
 * link opens the share dialog filled in, for the person to read and confirm.
 * The link never shares: only the button of the dialog does, as always.
 *
 * What the link asked leaves the address as soon as it is read, so a reload,
 * the way back or a copied address does not ask again.
 */
export function AskedShare({
  notebook,
  owner,
}: {
  notebook: { id: string; name: string };
  /** Only the owner of the subscription shares (RN-ACC-031). */
  owner: boolean;
}) {
  const { t } = useTranslation();
  const { pathname, search, hash, state, key } = useLocation();
  const navigate = useNavigate();
  const [asked, setAsked] = useState<(ShareLinkRequest & { at: string; of: string }) | null>(null);

  // Another notebook opened meanwhile is not the one the link named, and coming
  // back to that one does not ask again.
  useEffect(() => {
    setAsked((held) => (held && held.of !== notebook.id ? null : held));
  }, [notebook.id]);

  useEffect(() => {
    const read = readShareLinkFragment(hash);
    if (!read) return;
    setAsked({ ...read, at: key, of: notebook.id });
    void navigate({ pathname, search, hash: '' }, { replace: true, state });
  }, [hash, key, navigate, notebook.id, pathname, search, state]);

  if (!asked || asked.of !== notebook.id) return null;
  const close = () => setAsked(null);
  return owner ? (
    <ShareDialog
      key={asked.at}
      notebook={notebook}
      open
      asked={{ email: asked.email, profile: asked.access }}
      onClose={close}
    />
  ) : (
    <Modal open title={t('sharing.dialog.title')} subtitle={notebook.name} onClose={close}>
      <p>{t('sharing.asked.notOwner')}</p>
    </Modal>
  );
}
