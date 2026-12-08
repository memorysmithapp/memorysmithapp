import { useMemo, useState } from 'react';
import { useLiveInterval } from '../../shared/api/live';
import { useQuery } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { intlLocale } from '../../i18n/intl-locale';
import { listModels, listNotebooks } from '../../shared/api/source';
import { ActionWord } from '../../shared/components/ActionWord';
import { useDocumentTitle } from '../../shared/components/document-title';
import { PlusIcon } from '../../shared/components/icons';
import { ShelfSkeleton } from '../../shared/components/skeletons';
import { messageKeyOf } from '../../shared/api/error-mapper';
import { queryState } from '../../shared/api/query-state';
import { queryKeys } from '../../shared/api/query-keys';
import { TransferDialogs } from '../portability/StartTransfer';
import { NotebookActions } from './NotebookActions';
import { PageHeading } from '../../shared/components/PageHeading';
import { NewNotebookDialog } from '../models/NewNotebookDialog';
import { orderShelf, ulidTime } from '../../shared/lib/shelf-order';
import { ShelfControls, useShelfChoice } from '../../shared/components/ShelfControls';
import { useIncomingShares, useOwnShares } from '../sharing/shares';
import { AcceptedShareCard, PendingShareCard } from '../sharing/SharedNotebookCards';
import type { IncomingShareDto } from '@memorysmithapp/contracts';
import type { NotebookSummary } from '../../shared/types/api';
import { Button } from '../../shared/components/Button';
import { useSearchParams } from 'react-router-dom';
import { TagFilter } from '../tags/TagFilter';
import {
  answersFilters,
  filterSuggestions,
  usePersonalTags,
  tagMatchOf,
  type TagMatch,
} from '../tags/tags';

/** One card of the row: a notebook of mine, or one shared with me (#256). */
type Entry =
  | { kind: 'own'; name: string; notebook: NotebookSummary }
  | { kind: 'shared'; name: string; share: IncomingShareDto };

/**
 * The notebooks (#418): every notebook of the subscription and every one
 * shared with the person, as cards in a grid, by name, and a new one; a
 * notebook declared as a model is on the page of the models instead (#422). A
 * notebook shared with a person appears here and nowhere else of the product's
 * lists (RN-ACC-045). The space of the subscription is Home's.
 */
export function NotebooksPage() {
  const { t, i18n } = useTranslation();
  const locale = intlLocale(i18n.language);
  const query = useQuery({
    queryKey: queryKeys.notebooks(),
    queryFn: listNotebooks,
    refetchInterval: useLiveInterval(),
  });
  const state = queryState(query);
  // The export a card started, with its notebook already chosen (#199).
  const [exporting, setExporting] = useState<string | null>(null);
  const [creating, setCreating] = useState(false);
  useDocumentTitle(t('nav.notebooks'));
  // Cards or a list, in the order the person chose, as the browser keeps it (#600).
  const [choice, setChoice] = useShelfChoice('notebooks');
  /**
   * The tags the shelf is filtered by (#601), in the address, so a filtered
   * shelf is a link: `?tag=semester:1&tag=college`.
   */
  const [search, setSearch] = useSearchParams();
  const filters = search.getAll('tag');
  // All the tags chosen, or any of them (#645), kept in the address with them;
  // taking the filters out takes it back to All.
  const match = tagMatchOf(search.get('match'));
  const setFilters = (next: string[], nextMatch: TagMatch = match) =>
    setSearch(
      (current) => {
        const params = new URLSearchParams(current);
        params.delete('tag');
        params.delete('match');
        for (const filter of next) params.append('tag', filter);
        if (next.length > 1 && nextMatch === 'any') params.set('match', 'any');
        return params;
      },
      { replace: true },
    );
  const personal = usePersonalTags();
  const notebooks = query.data;
  /**
   * The notebooks shared with me appear here, among mine, by the same order,
   * and in the picker of an export under their own tab — never in the space,
   * which counts what is mine (RN-ACC-045).
   */
  const incoming = useIncomingShares();
  /**
   * A notebook declared as a model is a model, and lives on the page of the
   * models only (#422, RN-PRT-060): its card there opens it. An invitation still waiting
   * for an answer stays here, where it is answered.
   */
  const models = useQuery({ queryKey: queryKeys.models(), queryFn: listModels });
  const modelIds = useMemo(
    () => new Set((models.data ?? []).map((model) => model.notebookId.toLowerCase())),
    [models.data],
  );
  const isOwner = (notebooks ?? []).some((notebook) => notebook.effectiveRole === 'OWNER');
  const ownShares = useOwnShares(isOwner);
  const sharedByMe = useMemo(
    () =>
      new Set(
        (ownShares.data ?? [])
          .filter((share) => share.state === 'pending' || share.state === 'accepted')
          .map((share) => share.notebookId),
      ),
    [ownShares.data],
  );
  /**
   * The grid waits for both lists and draws them at once (#420): the shared
   * ones take their place among mine in the order chosen, so arriving later
   * they pushed the cards already on the screen. A list of shares that failed
   * does not hold mine back.
   */
  const entries = useMemo((): Entry[] | undefined => {
    if (!notebooks || incoming.isPending || models.isPending) return undefined;
    return orderShelf<Entry>(
      [
        ...notebooks
          .filter((notebook) => !modelIds.has(notebook.id.toLowerCase()))
          .map((notebook) => ({ kind: 'own' as const, name: notebook.name, notebook })),
        ...(incoming.data ?? [])
          .filter(
            (share) => share.state === 'pending' || !modelIds.has(share.notebookId.toLowerCase()),
          )
          .map((share) => ({
            kind: 'shared' as const,
            name: share.name,
            share,
          })),
      ],
      (entry) =>
        entry.kind === 'own'
          ? {
              name: entry.name,
              updatedAt: entry.notebook.updatedAt,
              noteCount: entry.notebook.noteCount,
              createdAt: ulidTime(entry.notebook.id),
            }
          : {
              name: entry.name,
              updatedAt: entry.share.updatedAt,
              noteCount: entry.share.noteCount,
              createdAt: ulidTime(entry.share.notebookId),
            },
      choice.order,
      choice.reversed,
      locale,
    );
  }, [
    notebooks,
    incoming.isPending,
    incoming.data,
    models.isPending,
    modelIds,
    locale,
    choice.order,
    choice.reversed,
  ]);

  // The tags each card carries: the notebook's, and the person's on it (#601).
  const tagsOf = (entry: Entry): { own: string[]; mine: string[] } => {
    const id = entry.kind === 'own' ? entry.notebook.id : entry.share.notebookId;
    return {
      own: entry.kind === 'own' ? entry.notebook.tags : (entry.share.tags ?? []),
      mine: personal.get(id) ?? [],
    };
  };
  const shown =
    filters.length === 0
      ? entries
      : entries?.filter((entry) => {
          // A share still waiting carries nothing to filter by.
          if (entry.kind === 'shared' && entry.share.state === 'pending') return false;
          const { own, mine } = tagsOf(entry);
          return answersFilters(filters, own, mine, filters.length > 1 ? match : 'all');
        });
  const suggestions = filterSuggestions(
    (entries ?? []).flatMap((entry) => {
      const { own, mine } = tagsOf(entry);
      return [...own, ...mine];
    }),
    filters,
    locale,
  );

  return (
    <section className="page shelf-page">
      <PageHeading
        title={t('nav.notebooks')}
        count={shown?.length}
        help={{ page: 'notebooks', text: t('notebooks.help') }}
        action={
          // A notebook, blank or from a model (#359); a new model starts on
          // the page of the models (#418).
          <Button
            // The quiet button every page head uses, as Transfers does (#422).
            variant="quiet"
            onClick={() => setCreating(true)}
          >
            <ActionWord icon={<PlusIcon />} word={t('newNotebook.open')} />
          </Button>
        }
      />
      <ShelfControls
        page="notebooks"
        choice={choice}
        onChange={setChoice}
        // Always on the page, so the filter is found before a tag is given
        // (#631), and first in the row of the shelf's controls (#640).
        filter={
          entries && entries.length > 0 ? (
            <TagFilter
              filters={filters}
              suggestions={suggestions}
              onChange={(next) => setFilters(next)}
              match={match}
              onMatch={(next) => setFilters(filters, next)}
            />
          ) : undefined
        }
      />
      <div className={choice.view === 'list' ? 'shelf-grid is-list' : 'shelf-grid'}>
        {shown?.map((entry, index) => {
          const strip = index % 2 === 0 ? 'blue' : 'orange';
          if (entry.kind === 'own') {
            return (
              <NotebookActions
                key={entry.notebook.id}
                notebook={entry.notebook}
                strip={strip}
                onExport={setExporting}
                sharedByMe={sharedByMe.has(entry.notebook.id)}
              />
            );
          }
          return entry.share.state === 'pending' ? (
            <PendingShareCard key={entry.share.notebookId} share={entry.share} />
          ) : (
            <AcceptedShareCard
              key={entry.share.notebookId}
              share={entry.share}
              strip={strip}
              onExport={setExporting}
            />
          );
        })}
      </div>
      {state === 'error' && <p className="status">{t(messageKeyOf(query.error))}</p>}
      {state === 'pending' || (state === 'ready' && (incoming.isPending || models.isPending)) ? (
        <ShelfSkeleton />
      ) : null}
      {entries?.length === 0 && <p className="hint home-empty">{t('dashboard.noNotebooks')}</p>}
      {entries && entries.length > 0 && shown?.length === 0 ? (
        <p className="hint home-empty">
          {t(filters.length > 1 && match === 'any' ? 'tags.noMatchAny' : 'tags.noMatch', {
            tags: filters.join(', '),
          })}
        </p>
      ) : null}

      <NewNotebookDialog open={creating} onClose={() => setCreating(false)} />
      <TransferDialogs
        starting={exporting === null ? null : 'export'}
        notebookId={exporting ?? undefined}
        notebookName={incoming.data?.find((share) => share.notebookId === exporting)?.name}
        onClose={() => setExporting(null)}
      />
    </section>
  );
}
