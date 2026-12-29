import { useMemo, useRef, useState, type ReactNode } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Link, useLocation, useNavigate, useOutletContext } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import { intlLocale } from '../../i18n/intl-locale';
import {
  attachmentsAddress,
  dashboardsAddress,
  foldersAddress,
  graphAddress,
  guidanceAddress,
  modelAddress,
  templatesAddress,
  linkTargetAddress,
  noteAddress,
  readingAddress,
  tablesAddress,
} from '../../shared/api/note-address';
import { queryKeys } from '../../shared/api/query-keys';
import { pendingBeyondDashboards } from '../../shared/api/dashboard-link';
import {
  getModel,
  getNotebookFiles,
  getNotebookGraph,
  getNotebookHealth,
  getNotebookHistory,
  listDashboards,
  listTables,
} from '../../shared/api/source';
import { useLiveInterval } from '../../shared/api/live';
import { useLiveSession } from '../../shared/auth/session';
import { useDocumentTitle } from '../../shared/components/document-title';
import { RowsSkeleton } from '../../shared/components/skeletons';
import { Tabs } from '../../shared/components/Tabs';
import { ListPager, useListPage } from '../../shared/components/ListPager';
import { ModelHistoryList } from '../models/ModelHistory';
import {
  ReadingIcon,
  CopyIcon,
  DashboardIcon,
  FileIcon,
  FolderIcon,
  GraphIcon,
  GuidanceIcon,
  HistoryIcon,
  LinkIcon,
  PaperclipIcon,
  PencilIcon,
  TableIcon,
  TemplateIcon,
  UnlinkedIcon,
} from '../../shared/components/icons';
import { SkeletonBar } from '../../shared/components/Skeleton';
import { ArchivedMark } from '../../shared/components/ArchivedMark';
import { readingOrder } from '../reading/reading-order';
import { lastNoteOf } from '../../shared/store/last-note';
import type { FolderNode, NoteSummary } from '../../shared/types/api';
import { formatDay } from '../dashboard/NotebookCard';
import { BarButton, BarLink, NotebookBar } from './NotebookBreadcrumb';
import { RenameNotebookDialog } from './RenameNotebook';
import type { NotebookOutletContext } from './NotebookLayout';
import { authorLabel, byAgent } from './note-author';
import { useNotebookId } from './route-ids';
import { NotebookWorkSessions } from './WorkSessions';

/** How many notes "Changed lately" lists, and how many of each kind of loose end. */
/** The notes changed last that the overview lists, scrolled in its tab (#447). */
const LATELY = 100;
/** A number that could not be read: said as unknown, never as zero. */
const UNREAD = '–';

/** Every note of the notebook, each with the name of its folder. */
function notesOf(folders: FolderNode[]): Array<{ note: NoteSummary; folder: string }> {
  return folders.flatMap((folder) => [
    ...folder.notes.map((note) => ({ note, folder: folder.name })),
    ...notesOf(folder.children),
  ]);
}

function countFolders(folders: FolderNode[]): number {
  return folders.reduce((total, folder) => total + 1 + countFolders(folder.children), 0);
}

function countTemplates(folders: FolderNode[]): number {
  return folders.reduce(
    (total, folder) => total + (folder.hasTemplate ? 1 : 0) + countTemplates(folder.children),
    0,
  );
}

/**
 * What a notebook is, on one screen, where it used to jump to the note last
 * read (#417): the way back to that note first, then how many notes, folders
 * and tables it holds and how many of its links wait for a note or lead
 * nowhere, then what changed last. The Notebook Context is a page of its own.
 */
/** The lists of the overview, one tab each, ten rows a page (#447). */
const OVERVIEW_PAGE = 10;
const OVERVIEW_TABS = ['lately', 'pending', 'orphans', 'history', 'sessions'] as const;
type OverviewTab = (typeof OVERVIEW_TABS)[number];

/**
 * The tab open, kept in the address as `#overview-{tab}`, which is where the
 * numbers of the strip already point: a click on *pending links* opens their
 * tab (#447).
 */
function useOverviewTab(): [OverviewTab, (tab: OverviewTab) => void] {
  const location = useLocation();
  const navigate = useNavigate();
  const asked = location.hash.replace(/^#overview-/, '');
  const tab = OVERVIEW_TABS.find((each) => each === asked) ?? 'lately';
  return [
    tab,
    (next) => navigate({ hash: `overview-${next}` }, { replace: true, preventScrollReset: true }),
  ];
}

export function NotebookOverview() {
  const { t, i18n } = useTranslation();
  const locale = intlLocale(i18n.language);
  const notebookId = useNotebookId();
  const me = useLiveSession((s) => s.session?.userId ?? '');
  const { structure } = useOutletContext<NotebookOutletContext>();
  const [tab, selectTab] = useOverviewTab();
  useDocumentTitle(structure.notebook.name);
  const live = useLiveInterval();
  const renameButton = useRef<HTMLButtonElement>(null);
  const [renaming, setRenaming] = useState(false);

  const health = useQuery({
    queryKey: queryKeys.notebookHealth(notebookId),
    queryFn: () => getNotebookHealth(notebookId),
    refetchInterval: live,
  });
  const tables = useQuery({
    queryKey: queryKeys.notebookTables(notebookId),
    queryFn: () => listTables(notebookId),
    refetchInterval: live,
  });
  // The same reads as the pages the numbers lead to, so each says what its page shows.
  const files = useQuery({
    queryKey: queryKeys.notebookFiles(notebookId),
    queryFn: () => getNotebookFiles(notebookId),
    refetchInterval: live,
  });
  const dashboards = useQuery({
    queryKey: queryKeys.notebookDashboards(notebookId),
    queryFn: () => listDashboards(notebookId),
    refetchInterval: live,
  });
  // Null for a notebook that is no model (#373).
  const model = useQuery({
    queryKey: queryKeys.model(notebookId),
    queryFn: () => getModel(notebookId),
  });
  const graph = useQuery({
    queryKey: queryKeys.notebookGraph(notebookId),
    queryFn: () => getNotebookGraph(notebookId),
    refetchInterval: live,
  });
  const links = graph.data?.edges.length ?? 0;
  const count = (query: { isError: boolean; data?: readonly unknown[] }) =>
    query.isError ? UNREAD : query.data?.length;

  const notes = useMemo(() => notesOf(structure.folders), [structure.folders]);
  const lately = useMemo(
    () =>
      [...notes].sort((a, b) => b.note.updatedAt.localeCompare(a.note.updatedAt)).slice(0, LATELY),
    [notes],
  );
  // The note this person read last here, while it is still a note of it.
  const lastId = lastNoteOf(me, notebookId);
  const last = lastId ? notes.find(({ note }) => note.id === lastId) : undefined;

  const folderCount = countFolders(structure.folders);
  const templateCount = countTemplates(structure.folders);
  // What every agent reads first: written, or not yet (#427).
  const written = Boolean(structure.guidance?.trim());
  // A link to a dashboard the notebook keeps leads somewhere (§5.10, #721).
  const pending = useMemo(
    () => pendingBeyondDashboards(health.data?.pendingLinks ?? [], dashboards.data),
    [health.data, dashboards.data],
  );
  const orphans = health.data?.orphans ?? [];

  return (
    <>
      <NotebookBar crumbs={[{ label: t('overview.title') }]}>
        {/* For every role: reading it changes nothing (#745). */}
        {readingOrder(structure.folders).length > 0 ? (
          <BarLink
            icon={<ReadingIcon />}
            label={t('reading.open')}
            to={readingAddress(notebookId)}
            sameTab
          />
        ) : null}
        {/* The name of the notebook is its owner's to change (#578, RN-KNW-099). */}
        {structure.permissions.administer ? (
          <BarButton
            ref={renameButton}
            icon={<PencilIcon />}
            label={t('notebookRename.short')}
            title={t('notebookRename.open')}
            onClick={() => setRenaming(true)}
          />
        ) : null}
      </NotebookBar>
      <RenameNotebookDialog
        open={renaming}
        onClose={() => setRenaming(false)}
        notebook={{ id: notebookId, name: structure.notebook.name }}
        returnFocus={renameButton}
      />
      <article className="content-pane is-wide overview-page">
        {last ? (
          <Link to={noteAddress(notebookId, last.note.id)} className="overview-resume">
            <span className="overview-resume-icon">
              <HistoryIcon />
            </span>
            <span className="overview-resume-text">
              <span className="overview-resume-label">{t('overview.resume')}</span>
              <span className="overview-resume-name">{last.note.name ?? t('note.unnamed')}</span>
              <span className="overview-resume-folder">{last.folder}</span>
            </span>
          </Link>
        ) : null}

        {/* Ten cards of one size, five to a row, in the order of the sidebar:
            its Context, what it holds, its graph, then what asks for attention
            (#423, #427, #429). */}
        <ul className="overview-stats" aria-label={t('overview.stats')}>
          {/* A notebook that is a model: its model first, as in the sidebar,
              on a row of its own above the ten (#373, #429). */}
          {model.data ? (
            <Stat
              wide
              icon={<CopyIcon />}
              // A model keeps no versions (#431): what it asks of a notebook made from it.
              value={model.data.parameters.length}
              label={t('overview.modelParameters', { count: model.data.parameters.length })}
              to={modelAddress(notebookId)}
            />
          ) : null}
          <Stat
            // No count: the words say whether it is written.
            icon={<GuidanceIcon />}
            value={null}
            label={written ? t('overview.guidance') : t('overview.noGuidance')}
            to={guidanceAddress(notebookId)}
            attention={!written}
          />
          <Stat
            icon={<FolderIcon />}
            value={folderCount}
            label={t('overview.folders', { count: folderCount })}
            to={foldersAddress(notebookId)}
          />
          <Stat
            icon={<TemplateIcon />}
            value={templateCount}
            label={t('overview.templates', { count: templateCount })}
            to={templatesAddress(notebookId)}
          />
          <Stat
            icon={<FileIcon />}
            value={notes.length}
            label={t('overview.notes', { count: notes.length })}
          />
          <Stat
            icon={<PaperclipIcon />}
            value={count(files)}
            label={t('overview.attachments', { count: files.data?.length ?? 0 })}
            to={attachmentsAddress(notebookId)}
          />
          <Stat
            icon={<TableIcon />}
            value={count(tables)}
            label={t('overview.tables', { count: tables.data?.length ?? 0 })}
            to={tablesAddress(notebookId)}
          />
          <Stat
            icon={<DashboardIcon />}
            value={count(dashboards)}
            label={t('overview.dashboards', { count: dashboards.data?.length ?? 0 })}
            to={dashboardsAddress(notebookId)}
          />
          <Stat
            icon={<GraphIcon />}
            value={graph.isError ? UNREAD : graph.data ? links : undefined}
            label={t('overview.links', { count: links })}
            to={graphAddress(notebookId)}
          />

          <Stat
            icon={<LinkIcon />}
            value={health.isError ? UNREAD : health.data ? pending.length : undefined}
            label={t('overview.pending', { count: pending.length })}
            to={pending.length > 0 ? '#overview-pending' : undefined}
            attention={pending.length > 0}
          />
          <Stat
            icon={<UnlinkedIcon />}
            value={health.isError ? UNREAD : health.data ? orphans.length : undefined}
            label={t('overview.orphans', { count: orphans.length })}
            to={orphans.length > 0 ? '#overview-orphans' : undefined}
            attention={orphans.length > 0}
          />
        </ul>

        {/* What changed last, what is left loose and the history, one tab
            each, ten rows a page in a panel at least that tall (#447). */}
        <section className="overview-section" aria-label={t('overview.lists')}>
          <Tabs
            id="overview"
            label={t('overview.lists')}
            className="overview-tabs"
            active={tab}
            onSelect={selectTab}
            // What each tab holds is its tooltip, in place of a `?` (#447).
            tabs={[
              {
                key: 'lately',
                label: t('overview.lately'),
                shortLabel: t('overview.latelyShort'),
                hint: t('overview.latelyHint'),
              },
              {
                key: 'pending',
                label: t('overview.pendingTitle'),
                shortLabel: t('overview.pendingShort'),
                hint: t('overview.pendingHint'),
              },
              {
                key: 'orphans',
                label: t('overview.orphansTitle'),
                shortLabel: t('overview.orphansShort'),
                hint: t('overview.orphansHint'),
              },
              {
                key: 'history',
                label: t('overview.historyTitle'),
                shortLabel: t('overview.historyShort'),
                hint: t('overview.historyHint'),
              },
              // The Work sessions of the agents that wrote here (#577).
              {
                key: 'sessions',
                label: t('overview.sessionsTitle'),
                shortLabel: t('overview.sessionsShort'),
                hint: t('overview.sessionsHint'),
              },
            ]}
          />
          <div
            id="overview-panel"
            role="tabpanel"
            aria-labelledby={`overview-tab-${tab}`}
            className="overview-tab-panel"
          >
            {tab === 'lately' ? (
              lately.length === 0 ? (
                <p className="hint">{t('overview.noNotes')}</p>
              ) : (
                <PagedRows
                  items={lately}
                  keyOf={({ note }) => note.id}
                  render={({ note, folder }) => (
                    <Link to={noteAddress(notebookId, note.id)} className="overview-row">
                      <span className={`overview-row-name${note.archivedAt ? ' is-archived' : ''}`}>
                        {note.archivedAt ? <ArchivedMark /> : null}
                        {note.name ?? t('note.unnamed')}
                      </span>
                      <span className="overview-row-meta">
                        {folder} · {formatDay(note.updatedAt, locale)} ·{' '}
                        <span className={byAgent(note.updatedBy) ? 'is-agent' : undefined}>
                          {authorLabel(note.updatedBy, me, t)}
                        </span>
                      </span>
                    </Link>
                  )}
                />
              )
            ) : null}
            {tab === 'pending' ? (
              pending.length === 0 ? (
                <p className="hint">{t('overview.noPending')}</p>
              ) : (
                <PagedRows
                  items={pending}
                  keyOf={(link) => `${link.fromNote.noteId}-${link.targetName}`}
                  render={(link) => (
                    <Link
                      to={linkTargetAddress(notebookId, link.targetName)}
                      className="overview-row"
                    >
                      <span className="overview-row-name">[[{link.targetName}]]</span>
                      <span className="overview-row-meta">
                        {t('overview.pendingFrom', { note: link.fromNote.name })}
                      </span>
                    </Link>
                  )}
                />
              )
            ) : null}
            {tab === 'orphans' ? (
              orphans.length === 0 ? (
                <p className="hint">{t('overview.noOrphans')}</p>
              ) : (
                <PagedRows
                  items={orphans}
                  keyOf={(note) => note.noteId}
                  render={(note) => (
                    <Link to={noteAddress(notebookId, note.noteId)} className="overview-row">
                      <span className="overview-row-name">{note.name}</span>
                    </Link>
                  )}
                />
              )
            ) : null}
            {tab === 'history' ? <NotebookHistory notebookId={notebookId} /> : null}
            {tab === 'sessions' ? (
              <NotebookWorkSessions notebookId={notebookId} pageSize={OVERVIEW_PAGE} />
            ) : null}
          </div>
        </section>
      </article>
    </>
  );
}

/**
 * A list of a tab of the overview, ten rows a page with the pager of a
 * folder's list (#447); the tab is drawn anew when it opens, so a list opens
 * on its first page.
 */
function PagedRows<T>({
  items,
  keyOf,
  render,
}: {
  items: readonly T[];
  keyOf: (item: T) => string;
  render: (item: T) => ReactNode;
}) {
  const { rows, page, pages, setPage } = useListPage(items, OVERVIEW_PAGE);
  return (
    <>
      <ul className="row-card">
        {rows.map((item) => (
          <li key={keyOf(item)}>{render(item)}</li>
        ))}
      </ul>
      <ListPager
        page={page}
        pages={pages}
        total={items.length}
        size={OVERVIEW_PAGE}
        onPage={setPage}
      />
    </>
  );
}

/**
 * The history of the notebook, a tab of its overview (#446, #447): from its
 * creation, saying the model it came from, to its last change, as a model's
 * history is drawn, with who made each one.
 */
function NotebookHistory({ notebookId }: { notebookId: string }) {
  const { t } = useTranslation();
  const history = useQuery({
    queryKey: queryKeys.notebookHistory(notebookId),
    queryFn: () => getNotebookHistory(notebookId),
    refetchInterval: useLiveInterval(),
  });
  if (history.isPending) return <RowsSkeleton />;
  if (history.isError) return <p className="status">{t('history.failed')}</p>;
  // Paged ten at a time, as the other lists of its tabs (#447).
  return (
    <ModelHistoryList
      changes={history.data.changes}
      truncated={history.data.truncated}
      withAuthor
      pageSize={OVERVIEW_PAGE}
    />
  );
}

/** One number of the strip, a way into where it is seen when there is one. */
function Stat({
  icon,
  value,
  label,
  to,
  attention = false,
  wide = false,
}: {
  /** The icon of what it counts, the one the sidebar draws beside it (#429). */
  icon: ReactNode;
  /** Undefined while it is read, a dash when it could not be, null where a count says nothing. */
  value: number | string | null | undefined;
  label: string;
  to?: string;
  attention?: boolean;
  /** The whole row, for the one card a model adds above the others. */
  wide?: boolean;
}) {
  const body: ReactNode = (
    <>
      <span className="overview-stat-value">
        <span className="overview-stat-icon">{icon}</span>
        {value === undefined ? <SkeletonBar width="2rem" height="1.6rem" /> : value}
      </span>
      <span className="overview-stat-label">{label}</span>
    </>
  );
  const className = `overview-stat${attention ? ' is-attention' : ''}${wide ? ' is-wide' : ''}`;
  if (!to) return <li className={className}>{body}</li>;
  return (
    <li className={className}>
      {to.startsWith('#') ? (
        <a href={to} className="overview-stat-link">
          {body}
        </a>
      ) : (
        <Link to={to} className="overview-stat-link">
          {body}
        </Link>
      )}
    </li>
  );
}
