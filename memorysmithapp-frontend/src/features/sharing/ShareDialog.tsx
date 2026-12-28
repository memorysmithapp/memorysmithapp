import { useState, type FormEvent } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import type { OutgoingShareDto, ShareProfileDto } from '@memorysmithapp/contracts';
import { queryKeys } from '../../shared/api/query-keys';
import { communityOn } from '../../shared/config/runtime-config';
import {
  changeShareProfile,
  getModel,
  listNotebookShares,
  revokeShare,
  shareNotebook,
} from '../../shared/api/source';
import { Modal } from '../../shared/components/Modal';
import { Segmented } from '../../shared/components/Segmented';
import {
  invitationMessageKey,
  invitationRefusalOf,
  profileKey,
  profilesFor,
  sharesChanged,
} from './shares';
import { InvitationLines, InvitationQuestion, useNotebookInvitations } from './ShareInvitations';
import { RowsSkeleton } from '../../shared/components/skeletons';
import { Button } from '../../shared/components/Button';
import { SelectMenu } from '../../shared/components/SelectMenu';
import { useLiveSession } from '../../shared/auth/session';
import { PersonField } from './PersonField';

/**
 * Sharing a notebook with a person who holds another subscription (#256,
 * RN-ACC-031), or with another member of the organization (#707): the e-mail
 * of their account, picked from the members where there are any, and the
 * profile of the share, and below them who it is already shared with, where
 * each one stands, what each one may do, and the way to change it or take it
 * back (RN-ACC-033).
 *
 * After sharing the dialog says the same thing whatever the e-mail was,
 * because the product does (RN-ACC-025). In the open edition an e-mail with
 * no subscription is said to have none, and the person asked whether to invite
 * it (#741, RN-SUB-037).
 */
export function ShareDialog({
  notebook,
  open,
  asked,
  onClose,
}: {
  notebook: { id: string; name: string };
  open: boolean;
  /** What a link filled in, which the person reads and confirms (#747). */
  asked?: { email: string; profile: ShareProfileDto };
  onClose: () => void;
}) {
  const { t, i18n } = useTranslation();
  const client = useQueryClient();
  const [email, setEmail] = useState(asked?.email ?? '');
  const [profile, setProfile] = useState<ShareProfileDto>(asked?.profile ?? 'reader');
  const [busy, setBusy] = useState(false);
  const [sent, setSent] = useState<{ email: string; invited: boolean } | null>(null);
  /** Whether anything was shared here, after which no notice says otherwise (#747). */
  const [done, setDone] = useState(false);
  /** The e-mail the dialog asks whether to invite, which has no subscription (#741). */
  const [asking, setAsking] = useState<string | null>(null);
  const [failure, setFailure] = useState<string | null>(null);
  // A member of the enterprise subscription picks whom to share with from the
  // members of the organization, or types an e-mail as anybody does (#707).
  const session = useLiveSession((s) => s.session);
  const inEnterprise = session?.inEnterprise ?? false;
  const invites = session?.edition === 'open';
  const invitations = useNotebookInvitations(notebook.id, open && invites);
  const shares = useQuery({
    queryKey: queryKeys.notebookShares(notebook.id),
    queryFn: () => listNotebookShares(notebook.id),
    enabled: open,
  });
  // A notebook declared as a model is also shared as a model reader, and
  // sharing it distributes it under CC0 1.0, accepted once (#355, #357).
  const model = useQuery({
    queryKey: queryKeys.model(notebook.id),
    queryFn: () => getModel(notebook.id),
    enabled: open,
  });
  const isModel = Boolean(model.data);
  const licenceNeeded = model.data?.licence === null;
  const [licenceAccepted, setLicenceAccepted] = useState(false);
  const profiles = profilesFor(isModel);
  const blocked = licenceNeeded && !licenceAccepted;
  async function changed(): Promise<void> {
    await sharesChanged(client);
    if (isModel) await client.invalidateQueries({ queryKey: queryKeys.model(notebook.id) });
  }

  async function send(address: string, invite: boolean): Promise<void> {
    setBusy(true);
    setFailure(null);
    try {
      await shareNotebook(
        notebook.id,
        address,
        profile,
        licenceAccepted,
        ...(invite ? [i18n.language] : []),
      );
      setSent({ email: address, invited: invite });
      setDone(true);
      setAsking(null);
      setEmail('');
      await changed();
    } catch (error) {
      const asks = !invite && invitationRefusalOf(error) === 'NO_SUBSCRIPTION';
      setAsking(asks ? address : null);
      if (!asks) setFailure(t(invitationMessageKey(error)));
    } finally {
      setBusy(false);
    }
  }

  async function submit(event: FormEvent): Promise<void> {
    event.preventDefault();
    const address = email.trim();
    if (address) await send(address, false);
  }

  async function change(share: OutgoingShareDto, to: ShareProfileDto): Promise<void> {
    setFailure(null);
    try {
      await changeShareProfile(notebook.id, share.granteeUserId, to, licenceAccepted);
      await changed();
    } catch (error) {
      setFailure(t(invitationMessageKey(error)));
    }
  }

  async function revoke(share: OutgoingShareDto): Promise<void> {
    setFailure(null);
    try {
      await revokeShare(notebook.id, share.granteeUserId);
      await sharesChanged(client);
    } catch (error) {
      setFailure(t(invitationMessageKey(error)));
    }
  }

  const listed = shares.data ?? [];
  const invited = invitations.data ?? [];

  return (
    <Modal
      open={open}
      title={t('sharing.dialog.title')}
      subtitle={notebook.name}
      onClose={onClose}
      className="share-dialog"
    >
      <form className="share-form" onSubmit={(event) => void submit(event)}>
        {asked && !done ? (
          <div className="callout-warning">
            <p>{t('sharing.asked.check')}</p>
            {/* Whole and in the text: the field shows only the start of a long one. */}
            <p className="share-asked">
              <bdi>{email.trim()}</bdi>
              {` — ${t(`sharing.profile.${profileKey(profile)}`)}`}
            </p>
          </div>
        ) : null}
        <PersonField
          value={email}
          onChange={(next) => {
            setEmail(next);
            setSent(null);
            setAsking(null);
          }}
          searchMembers={open && inEnterprise}
          self={session?.userId}
        />
        <div className="field">
          <span className="field-label">{t('sharing.dialog.access')}</span>
          <Segmented
            label={t('sharing.dialog.access')}
            value={profile}
            onChange={setProfile}
            describedBy="share-profile-hint"
            options={profiles.map((each) => ({
              value: each,
              label: t(`sharing.profile.${profileKey(each)}`),
            }))}
          />
          <span id="share-profile-hint" className="field-hint">
            {t(`sharing.profileHint.${profileKey(profile)}`)}
          </span>
        </div>
        {isModel ? (
          <div className="share-licence">
            {/* The licence is the same; the community it names is not there. */}
            <p className="callout-warning">
              {communityOn() ? t('sharing.dialog.licence') : t('sharing.dialog.licenceNoCommunity')}
            </p>
            {licenceNeeded ? (
              <label className="parameter-required">
                <input
                  type="checkbox"
                  checked={licenceAccepted}
                  onChange={(event) => setLicenceAccepted(event.target.checked)}
                />
                {t('sharing.dialog.acceptLicence')}
              </label>
            ) : null}
          </div>
        ) : null}
        {asking ? (
          <InvitationQuestion
            email={asking}
            busy={busy}
            onInvite={() => void send(asking, true)}
            onDecline={() => setAsking(null)}
          />
        ) : (
          <div className="share-form-actions">
            <Button type="submit" variant="primary" disabled={busy || !email.trim() || blocked}>
              {busy ? t('sharing.dialog.sharing') : t('sharing.dialog.share')}
            </Button>
          </div>
        )}
        {sent ? (
          <p className="share-sent" role="status">
            {t(
              sent.invited
                ? 'sharing.invite.sent'
                : invites
                  ? 'sharing.invite.shared'
                  : 'sharing.dialog.sent',
              { email: sent.email },
            )}
          </p>
        ) : null}
        {failure ? (
          <p className="share-failure" role="alert">
            {failure}
          </p>
        ) : null}
      </form>

      <section className="share-people" aria-labelledby="share-people-heading">
        <h3 id="share-people-heading">{t('sharing.dialog.people')}</h3>
        <p className="hint">{t('sharing.dialog.changeExplained')}</p>
        {shares.isPending ? (
          <RowsSkeleton rows={2} />
        ) : listed.length + invited.length === 0 ? (
          <p className="hint">{t('sharing.dialog.nobody')}</p>
        ) : (
          <ul>
            {listed.map((share) => (
              <li key={share.granteeUserId} className="share-person">
                <span className="share-person-email">{share.granteeEmail}</span>
                <span className="state-chip" data-state={stateOf(share.state)}>
                  {t(`sharing.state.${share.state}`)}
                </span>
                {share.state === 'pending' || share.state === 'accepted' ? (
                  <SelectMenu<ShareProfileDto>
                    className="share-person-profile"
                    label={t('sharing.dialog.profileOf', { email: share.granteeEmail })}
                    value={share.pendingProfile ?? share.profile}
                    onChange={(next) => void change(share, next)}
                    options={profiles.map((each) => ({
                      value: each,
                      label: t(`sharing.profile.${profileKey(each)}`),
                    }))}
                  />
                ) : null}
                {share.pendingProfile ? (
                  <span className="share-person-pending">
                    {t('sharing.dialog.increasePending', {
                      profile: t(`sharing.profile.${profileKey(share.profile)}`),
                    })}
                  </span>
                ) : null}
                <Button variant="quiet" small onClick={() => void revoke(share)}>
                  {share.state === 'pending' || share.state === 'accepted'
                    ? t('sharing.dialog.revoke')
                    : t('sharing.dialog.remove')}
                </Button>
              </li>
            ))}
            <InvitationLines
              notebookId={notebook.id}
              invitations={invited}
              onFailure={setFailure}
            />
          </ul>
        )}
      </section>
    </Modal>
  );
}

/** The colour of the dot of each state, in the vocabulary the chips already speak. */
function stateOf(state: OutgoingShareDto['state']): string {
  switch (state) {
    case 'accepted':
      return 'ready';
    case 'pending':
      return 'waiting';
    case 'rejected':
      return 'failed';
    case 'left':
      return 'cancelled';
  }
}
