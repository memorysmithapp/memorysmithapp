import { useMemo, useState, type FormEvent } from 'react';
import { useInfiniteQuery } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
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
import { ChipSelect } from '../../shared/components/ChipSelect';
import { RowsSkeleton } from '../../shared/components/skeletons';
import {
  cursorParamOf,
  deletedSubjects,
  filtersOf,
  isFiltered,
  KIND_GROUP_IDS,
  nameOf,
  noFilters,
  paramsOf,
  serverQueryOf,
  subjectAddress,
  type AuditFilters,
  type KindGroup,
} from './audit';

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
  const timeline = useInfiniteQuery({
    queryKey: queryKeys.auditTimeline(query),
    queryFn: ({ pageParam }) =>
      getAuditTimeline(
        pageParam
          ? `${query}${query ? '&' : ''}${cursorParamOf(filters)}=${encodeURIComponent(pageParam)}`
          : query,
      ),
    initialPageParam: '',
    getNextPageParam: (last) => last.next ?? undefined,
  });
  const lines = useMemo(
    () => timeline.data?.pages.flatMap((page) => page.lines) ?? [],
    [timeline.data],
  );
  const notebooks = timeline.data?.pages[0]?.notebooks ?? [];
  const apply = (next: AuditFilters) => setParams(paramsOf(next));

  return (
    <section className="page audit-page">
      <PageHeading title={t('nav.audit')} help={{ page: 'audit', text: t('audit.help') }} />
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
            lines={lines}
            notebooks={notebooks}
            onSession={(session) => apply({ ...filters, session })}
          />
          {timeline.hasNextPage ? (
            <div className="audit-more">
              <Button
                variant="quiet"
                disabled={timeline.isFetchingNextPage}
                onClick={() => void timeline.fetchNextPage()}
              >
                {timeline.isFetchingNextPage ? t('audit.loading') : t('audit.more')}
              </Button>
            </div>
          ) : null}
        </>
      )}
    </section>
  );
}

function AuditLines({
  lines,
  notebooks,
  onSession,
}: {
  lines: readonly TimelineLineDto[];
  notebooks: readonly TimelineNotebookDto[];
  onSession: (session: string) => void;
}) {
  const { t, i18n } = useTranslation();
  const when = new Intl.DateTimeFormat(intlLocale(i18n.language), {
    dateStyle: 'medium',
    timeStyle: 'short',
  });
  const byId = new Map(notebooks.map((notebook) => [notebook.notebookId, notebook]));
  const deleted = deletedSubjects(lines);
  return (
    <ol className="row-card audit-lines" aria-label={t('audit.lines')}>
      {lines.map((line) => {
        const notebook = byId.get(line.notebookId);
        const gone = notebook?.deleted ?? false;
        const subject = subjectAddress(line, { notebook: gone, deleted });
        const name = nameOf(line);
        const person = line.you ? t('noteAuthor.you') : t('noteAuthor.person');
        return (
          <li key={line.id} className="audit-line">
            <time dateTime={line.at} className="audit-line-when">
              {when.format(new Date(line.at))}
            </time>
            <p className="audit-line-what">
              <strong>{kindLabel(line.kind, t)}</strong>
              {name ? (
                <> {subject ? <Link to={subject}>{name}</Link> : <span>{name}</span>}</>
              ) : subject && line.subject !== 'NOTEBOOK' ? (
                <>
                  {' '}
                  <Link to={subject}>{t('audit.open')}</Link>
                </>
              ) : null}
            </p>
            <p className="audit-line-where">
              {notebook && !gone ? (
                <Link to={notebookAddress(line.notebookId)}>{notebook.name}</Link>
              ) : (
                <span>
                  {notebook?.name ?? line.notebookId}
                  {gone ? ` ${t('audit.deletedNotebook')}` : ''}
                </span>
              )}
            </p>
            <p className="audit-line-who">
              {line.agent
                ? line.profile
                  ? t('audit.byAgentAs', { agent: line.agent, profile: line.profile, person })
                  : t('audit.byAgent', { agent: line.agent, person })
                : t('audit.byPerson', { person })}
              {line.session ? (
                <>
                  {' · '}
                  <button
                    type="button"
                    className="link-button audit-line-session"
                    onClick={() => onSession(line.session ?? '')}
                    title={t('audit.onlySession')}
                  >
                    {t('audit.session', { session: line.session.slice(-6) })}
                  </button>
                </>
              ) : null}
            </p>
          </li>
        );
      })}
    </ol>
  );
}

function kindLabel(kind: string, t: ReturnType<typeof useTranslation>['t']): string {
  return t(`audit.kind.${kind}`, {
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
        line.you ? t('noteAuthor.you') : t('audit.otherPerson', { id: line.userId.slice(-4) }),
      );
    }
    if (filters.who && !seen.has(filters.who))
      seen.set(filters.who, filters.who.replace(/^\w+:/, ''));
    return [...seen];
  }, [lines, filters.who, t]);
  const profiles = useMemo(
    () => [...new Set(lines.map((line) => line.profile).filter((each): each is string => !!each))],
    [lines],
  );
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
        <label className="audit-field">
          <span>{t('audit.who')}</span>
          <select
            value={draft.who}
            onChange={(event) => setDraft({ ...draft, who: event.target.value })}
          >
            <option value="">{t('audit.anyone')}</option>
            {people.map(([value, label]) => (
              <option key={value} value={value}>
                {value.startsWith('agent:') ? t('audit.connector', { agent: label }) : label}
              </option>
            ))}
          </select>
        </label>
        <label className="audit-field">
          <span>{t('audit.profile')}</span>
          <input
            list="audit-profiles"
            value={draft.profile}
            onChange={(event) => setDraft({ ...draft, profile: event.target.value })}
          />
          <datalist id="audit-profiles">
            {profiles.map((profile) => (
              <option key={profile} value={profile} />
            ))}
          </datalist>
        </label>
        <label className="audit-field">
          <span>{t('audit.sessionField')}</span>
          <input
            value={draft.session}
            spellCheck={false}
            onChange={(event) => setDraft({ ...draft, session: event.target.value })}
          />
        </label>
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
      <div className="audit-filters-foot">
        {/* The order the timeline is read in, said and chosen (#629): it
            applies at once, with what the form holds. */}
        <label className="audit-field audit-order">
          <span>{t('audit.order')}</span>
          <select
            value={draft.order}
            onChange={(event) =>
              onApply({ ...draft, order: event.target.value === 'oldest' ? 'oldest' : 'newest' })
            }
          >
            <option value="newest">{t('audit.newestFirst')}</option>
            <option value="oldest">{t('audit.oldestFirst')}</option>
          </select>
        </label>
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
