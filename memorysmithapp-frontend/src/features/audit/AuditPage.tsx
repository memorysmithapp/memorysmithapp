import { useMemo, useState, type FormEvent } from 'react';
import { useInfiniteQuery } from '@tanstack/react-query';
import { Trans, useTranslation } from 'react-i18next';
import { Link, useSearchParams } from 'react-router-dom';
import {
  writeTimelineWho,
  type TimelineLineDto,
  type TimelineNotebookDto,
} from '@memorysmithapp/contracts';
import { intlLocale } from '../../i18n/intl-locale';
import { getAuditTimeline } from '../../shared/api/source';
import { queryKeys } from '../../shared/api/query-keys';
import { notebookAddress } from '../../shared/api/note-address';
import { useDocumentTitle } from '../../shared/components/document-title';
import { PageHeading } from '../../shared/components/PageHeading';
import { Button } from '../../shared/components/Button';
import { LIST_PAGE, ListPager } from '../../shared/components/ListPager';
import { ChipSelect } from '../../shared/components/ChipSelect';
import { CloseIcon } from '../../shared/components/icons';
import { SelectMenu } from '../../shared/components/SelectMenu';
import { RowsSkeleton } from '../../shared/components/skeletons';
import {
  cursorParamOf,
  deletedSubjects,
  filtersOf,
  isFiltered,
  isOperatorLine,
  KIND_GROUP_IDS,
  nameOf,
  noFilters,
  paramsOf,
  reasonOf,
  serverQueryOf,
  subjectAddress,
  type AuditFilters,
  type KindGroup,
} from './audit';
import { ConnectionsDialog } from './ConnectionsDialog';

/**
 * The Audit page (#602, RN-AUD-016 to RN-AUD-019): one timeline of what
 * happened across the notebooks the person reaches — the changes of the
 * trail, the Work sessions of the connector and the reads of the agents —
 * newest first, filtered from the address so a view can be shared.
 */
export function AuditPage() {
  const { t } = useTranslation();
  useDocumentTitle(t('nav.audit'));
  const [params, setParams] = useSearchParams();
  const filters = useMemo(() => filtersOf(params), [params]);
  const query = serverQueryOf(filters);
  // Twenty lines a page, as every list of the product (#647): the server reads
  // one page at a time and says whether there is a next, never how many.
  const asked = `${query}${query ? '&' : ''}limit=${LIST_PAGE}`;
  const timeline = useInfiniteQuery({
    queryKey: queryKeys.auditTimeline(asked),
    queryFn: ({ pageParam }) =>
      getAuditTimeline(
        pageParam ? `${asked}&${cursorParamOf(filters)}=${encodeURIComponent(pageParam)}` : asked,
      ),
    initialPageParam: '',
    getNextPageParam: (last) => last.next ?? undefined,
  });
  // Every line read so far: what the form offers to narrow by, and which
  // items a later line deleted.
  const lines = useMemo(
    () => timeline.data?.pages.flatMap((page) => page.lines) ?? [],
    [timeline.data],
  );
  const notebooks = timeline.data?.pages[0]?.notebooks ?? [];
  const apply = (next: AuditFilters) => setParams(paramsOf(next));
  // The page shown, kept with the query it pages: another filter or order
  // starts again from the first.
  const [paged, setPaged] = useState({ query: asked, page: 1 });
  const loaded = timeline.data?.pages.length ?? 0;
  const page = Math.max(1, Math.min(paged.query === asked ? paged.page : 1, loaded));
  const pages = loaded + (timeline.hasNextPage ? 1 : 0);
  const rows = timeline.data?.pages[page - 1]?.lines ?? [];
  const turn = (next: number) => {
    if (next > loaded && timeline.hasNextPage) void timeline.fetchNextPage();
    setPaged({ query: asked, page: next });
  };
  // The assistants connected to the account, disconnected from here (#695).
  const [connections, setConnections] = useState(false);

  return (
    <section className="page audit-page">
      <PageHeading
        title={t('nav.audit')}
        help={{ page: 'audit', text: t('audit.help') }}
        action={
          <Button variant="quiet" onClick={() => setConnections(true)}>
            {t('connections.open')}
          </Button>
        }
      />
      <ConnectionsDialog open={connections} onClose={() => setConnections(false)} />
      <AuditFilterForm
        key={params.toString()}
        filters={filters}
        notebooks={notebooks}
        lines={lines}
        onApply={apply}
      />
      {timeline.isPending ? (
        <RowsSkeleton />
      ) : timeline.isError ? (
        <p className="status" role="alert">
          {t('audit.failed')}
        </p>
      ) : lines.length === 0 ? (
        <p className="hint">{isFiltered(filters) ? t('audit.noMatch') : t('audit.none')}</p>
      ) : (
        <>
          <AuditLines
            lines={rows}
            read={lines}
            notebooks={notebooks}
            onSession={(session) => apply({ ...filters, session })}
            onProfile={(profile) => apply({ ...filters, profile })}
          />
          <ListPager
            page={page}
            pages={pages}
            total={null}
            shown={rows.length}
            onPage={turn}
            holdNext={timeline.isFetchingNextPage}
          />
        </>
      )}
    </section>
  );
}

/**
 * The lines of a page, drawn as every list of the product is, the table of a
 * folder's list (#647): the notebook, when, what happened and what it is
 * about, and who; on a phone each line stacks its cells under their labels.
 */
function AuditLines({
  lines,
  read,
  notebooks,
  onSession,
  onProfile,
}: {
  lines: readonly TimelineLineDto[];
  /** Every line read so far, which says what a later line deleted. */
  read: readonly TimelineLineDto[];
  notebooks: readonly TimelineNotebookDto[];
  onSession: (session: string) => void;
  onProfile: (profile: string) => void;
}) {
  const { t, i18n } = useTranslation();
  // Short, with its time, as a history says when (#437).
  const when = new Intl.DateTimeFormat(intlLocale(i18n.language), {
    dateStyle: 'short',
    timeStyle: 'short',
  });
  const byId = new Map(notebooks.map((notebook) => [notebook.notebookId, notebook]));
  const deleted = deletedSubjects(read);
  return (
    <div className="folder-notes audit-table">
      <div className="tables-grid-scroll">
        <table className="tables-grid folder-notes-table audit-lines" aria-label={t('audit.lines')}>
          <thead>
            <tr>
              <th scope="col">{t('audit.columns.notebook')}</th>
              <th scope="col">{t('audit.columns.when')}</th>
              <th scope="col">{t('audit.columns.what')}</th>
              <th scope="col">{t('audit.columns.who')}</th>
            </tr>
          </thead>
          <tbody>
            {lines.map((line) => {
              const notebook = byId.get(line.notebookId);
              const gone = notebook?.deleted ?? false;
              const subject = subjectAddress(line, { notebook: gone, deleted });
              const name = nameOf(line);
              const reason = reasonOf(line);
              const person = line.you ? t('noteAuthor.you') : t('noteAuthor.person');
              return (
                <tr key={line.id} className="audit-line">
                  <td data-label={t('audit.columns.notebook')} className="audit-line-where">
                    {line.notebookId === '' ? (
                      // A line of the account itself, in no notebook (#695).
                      <span>{t('audit.account')}</span>
                    ) : notebook && !gone ? (
                      <Link to={notebookAddress(line.notebookId)}>{notebook.name}</Link>
                    ) : (
                      <span>
                        {notebook?.name ?? line.notebookId}
                        {gone ? ` ${t('audit.deletedNotebook')}` : ''}
                      </span>
                    )}
                  </td>
                  <td data-label={t('audit.columns.when')} className="audit-line-when">
                    <time dateTime={line.at}>{when.format(new Date(line.at))}</time>
                  </td>
                  <td data-label={t('audit.columns.what')} className="audit-line-what">
                    <strong>{kindLabel(line.kind, t, line.detail)}</strong>
                    {name ? (
                      <> {subject ? <Link to={subject}>{name}</Link> : <span>{name}</span>}</>
                    ) : subject && line.subject !== 'NOTEBOOK' ? (
                      <>
                        {' '}
                        <Link to={subject}>{t('audit.open')}</Link>
                      </>
                    ) : null}
                    {reason ? (
                      // Why the operator of the installation withdrew a model (RN-PRT-100).
                      <span className="audit-line-reason"> {t('audit.reason', { reason })}</span>
                    ) : null}
                  </td>
                  <td
                    data-label={t('audit.columns.who')}
                    className={line.agent ? 'audit-line-who is-agent' : 'audit-line-who'}
                  >
                    {isOperatorLine(line) ? (
                      // The operator acts for the installation, and is named as such (RN-PRT-100).
                      t('audit.byOperator')
                    ) : line.agent ? (
                      line.profile ? (
                        // The profile, like the session, narrows the timeline to
                        // itself (#631): the form keeps no field for either.
                        <Trans
                          i18nKey="audit.byAgentAs"
                          values={{ agent: line.agent, profile: line.profile, person }}
                          components={{
                            profile: (
                              <button
                                type="button"
                                className="audit-line-chip audit-line-profile"
                                onClick={() => onProfile(line.profile ?? '')}
                                title={t('audit.onlyProfile')}
                              />
                            ),
                          }}
                        />
                      ) : (
                        t('audit.byAgent', { agent: line.agent, person })
                      )
                    ) : (
                      t('audit.byPerson', { person })
                    )}
                    {line.session ? (
                      <>
                        {' · '}
                        <button
                          type="button"
                          className="audit-line-chip audit-line-session"
                          onClick={() => onSession(line.session ?? '')}
                          title={t('audit.onlySession')}
                        >
                          {t('audit.session', { session: line.session.slice(-6) })}
                        </button>
                      </>
                    ) : null}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
    </div>
  );
}

function kindLabel(
  kind: string,
  t: ReturnType<typeof useTranslation>['t'],
  detail: Record<string, unknown> = {},
): string {
  // How many attempts an hour of refusals counted (#695).
  const count = typeof detail['count'] === 'number' ? { count: detail['count'] } : {};
  return t(`audit.kind.${kind}`, {
    ...count,
    defaultValue: t(`model.change.${kind}`, { defaultValue: kind }),
  });
}

function AuditFilterForm({
  filters,
  notebooks,
  lines,
  onApply,
}: {
  filters: AuditFilters;
  notebooks: readonly TimelineNotebookDto[];
  lines: readonly TimelineLineDto[];
  onApply: (filters: AuditFilters) => void;
}) {
  const { t } = useTranslation();
  const [draft, setDraft] = useState<AuditFilters>(filters);
  // Who did it and as which profile, from what the page has shown.
  const people = useMemo(() => {
    const seen = new Map<string, string>();
    for (const line of lines) {
      if (line.agent) seen.set(writeTimelineWho({ agent: line.agent }), line.agent);
      seen.set(
        writeTimelineWho({ person: line.userId }),
        line.you
          ? t('noteAuthor.you')
          : isOperatorLine(line)
            ? t('audit.operator')
            : t('audit.otherPerson', { id: line.userId.slice(-4) }),
      );
    }
    if (filters.who && !seen.has(filters.who))
      seen.set(filters.who, filters.who.replace(/^\w+:/, ''));
    return [...seen];
  }, [lines, filters.who, t]);
  function submit(event: FormEvent) {
    event.preventDefault();
    onApply(draft);
  }

  // Clear is at hand whenever something is chosen, applied or not (#629).
  const chosen = isFiltered(draft) || isFiltered(filters);

  return (
    <form className="audit-filters" role="search" aria-label={t('audit.filters')} onSubmit={submit}>
      <div className="audit-filters-row">
        <label className="audit-field">
          <span>{t('audit.from')}</span>
          <input
            type="date"
            value={draft.from}
            onChange={(event) => setDraft({ ...draft, from: event.target.value })}
          />
        </label>
        <label className="audit-field">
          <span>{t('audit.to')}</span>
          <input
            type="date"
            value={draft.to}
            onChange={(event) => setDraft({ ...draft, to: event.target.value })}
          />
        </label>
        {/* A div, not a label: a click in the open list would reach the
            button through a label and open it again. */}
        <div className="audit-field">
          <span>{t('audit.who')}</span>
          <SelectMenu
            label={t('audit.who')}
            value={draft.who}
            onChange={(who) => setDraft({ ...draft, who })}
            options={[
              { value: '', label: t('audit.anyone') },
              ...people.map(([value, label]) => ({
                value,
                label: value.startsWith('agent:') ? t('audit.connector', { agent: label }) : label,
              })),
            ]}
          />
        </div>
      </div>
      <div className="audit-filters-row">
        {notebooks.length > 0 ? (
          <div className="audit-field audit-field-wide">
            <span>{t('audit.notebooks')}</span>
            <ChipSelect
              label={t('audit.notebooks')}
              placeholder={t('audit.allNotebooks')}
              options={notebooks.map((notebook) => ({
                value: notebook.notebookId,
                label: `${notebook.name}${notebook.deleted ? ` ${t('audit.deletedNotebook')}` : ''}${
                  notebook.shared ? ` ${t('audit.sharedNotebook')}` : ''
                }`,
              }))}
              selected={draft.notebooks}
              onChange={(next) => setDraft({ ...draft, notebooks: next })}
            />
          </div>
        ) : null}
        <div className="audit-field audit-field-wide">
          <span>{t('audit.kinds')}</span>
          <ChipSelect
            label={t('audit.kinds')}
            placeholder={t('audit.allKinds')}
            options={KIND_GROUP_IDS.map((group: KindGroup) => ({
              value: group,
              label: t(`audit.group.${group}`),
            }))}
            selected={draft.groups}
            onChange={(next) => setDraft({ ...draft, groups: next as KindGroup[] })}
          />
        </div>
      </div>
      {draft.profile || draft.session ? (
        // What was narrowed from a line (#631): said here, and taken out by
        // its ×, at once.
        <ul className="audit-narrowed" aria-label={t('audit.narrowed')}>
          {(
            [
              ['profile', t('audit.profile'), draft.profile],
              [
                'session',
                t('audit.sessionField'),
                draft.session ? `…${draft.session.slice(-6)}` : '',
              ],
            ] as const
          )
            .filter(([, , shown]) => shown !== '')
            .map(([field, label, shown]) => (
              <li key={field} className="chip-select-chip">
                <span>
                  {label}: {shown}
                </span>
                <button
                  type="button"
                  className="chip-select-remove"
                  aria-label={t('chipSelect.remove', { value: `${label}: ${shown}` })}
                  title={t('chipSelect.remove', { value: `${label}: ${shown}` })}
                  onClick={() => onApply({ ...draft, [field]: '' })}
                >
                  <CloseIcon width={12} height={12} />
                </button>
              </li>
            ))}
        </ul>
      ) : null}
      <div className="audit-filters-foot">
        {/* The order the timeline is read in, said and chosen (#629): it
            applies at once, with what the form holds. */}
        <div className="audit-field audit-order">
          <span>{t('audit.order')}</span>
          <SelectMenu<'newest' | 'oldest'>
            label={t('audit.order')}
            value={draft.order}
            onChange={(order) => onApply({ ...draft, order })}
            options={[
              { value: 'newest', label: t('audit.newestFirst') },
              { value: 'oldest', label: t('audit.oldestFirst') },
            ]}
          />
        </div>
        <Button
          variant="quiet"
          disabled={!chosen}
          onClick={() => {
            // Nothing applied leaves the address as it is, so what is drawn is
            // emptied here too.
            setDraft(noFilters(draft.order));
            onApply(noFilters(draft.order));
          }}
        >
          {t('audit.clear')}
        </Button>
        <Button type="submit" variant="primary">
          {t('audit.apply')}
        </Button>
      </div>
    </form>
  );
}
