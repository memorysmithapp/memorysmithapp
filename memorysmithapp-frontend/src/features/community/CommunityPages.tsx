import { useMemo, useRef, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { useParams, useSearchParams } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import type { PublicModelDto } from '@memorysmithapp/contracts';
import { intlLocale } from '../../i18n/intl-locale';
import { messageKeyOf } from '../../shared/api/error-mapper';
import { communityModelAddress, identifierOf } from '../../shared/api/note-address';
import { queryKeys } from '../../shared/api/query-keys';
import {
  getCatalogContents,
  getCatalogHistory,
  getCatalogModel,
  listModels,
  listNotebooks,
  searchCatalog,
} from '../../shared/api/source';
import { useDocumentTitle } from '../../shared/components/document-title';
import { useLiveInterval } from '../../shared/api/live';
import { PageSkeleton, RowsSkeleton, ShelfSkeleton } from '../../shared/components/skeletons';
import { Tabs } from '../../shared/components/Tabs';
import { ShelfCard } from '../dashboard/NotebookCard';
import { TagChips } from '../tags/TagChips';
import { TagFilter } from '../tags/TagFilter';
import { answersFilters, filterSuggestions, useCommunityTags, usePersonalTags } from '../tags/tags';
import { TagsDialog } from '../tags/TagsDialog';
import { MenuItem } from '../../shared/components/Menu';
import { useTagFilter } from '../tags/use-tag-filter';
import { ShelfCorner } from '../dashboard/ShelfCorner';
import { PageHeading } from '../../shared/components/PageHeading';
import { OwnershipMark } from '../sharing/OwnershipMark';
import { orderShelf } from '../../shared/lib/shelf-order';
import { ShelfControls, useShelfChoice } from '../../shared/components/ShelfControls';
import { SharedModelBar } from '../models/ModelPage';
import { ModelContents, ParameterList } from '../models/ModelContents';
import { ModelHistoryList } from '../models/ModelHistory';

/**
 * The community catalog (#360): the models their owners published, read and
 * created from by a person signed in, inside the frame of the application and
 * its menu (#418, RN-PRT-079). The list is the shelf of cards the notebooks
 * and the models use.
 */

function useDay(): (instant: string) => string {
  const { i18n } = useTranslation();
  return (instant) =>
    new Intl.DateTimeFormat(intlLocale(i18n.language), { dateStyle: 'medium' }).format(
      new Date(instant),
    );
}

/**
 * Every published model, as cards (#418): what to look for is typed in the
 * search of the header, which finds community models with the notebooks and
 * the models of the person.
 */
export function CommunityPage() {
  const { t, i18n } = useTranslation();
  // Cards or a list, in the order the person chose, as the browser keeps it (#600).
  const [choice, setChoice] = useShelfChoice('community');
  const day = useDay();
  useDocumentTitle(t('community.title'));
  // What I published myself, which its mark says (#418).
  const mine = useQuery({ queryKey: queryKeys.models(), queryFn: listModels });
  const published = useMemo(
    () =>
      new Set(
        (mine.data ?? []).flatMap((model) =>
          model.publication ? [model.publication.publicId] : [],
        ),
      ),
    [mine.data],
  );
  const found = useQuery({
    queryKey: queryKeys.catalog('', null),
    queryFn: () => searchCatalog({ text: '', language: null }),
    // Read again like every list on the screen (#206): the edge answers what
    // it holds while it fetches a fresh list (#420), so a model published or
    // withdrawn a moment ago reaches the page on a later reading.
    refetchInterval: useLiveInterval(),
  });
  /**
   * What the person published is on the page at once, whatever the edge still
   * holds (#420): their own models answer it from the API, which no edge keeps.
   */
  const models = useMemo(() => {
    if (!found.data) return undefined;
    const listed = new Set(found.data.map((model) => model.publicId));
    const missing = (mine.data ?? []).flatMap((model) =>
      model.publication && !listed.has(model.publication.publicId) ? [model.publication] : [],
    );
    return orderShelf(
      // A list the edge kept from before #651 carries no tags: none, then.
      [...found.data, ...missing].map((model) => ({ ...model, tags: model.tags ?? [] })),
      (model) => ({ name: model.name, updatedAt: model.updatedAt, createdAt: model.publishedAt }),
      choice.order,
      choice.reversed,
      intlLocale(i18n.language),
    );
  }, [found.data, mine.data, choice.order, choice.reversed, i18n.language]);
  /**
   * A published model carries the tags of its notebook, its own only (#651),
   * and the person keeps theirs on it (#653): on a model of their own, as on
   * its notebook; on somebody else's, by the model's public identifier. Its
   * card shows both and the page filters by both, as Notebooks does.
   */
  const notebooks = useQuery({ queryKey: queryKeys.notebooks(), queryFn: listNotebooks });
  const notebookOf = useMemo(() => {
    const byId = new Map((notebooks.data ?? []).map((notebook) => [notebook.id, notebook]));
    return new Map(
      (mine.data ?? []).flatMap((model) => {
        const notebook = byId.get(model.notebookId);
        return model.publication && notebook ? [[model.publication.publicId, notebook]] : [];
      }),
    );
  }, [notebooks.data, mine.data]);
  const personalNotebooks = usePersonalTags();
  const personalModels = useCommunityTags();
  const tagsOf = (model: PublicModelDto) => {
    const notebook = notebookOf.get(model.publicId);
    return notebook
      ? { own: notebook.tags, mine: personalNotebooks.get(notebook.id) ?? [] }
      : { own: model.tags, mine: personalModels.get(model.publicId) ?? [] };
  };
  const { filters, match, effective, setFilters } = useTagFilter();
  const shown =
    filters.length === 0
      ? models
      : models?.filter((model) => {
          const { own, mine: personal } = tagsOf(model);
          return answersFilters(filters, own, personal, effective);
        });
  const suggestions = filterSuggestions(
    (models ?? []).flatMap((model) => {
      const { own, mine: personal } = tagsOf(model);
      return [...own, ...personal];
    }),
    filters,
    intlLocale(i18n.language),
  );
  // The model whose tags are being written, from the ⋯ of its card (#653).
  const [tagging, setTagging] = useState<PublicModelDto | null>(null);
  const focusBack = useRef<HTMLElement | null>(null);
  const taggedNotebook = tagging ? notebookOf.get(tagging.publicId) : undefined;

  return (
    <>
      <section className="page shelf-page community-page">
        <PageHeading
          title={t('community.title')}
          count={models?.length}
          help={{ page: 'community', text: t('community.help') }}
        />
        {found.isPending ? (
          <ShelfSkeleton />
        ) : found.isError ? (
          <p className="status">{t(messageKeyOf(found.error))}</p>
        ) : !models || models.length === 0 ? (
          <p className="hint">{t('community.nothing')}</p>
        ) : (
          <>
            <ShelfControls
              page="community"
              choice={choice}
              onChange={setChoice}
              filter={
                <TagFilter
                  filters={filters}
                  suggestions={suggestions}
                  onChange={(next) => setFilters(next)}
                  match={match}
                  onMatch={(next) => setFilters(filters, next)}
                />
              }
            />
            {shown?.length === 0 ? (
              <p className="hint home-empty">
                {t(effective === 'any' ? 'tags.noModelMatchAny' : 'tags.noModelMatch', {
                  tags: filters.join(', '),
                })}
              </p>
            ) : null}
            <div className={choice.view === 'list' ? 'shelf-grid is-list' : 'shelf-grid'}>
              {(shown ?? []).map((model, index) => {
                const own = published.has(model.publicId);
                const to = communityModelAddress(model.publicId);
                return (
                  <ShelfCard
                    key={model.publicId}
                    seed={model.publicId}
                    strip={index % 2 === 0 ? 'blue' : 'orange'}
                    name={model.name}
                    description={model.objective}
                    byline={t('community.by', { author: model.author })}
                    meta={t('community.cardMeta', {
                      language: model.language,
                      date: day(model.updatedAt),
                    })}
                    to={to}
                    openLabel={t('models.open')}
                    tags={<TagChips own={tagsOf(model).own} personal={tagsOf(model).mine} />}
                    corner={
                      <ShelfCorner
                        title={model.name}
                        mark={
                          <OwnershipMark
                            ownership={own ? 'own' : 'community'}
                            owner={model.author}
                            kind="community"
                          />
                        }
                      >
                        {/* A notebook is created from it in New notebook, the one way
                            (#435); the ⋯ writes its tags, mine on it (#653). */}
                        {(close) => (
                          <MenuItem
                            onSelect={() => {
                              close();
                              focusBack.current =
                                document.activeElement instanceof HTMLElement
                                  ? document.activeElement
                                  : null;
                              setTagging(model);
                            }}
                          >
                            {t('tags.menu')}
                          </MenuItem>
                        )}
                      </ShelfCorner>
                    }
                  />
                );
              })}
            </div>
          </>
        )}
      </section>
      {tagging ? (
        taggedNotebook ? (
          // A model of mine: the tags of its notebook, which are published, and mine.
          <TagsDialog
            open
            onClose={() => setTagging(null)}
            notebook={taggedNotebook}
            administers={taggedNotebook.effectiveRole === 'OWNER'}
            returnFocus={focusBack}
          />
        ) : (
          // Somebody else's: its tags are its author's; mine are kept on it.
          <TagsDialog
            open
            community
            onClose={() => setTagging(null)}
            notebook={{ id: tagging.publicId, name: tagging.name, tags: tagging.tags }}
            administers={false}
            returnFocus={focusBack}
          />
        )
      ) : null}
    </>
  );
}

function usePublicId(): string {
  return identifierOf(useParams().publicId) ?? '';
}

/** The parts of a published model, one tab each, as a model of one's own shows them (#400, #431). */
const COMMUNITY_TABS = ['about', 'contents', 'history'] as const;
type CommunityTab = (typeof COMMUNITY_TABS)[number];

function useCommunityTab(): [CommunityTab, (tab: CommunityTab) => void] {
  const [params, setParams] = useSearchParams();
  const asked = params.get('tab');
  const tab: CommunityTab = COMMUNITY_TABS.find((each) => each === asked) ?? 'about';
  return [tab, (next) => setParams(next === 'about' ? {} : { tab: next }, { replace: true })];
}

/**
 * A published model: what it is for, its author and its parameters, what it
 * holds as it stands, and its history, when and what but never who (#431). A
 * notebook is created from it in New notebook (#435).
 */
export function CommunityModelPage() {
  const { t } = useTranslation();
  const publicId = usePublicId();
  const [tab, selectTab] = useCommunityTab();
  const model = useQuery({
    queryKey: queryKeys.catalogModel(publicId),
    queryFn: () => getCatalogModel(publicId),
    retry: false,
  });
  useDocumentTitle(model.data?.name, t('community.title'));

  return (
    <div className="trail-page">
      {/* The way back to every model of the community (#422). */}
      <SharedModelBar
        crumbs={[
          { label: t('nav.community'), to: '/community' },
          { label: model.data?.name ?? '' },
        ]}
      />
      <article className="content-pane is-wide community-page">
        {model.isPending ? (
          <PageSkeleton />
        ) : model.isError ? (
          <p className="status">{t(messageKeyOf(model.error))}</p>
        ) : (
          <>
            <h1>{model.data.name}</h1>
            <Tabs
              id="model"
              label={model.data.name}
              className="model-tabs"
              active={tab}
              onSelect={selectTab}
              tabs={[
                { key: 'about', label: t('model.tabs.about') },
                { key: 'contents', label: t('model.tabs.contents') },
                { key: 'history', label: t('model.tabs.history') },
              ]}
            />
            <div
              id="model-panel"
              role="tabpanel"
              aria-labelledby={`model-tab-${tab}`}
              className="model-panel"
            >
              {tab === 'about' ? <ModelFacts model={model.data} publicId={publicId} /> : null}
              {tab === 'contents' ? <CommunityContents publicId={publicId} /> : null}
              {tab === 'history' ? <CommunityHistory publicId={publicId} /> : null}
            </div>
          </>
        )}
      </article>
    </div>
  );
}

/** A published model as it stands (#431). */
function CommunityContents({ publicId }: { publicId: string }) {
  const { t } = useTranslation();
  const contents = useQuery({
    queryKey: queryKeys.catalogContents(publicId),
    queryFn: () => getCatalogContents(publicId),
    retry: false,
  });
  if (contents.isPending) return <PageSkeleton />;
  if (contents.isError) return <p className="status">{t(messageKeyOf(contents.error))}</p>;
  return <ModelContents contents={contents.data} withParameters={false} />;
}

/**
 * The history of a published model: when, what and the line left, never who
 * (#431), from its publication (RN-PRT-068).
 */
function CommunityHistory({ publicId }: { publicId: string }) {
  const { t } = useTranslation();
  const history = useQuery({
    queryKey: queryKeys.catalogHistory(publicId),
    queryFn: () => getCatalogHistory(publicId),
    retry: false,
  });
  return (
    <section className="model-history-panel" aria-label={t('model.tabs.history')}>
      <p className="hint">{t('community.historyHint')}</p>
      {history.isPending ? (
        <RowsSkeleton rows={4} />
      ) : history.isError ? (
        <p className="status">{t('history.failed')}</p>
      ) : (
        <ModelHistoryList
          changes={history.data.changes}
          truncated={history.data.truncated}
          withAuthor={false}
          pageSize={10}
          emptyKey="community.historyEmpty"
        />
      )}
    </section>
  );
}

/**
 * What a published model is (#449): its texts on the left, and on the right,
 * where the page is wide, a card of the facts — who published it, in what
 * language, under which licence, when, and how much it holds.
 */
function ModelFacts({ model, publicId }: { model: PublicModelDto; publicId: string }) {
  const { t, i18n } = useTranslation();
  const locale = intlLocale(i18n.language);
  const contents = useQuery({
    queryKey: queryKeys.catalogContents(publicId),
    queryFn: () => getCatalogContents(publicId),
    retry: false,
  });
  const day = (iso: string) =>
    new Intl.DateTimeFormat(locale, { dateStyle: 'medium' }).format(new Date(iso));
  const language = i18n.exists(`community.languages.${model.language}`)
    ? t(`community.languages.${model.language}`)
    : model.language;
  const size = contents.data
    ? [
        t('portability.countFolders', { count: contents.data.folders.length }),
        t('portability.noteCount', { count: contents.data.notes.length }),
        contents.data.tables.length > 0
          ? t('portability.countTables', { count: contents.data.tables.length })
          : null,
        contents.data.dashboards.length > 0
          ? t('portability.countDashboards', { count: contents.data.dashboards.length })
          : null,
      ]
        .filter((part): part is string => part !== null)
        .join(' · ')
    : null;
  return (
    <section className="model-summary community-about">
      <div className="community-about-text">
        <p className="page-intro">{model.objective}</p>
        {model.description ? <p>{model.description}</p> : null}
        {model.audience ? (
          <p>
            <strong>{t('model.audience')}:</strong> {model.audience}
          </p>
        ) : null}
        {/* What a notebook created from it asks, read with what it is (#449). */}
        <h2>{t('model.parameters')}</h2>
        <ParameterList parameters={model.parameters} />
      </div>
      <dl className="community-facts">
        <dt>{t('community.author')}</dt>
        <dd>{model.author}</dd>
        <dt>{t('community.language')}</dt>
        <dd>{language}</dd>
        <dt>{t('community.licenceName')}</dt>
        <dd>CC0 1.0</dd>
        {(model.tags ?? []).length > 0 ? (
          <>
            <dt>{t('tags.label')}</dt>
            <dd>
              <TagChips own={model.tags} />
            </dd>
          </>
        ) : null}
        {model.basedOn ? (
          <>
            <dt>{t('model.basedOn')}</dt>
            <dd>{model.basedOn}</dd>
          </>
        ) : null}
        <dt>{t('community.publishedAt')}</dt>
        <dd>{day(model.publishedAt)}</dd>
        <dt>{t('community.updatedAt')}</dt>
        <dd>{day(model.updatedAt)}</dd>
        {size ? (
          <>
            <dt>{t('community.size')}</dt>
            <dd>{size}</dd>
          </>
        ) : null}
        <dd className="community-facts-note">{t('community.licence')}</dd>
      </dl>
    </section>
  );
}
