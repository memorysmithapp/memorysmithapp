import { useQuery } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import type { MemberInvitationDto } from '@memorysmithapp/contracts';
import { messageKeyOf } from '../../shared/api/error-mapper';
import { queryKeys } from '../../shared/api/query-keys';
import { listOwnInvitations } from '../../shared/api/source';
import { useDocumentTitle } from '../../shared/components/document-title';
import { PageHeading } from '../../shared/components/PageHeading';
import { RowsSkeleton } from '../../shared/components/skeletons';
import { formatDay } from '../dashboard/NotebookCard';
import { intlLocale } from '../../i18n';

/** The colour of each outcome, in the vocabulary the chips already speak. */
const STATE: Record<MemberInvitationDto['outcome'], string> = {
  waiting: 'waiting',
  joined: 'ready',
  expired: 'cancelled',
  canceled: 'cancelled',
};

/**
 * Who this person invited to MemorySmith by sharing a notebook, and what
 * became of each invitation (#741, RN-SUB-039). It outlives the notebook.
 */
export function InvitationsPage() {
  const { t, i18n } = useTranslation();
  useDocumentTitle(t('invitations.title'));
  const query = useQuery({ queryKey: queryKeys.ownInvitations(), queryFn: listOwnInvitations });
  const day = (at: string) => formatDay(at, intlLocale(i18n.language));

  return (
    <section className="page members-page">
      <PageHeading
        title={t('invitations.title')}
        count={query.data?.length}
        help={{ page: 'invitations', text: t('invitations.help') }}
      />
      {query.isError ? (
        <p className="status" role="alert">
          {t(messageKeyOf(query.error))}
        </p>
      ) : !query.data ? (
        <RowsSkeleton />
      ) : query.data.length === 0 ? (
        <p className="hint">{t('invitations.empty')}</p>
      ) : (
        <div className="folder-notes">
          <div className="tables-grid-scroll">
            <table
              className="tables-grid folder-notes-table members-list"
              aria-label={t('invitations.title')}
            >
              <thead>
                <tr>
                  <th scope="col">{t('invitations.columns.email')}</th>
                  <th scope="col">{t('invitations.columns.notebook')}</th>
                  <th scope="col">{t('invitations.columns.invited')}</th>
                  <th scope="col">{t('invitations.columns.outcome')}</th>
                </tr>
              </thead>
              <tbody>
                {query.data.map((each) => (
                  <tr key={each.invitationId}>
                    <td data-label={t('invitations.columns.email')}>
                      {each.email ?? t('invitations.erased')}
                    </td>
                    <td data-label={t('invitations.columns.notebook')}>{each.notebookName}</td>
                    <td data-label={t('invitations.columns.invited')}>{day(each.invitedAt)}</td>
                    <td data-label={t('invitations.columns.outcome')}>
                      <span className="state-chip" data-state={STATE[each.outcome]}>
                        {each.joinedAt
                          ? t('invitations.joinedOn', { day: day(each.joinedAt) })
                          : t(`invitations.outcome.${each.outcome}`)}
                      </span>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}
    </section>
  );
}
