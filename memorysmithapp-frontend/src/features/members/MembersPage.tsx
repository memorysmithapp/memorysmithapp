import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { messageKeyOf } from '../../shared/api/error-mapper';
import { useLiveSession } from '../../shared/auth/session';
import { Avatar } from '../../shared/components/Avatar';
import { useDocumentTitle } from '../../shared/components/document-title';
import { SearchIcon } from '../../shared/components/icons';
import { ListPager } from '../../shared/components/ListPager';
import { PageHeading } from '../../shared/components/PageHeading';
import { RowsSkeleton } from '../../shared/components/skeletons';
import {
  faceProps,
  MEMBERS_PAGE,
  memberName,
  searchOf,
  useMemberFaces,
  useMemberPages,
} from './members';

/**
 * The members of the organization, to a member of its enterprise subscription
 * (#707, RN-ACC-050): each one's face, name and e-mail, drawn as every list of
 * the product is (#647). Nothing of their notebooks, activity or usage: what
 * a member shares is shared through a share, and nowhere else.
 *
 * The server reads them fifty at a time in the order of their names, and
 * searches them from two letters typed; the faces of a page arrive apart
 * (#738), the initials drawn until then.
 */
export function MembersPage() {
  const { t } = useTranslation();
  useDocumentTitle(t('members.title'));
  const self = useLiveSession((s) => s.session?.userId);
  const [typed, setTyped] = useState('');
  const query = useMemberPages(typed);
  const searched = searchOf(typed);

  // The page shown, kept with the search it pages: another search starts again
  // from the first.
  const [paged, setPaged] = useState({ search: searched, page: 1 });
  const loaded = query.data?.pages.length ?? 0;
  const page = Math.max(1, Math.min(paged.search === searched ? paged.page : 1, loaded));
  const pages = loaded + (query.hasNextPage ? 1 : 0);
  const members = query.data?.pages[page - 1]?.members;
  const faces = useMemberFaces(members ?? []);
  const turn = (next: number) => {
    if (next > loaded && query.hasNextPage) void query.fetchNextPage();
    setPaged({ search: searched, page: next });
  };
  // The count is known only once every member was read.
  const complete = query.data && !query.hasNextPage && searched === null;
  const count = complete
    ? query.data.pages.reduce((sum, at) => sum + at.members.length, 0)
    : undefined;

  return (
    <section className="page members-page">
      <PageHeading
        title={t('members.title')}
        count={count}
        help={{ page: 'members', text: t('members.help') }}
      />
      <div className="search-box members-search">
        <SearchIcon className="search-box-icon" width={15} height={15} />
        <input
          type="search"
          aria-label={t('members.search')}
          placeholder={t('members.search')}
          value={typed}
          onChange={(event) => setTyped(event.target.value)}
        />
      </div>
      {query.isError ? (
        <p className="status" role="alert">
          {t(messageKeyOf(query.error))}
        </p>
      ) : !members ? (
        <RowsSkeleton />
      ) : members.length === 0 ? (
        <p className="hint">{searched === null ? t('members.empty') : t('members.noMatch')}</p>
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
                        source={faceProps(member, faces).avatarSource}
                        picture={faceProps(member, faces).picture}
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
          <ListPager
            page={page}
            pages={pages}
            total={null}
            size={MEMBERS_PAGE}
            shown={members.length}
            onPage={turn}
            holdNext={query.isFetchingNextPage}
          />
        </div>
      )}
    </section>
  );
}
