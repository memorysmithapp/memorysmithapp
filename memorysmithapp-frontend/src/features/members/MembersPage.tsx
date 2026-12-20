import { useTranslation } from 'react-i18next';
import { intlLocale } from '../../i18n/intl-locale';
import { messageKeyOf } from '../../shared/api/error-mapper';
import { queryState } from '../../shared/api/query-state';
import { useLiveSession } from '../../shared/auth/session';
import { Avatar } from '../../shared/components/Avatar';
import { useDocumentTitle } from '../../shared/components/document-title';
import { PageHeading } from '../../shared/components/PageHeading';
import { RowsSkeleton } from '../../shared/components/skeletons';
import { memberName, sortedMembers, useEnterpriseMembers } from './members';

/**
 * The members of the organization, to a member of its enterprise subscription
 * (#707, RN-ACC-050): each one's face, name and e-mail, drawn as every list of
 * the product is (#647). Nothing of their notebooks, activity or usage: what
 * a member shares is shared through a share, and nowhere else.
 */
export function MembersPage() {
  const { t, i18n } = useTranslation();
  useDocumentTitle(t('members.title'));
  const self = useLiveSession((s) => s.session?.userId);
  const query = useEnterpriseMembers(true);
  const state = queryState(query);
  const members = query.data ? sortedMembers(query.data, intlLocale(i18n.language)) : undefined;

  return (
    <section className="page members-page">
      <PageHeading
        title={t('members.title')}
        count={members?.length}
        help={{ page: 'members', text: t('members.help') }}
      />
      {state === 'error' ? (
        <p className="status" role="alert">
          {t(messageKeyOf(query.error))}
        </p>
      ) : state === 'pending' || !members ? (
        <RowsSkeleton />
      ) : members.length === 0 ? (
        <p className="hint">{t('members.empty')}</p>
      ) : (
        <div className="folder-notes">
          <div className="tables-grid-scroll">
            <table
              className="tables-grid folder-notes-table members-list"
              aria-label={t('members.title')}
            >
              <thead>
                <tr>
                  <th scope="col">{t('members.columns.name')}</th>
                  <th scope="col">{t('members.columns.email')}</th>
                </tr>
              </thead>
              <tbody>
                {members.map((member) => (
                  <tr key={member.userId} className="member-row">
                    <td data-label={t('members.columns.name')} className="member-name">
                      <Avatar
                        email={member.email}
                        size={28}
                        source={member.avatarSource}
                        picture={member.picture}
                        name={member.name}
                      />
                      <span>{memberName(member)}</span>
                      {member.userId === self ? (
                        <span className="chip">{t('members.you')}</span>
                      ) : null}
                    </td>
                    <td data-label={t('members.columns.email')} className="member-email">
                      {member.email}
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
