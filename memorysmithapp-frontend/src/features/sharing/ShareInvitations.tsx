import { useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import type { NotebookInvitationDto } from '@memorysmithapp/contracts';
import { queryKeys } from '../../shared/api/query-keys';
import {
  cancelInvitation,
  listNotebookInvitations,
  resendInvitation,
} from '../../shared/api/source';
import { Button } from '../../shared/components/Button';
import { invitationMessageKey, profileKey, sharesChanged } from './shares';

/** The people a notebook is offered to who have no subscription yet (#741). */
export function useNotebookInvitations(notebookId: string, enabled: boolean) {
  return useQuery({
    queryKey: queryKeys.notebookInvitations(notebookId),
    queryFn: () => listNotebookInvitations(notebookId),
    enabled,
  });
}

/**
 * The question sharing asks about an e-mail with no subscription (RN-SUB-037):
 * whether to invite the person to MemorySmith. Nothing was kept or sent yet.
 */
export function InvitationQuestion({
  email,
  busy,
  onInvite,
  onDecline,
}: {
  email: string;
  busy: boolean;
  onInvite: () => void;
  onDecline: () => void;
}) {
  const { t } = useTranslation();
  return (
    <div className="share-invite" role="alert">
      <p className="share-invite-title">{t('sharing.invite.title', { email })}</p>
      <p>{t('sharing.invite.body')}</p>
      <div className="share-form-actions">
        <Button variant="quiet" onClick={onDecline} disabled={busy}>
          {t('sharing.invite.decline')}
        </Button>
        <Button variant="primary" onClick={onInvite} disabled={busy}>
          {busy ? t('sharing.invite.sending') : t('sharing.invite.confirm')}
        </Button>
      </div>
    </div>
  );
}

/** The lines of those people in the list of the dialog, each sent again or taken back. */
export function InvitationLines({
  notebookId,
  invitations,
  onFailure,
}: {
  notebookId: string;
  invitations: readonly NotebookInvitationDto[];
  onFailure: (message: string | null) => void;
}) {
  const { t, i18n } = useTranslation();
  const client = useQueryClient();
  const [busy, setBusy] = useState(false);
  const [resent, setResent] = useState<string | null>(null);

  async function act(run: () => Promise<void>): Promise<void> {
    setBusy(true);
    setResent(null);
    onFailure(null);
    try {
      await run();
      await sharesChanged(client);
    } catch (error) {
      onFailure(t(invitationMessageKey(error)));
    } finally {
      setBusy(false);
    }
  }

  return (
    <>
      {invitations.map((each) => (
        <li key={each.invitee} className="share-person is-invited">
          <span className="share-person-email">{each.email}</span>
          <span className="state-chip" data-state={each.expired ? 'cancelled' : 'waiting'}>
            {t(each.expired ? 'sharing.invite.expired' : 'sharing.invite.invited')}
          </span>
          <span className="share-person-role">
            {t(`sharing.profile.${profileKey(each.profile)}`)}
          </span>
          <Button
            variant="quiet"
            small
            disabled={busy}
            onClick={() =>
              void act(async () => {
                await resendInvitation(notebookId, each.invitee, i18n.language);
                setResent(each.invitee);
              })
            }
          >
            {t('sharing.invite.again')}
          </Button>
          <Button
            variant="quiet"
            small
            disabled={busy}
            onClick={() => void act(() => cancelInvitation(notebookId, each.invitee))}
          >
            {t(each.expired ? 'sharing.dialog.remove' : 'sharing.invite.cancel')}
          </Button>
          {resent === each.invitee ? (
            <span className="share-person-pending" role="status">
              {t('sharing.invite.sentAgain')}
            </span>
          ) : null}
        </li>
      ))}
    </>
  );
}
