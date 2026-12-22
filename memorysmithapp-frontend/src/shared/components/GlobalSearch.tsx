import { useEffect, useMemo, useRef, useState, type ReactElement, type ReactNode } from 'react';
import { Link, useLocation, useMatch, useNavigate } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import { Trans, useTranslation } from 'react-i18next';
import {
  getNotebookStructure,
  listModels,
  listNotebooks,
  searchCatalog,
  searchNotes,
} from '../api/source';
import type { SearchHit } from '../types/api';
import { ArchivedMark } from './ArchivedMark';
import { ApiError } from '../api/error-mapper';
import { highlightOf, type SearchHighlightState } from '../../features/note/search-highlight';
import { queryKeys } from '../api/query-keys';
import { communityOn } from '../config/runtime-config';
import {
  communityModelAddress,
  identifierOf,
  notebookAddress,
  sharedModelAddress,
} from '../api/note-address';
import { intlLocale } from '../../i18n/intl-locale';
import { byName } from '../../features/dashboard/catalogue';
import { BookIcon, CloseIcon, CopyIcon, FileIcon, GlobeIcon, SearchIcon } from './icons';
import { flatten, readable } from '../../features/search/note-hits';
import { highlight } from '../../features/search/highlight';

/** Long enough that a typed word asks the catalog once. */
const DEBOUNCE_MS = 250;
/** As many of each kind as a glance reads; the pages hold the rest. */
const PER_GROUP = 6;
/** The notes of the notebook open, which is what is searched for most. */
const NOTES = 20;

/** ⌘K with a Command key, Ctrl K everywhere else. */
export const SHORTCUT = /Mac|iPhone|iPad/.test(globalThis.navigator?.platform ?? '')
  ? '⌘K'
  : 'Ctrl K';

interface Hit {
  key: string;
  name: string;
  detail: string | null;
  /** The passage a note matched in, with the words searched marked. */
  excerpt?: ReactNode;
  to: string;
  /** What the page it opens carries: the terms a note highlights. */
  state?: SearchHighlightState;
  /** An archived note, found after the others and marked as one (RN-DSC-079). */
  archived?: boolean;
}

/**
 * The search of the product, a field in the first row of the header (#418):
 * notebooks, models and community models, found by what they are called, in
 * groups under the field. The notebooks and the models are the lists the pages
 * already read, narrowed here; the community is asked, since it is larger than
 * any list a page holds. Inside a notebook it also searches what its notes
 * say and the properties they declare, first, in the query language of the
 * backend. Ctrl K takes the focus to the field from anywhere. An installation
 * with its community off neither asks the catalog nor names it.
 */
export function GlobalSearch() {
  const { t, i18n } = useTranslation();
  const locale = intlLocale(i18n.language);
  const navigate = useNavigate();
  // Every navigation has a key of its own, the one to the page already open
  // included: choosing the note on the screen, to see another search
  // highlighted in it (#610), is a result chosen too.
  const location = useLocation();
  const { key: navigation } = location;
  // The note on the screen shows what was searched highlighted (#610).
  const highlighted = highlightOf(location.state).length > 0;
  const [typed, setTyped] = useState('');
  const [debounced, setDebounced] = useState('');
  const [open, setOpen] = useState(false);
  const box = useRef<HTMLDivElement>(null);
  const field = useRef<HTMLInputElement>(null);
  // The notebook open, whose notes are searched too.
  const notebookId = identifierOf(useMatch('/notebooks/:notebookId/*')?.params.notebookId) ?? '';

  useEffect(() => {
    const timer = setTimeout(() => setDebounced(typed.trim()), DEBOUNCE_MS);
    return () => clearTimeout(timer);
  }, [typed]);

  // A result chosen is a page opened: the list closes, and the field keeps
  // what was searched while the note it opened shows it highlighted (#627);
  // any other page, and the note's own clear, empty it.
  useEffect(() => {
    setOpen(false);
    if (!highlighted) setTyped('');
  }, [navigation, highlighted]);

  /**
   * The × of the field, and Esc: the field is emptied, the list closes, and
   * the note on the screen loses its highlight, so the field and the page
   * never disagree about what was searched (#627).
   */
  const clear = useRef<() => void>(() => undefined);
  clear.current = () => {
    setTyped('');
    setOpen(false);
    if (highlighted) {
      void navigate(`${location.pathname}${location.search}${location.hash}`, {
        replace: true,
        state: null,
      });
    }
  };

  useEffect(() => {
    function onKeyDown(event: KeyboardEvent) {
      if (event.key.toLowerCase() !== 'k' || !(event.ctrlKey || event.metaKey)) return;
      event.preventDefault();
      field.current?.focus();
      field.current?.select();
    }
    document.addEventListener('keydown', onKeyDown);
    return () => document.removeEventListener('keydown', onKeyDown);
  }, []);

  useEffect(() => {
    if (!open) return;
    function onPointerDown(event: MouseEvent) {
      // A click outside puts the list away and keeps what was typed (#232).
      if (!box.current?.contains(event.target as Node)) setOpen(false);
    }
    function onKeyDown(event: KeyboardEvent) {
      // Esc empties it wherever the focus went (#192); a key some other
      // surface already took is left to that surface.
      if (event.key !== 'Escape' || event.defaultPrevented) return;
      clear.current();
    }
    document.addEventListener('mousedown', onPointerDown);
    document.addEventListener('keydown', onKeyDown);
    return () => {
      document.removeEventListener('mousedown', onPointerDown);
      document.removeEventListener('keydown', onKeyDown);
    };
  }, [open]);

  const wanted = typed.trim().toLocaleLowerCase(locale);
  const asking = open && wanted !== '';
  const notebooks = useQuery({
    queryKey: queryKeys.notebooks(),
    queryFn: listNotebooks,
    enabled: asking,
  });
  const models = useQuery({ queryKey: queryKeys.models(), queryFn: listModels, enabled: asking });
  // The tree the notebook already loaded, which turns a hit into a link.
  const structure = useQuery({
    queryKey: queryKeys.notebookStructure(notebookId),
    queryFn: () => getNotebookStructure(notebookId),
    enabled: notebookId !== '' && asking,
  });
  const notes = useQuery({
    queryKey: queryKeys.notebookSearch(notebookId, debounced),
    queryFn: () => searchNotes(notebookId, debounced, NOTES),
    enabled: notebookId !== '' && asking && debounced !== '',
    // The previous answer stays while the next is in flight, so the list does
    // not blink empty between two keystrokes.
    placeholderData: (previous: { hits: SearchHit[]; terms: string[] } | undefined) => previous,
    retry: false,
    staleTime: 30_000,
  });
  const withCommunity = communityOn();
  const community = useQuery({
    queryKey: queryKeys.catalog(debounced, null),
    queryFn: () => searchCatalog({ text: debounced, language: null }),
    enabled: withCommunity && asking && debounced !== '',
  });

  const groups = useMemo((): Array<{
    key: string;
    title: string;
    icon: ReactElement;
    hits: Hit[];
  }> => {
    if (wanted === '') return [];
    const matches = (text: string) => text.toLocaleLowerCase(locale).includes(wanted);
    const byId = new Map(
      flatten(notebookId, structure.data?.folders ?? []).map((note) => [note.id, note]),
    );
    const inNotebook = (notebookId === '' ? [] : (notes.data?.hits ?? [])).flatMap((hit) => {
      const note = byId.get(hit.note.noteId);
      if (!note) return [];
      const passage = readable(hit.excerpt);
      return [
        {
          key: hit.note.noteId,
          name: note.name ?? t('note.unnamed'),
          archived: note.archived,
          detail: `${note.folderPath}${hit.section ? ` · ${hit.section}` : ''}`,
          excerpt: passage ? highlight(passage, debounced) : undefined,
          to: note.address,
          // The note opens with what was searched highlighted (#610).
          state: { highlight: notes.data?.terms ?? [] } satisfies SearchHighlightState,
        },
      ];
    });
    // A notebook declared as a model is found among the models, and only
    // there (#422, RN-PRT-060).
    const modelIds = new Set((models.data ?? []).map((model) => model.notebookId.toLowerCase()));
    const ownNotebooks = byName(notebooks.data ?? [], locale)
      .filter((notebook) => !modelIds.has(notebook.id.toLowerCase()))
      .filter((notebook) => matches(notebook.name))
      .slice(0, PER_GROUP)
      .map((notebook) => ({
        key: notebook.id,
        name: notebook.name,
        detail: notebook.description || null,
        to: notebookAddress(notebook.id),
      }));
    const ownModels = byName(models.data ?? [], locale)
      .filter((model) => matches(model.name) || matches(model.objective))
      .slice(0, PER_GROUP)
      .map((model) => ({
        key: model.notebookId,
        name: model.name,
        detail: model.objective || null,
        to:
          // Of my own, its notebook's overview, as a notebook opens (#417).
          model.sharedBy === null
            ? notebookAddress(model.notebookId)
            : sharedModelAddress(model.notebookId),
      }));
    const published = (withCommunity && debounced === typed.trim() ? (community.data ?? []) : [])
      .slice(0, PER_GROUP)
      .map((model) => ({
        key: model.publicId,
        name: model.name,
        detail: model.author,
        to: communityModelAddress(model.publicId),
      }));
    return [
      {
        key: 'notes',
        title: t('globalSearch.groups.notes', { notebook: structure.data?.notebook.name ?? '' }),
        icon: <FileIcon />,
        hits: inNotebook,
      },
      {
        key: 'notebooks',
        title: t('globalSearch.groups.notebooks'),
        icon: <BookIcon />,
        hits: ownNotebooks,
      },
      {
        key: 'models',
        title: t('globalSearch.groups.models'),
        icon: <CopyIcon />,
        hits: ownModels,
      },
      {
        key: 'community',
        title: t('globalSearch.groups.community'),
        icon: <GlobeIcon />,
        hits: published,
      },
    ].filter((group) => group.hits.length > 0);
  }, [
    wanted,
    notebooks.data,
    models.data,
    withCommunity,
    community.data,
    notes.data,
    structure.data,
    notebookId,
    debounced,
    typed,
    locale,
    t,
  ]);

  const waiting = community.isFetching || notes.isFetching || debounced !== typed.trim();
  // The notes found for what was typed before stay on the list while the
  // answer for what is typed now is on its way, so it does not blink; they
  // are drawn as such and cannot be chosen, since each would open its note
  // with the earlier words highlighted (#610).
  const stale = notes.isPlaceholderData || debounced !== typed.trim();
  // Enter waits for them too, rather than opening what stands below them.
  const first = stale && groups[0]?.key === 'notes' ? undefined : groups[0]?.hits[0];
  // A query the backend cannot read says so, in the words of the search of notes.
  const invalid = notes.error instanceof ApiError && notes.error.code === 'VALIDATION';

  return (
    <div ref={box} className="global-search" role="search">
      <div className="search-box">
        <SearchIcon className="search-box-icon" width={15} height={15} />
        <input
          ref={field}
          type="search"
          value={typed}
          placeholder={
            withCommunity
              ? notebookId
                ? t('globalSearch.placeholderNotebook')
                : t('globalSearch.placeholder')
              : notebookId
                ? t('globalSearch.placeholderNotebookOwn')
                : t('globalSearch.placeholderOwn')
          }
          aria-label={t('nav.search')}
          aria-expanded={asking}
          aria-controls="global-search-results"
          onFocus={() => setOpen(true)}
          onChange={(event) => {
            setTyped(event.target.value);
            setOpen(true);
          }}
          onKeyDown={(event) => {
            // Enter opens the first thing found.
            if (event.key === 'Enter' && first)
              navigate(first.to, first.state ? { state: first.state } : undefined);
          }}
        />
        {typed === '' ? (
          <kbd className="search-box-key" aria-hidden="true">
            {SHORTCUT}
          </kbd>
        ) : (
          <button
            type="button"
            className="search-box-clear"
            aria-label={t('globalSearch.clear')}
            title={t('globalSearch.clear')}
            onClick={() => {
              clear.current();
              field.current?.focus();
            }}
          >
            <CloseIcon width={14} height={14} />
          </button>
        )}
      </div>
      {asking ? (
        <div id="global-search-results" className="global-search-results">
          {notes.error ? (
            <p className="search-empty">{t(invalid ? 'search.invalid' : 'search.failed')}</p>
          ) : null}
          {groups.length === 0 ? (
            <p className="search-empty">
              {waiting ? t('search.searching') : t('globalSearch.nothing')}
            </p>
          ) : (
            groups.map((group) => (
              <section
                key={group.key}
                className={`global-search-group${stale && group.key === 'notes' ? ' is-stale' : ''}`}
                aria-label={group.title}
                aria-busy={stale && group.key === 'notes' ? true : undefined}
              >
                <p className="global-search-title">{group.title}</p>
                <ul>
                  {group.hits.map((hit) => (
                    <li key={hit.key}>
                      <Link to={hit.to} {...(hit.state ? { state: hit.state } : {})}>
                        {group.icon}
                        <span className={`global-search-name${hit.archived ? ' is-archived' : ''}`}>
                          {hit.archived ? <ArchivedMark /> : null}
                          {hit.name}
                        </span>
                        {hit.detail ? (
                          <span className="global-search-detail">{hit.detail}</span>
                        ) : null}
                        {hit.excerpt ? (
                          <span className="global-search-excerpt">{hit.excerpt}</span>
                        ) : null}
                      </Link>
                    </li>
                  ))}
                </ul>
              </section>
            ))
          )}
          {/* Inside a notebook, the language its notes are searched in. */}
          {notebookId ? (
            <p className="search-hint">
              <Trans i18nKey="search.syntaxHint" components={{ c: <code /> }} />
            </p>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}
