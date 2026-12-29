import type { TableRequest } from '@memorysmithapp/markdown-renderer';
import { answerTableBlock } from '../api/table-block';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import {
  createContext,
  use,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useState,
  type CSSProperties,
  type ReactNode,
} from 'react';
import { useNavigate } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import type { TFunction } from 'i18next';
import {
  ENGLISH,
  NoteBody,
  defineTheme,
  toggleTaskAt,
  type AttachAttributes,
  type AttachProgress,
  type EditorWords,
  type EmbeddedNote,
  type KeptFile,
  type KeptFileEntry,
  type LinkChoices,
  type NoteMode,
  type NoteStrings,
  type NoteStyle,
  type ContentsSettings,
  type PropertiesSettings,
  type PropertiesSlotProps,
  type TableRowView,
} from '@memorysmithapp/markdown-renderer';
import {
  FILE_MIME_TYPES,
  rendersAs,
  type NotebookFileDto,
  type NotebookStyle,
} from '@memorysmithapp/contracts';
import {
  fileKept,
  folderOfNote,
  getNote,
  getNotebookFiles,
  getNotebookStructure,
  loadedNoteName,
  linkToFile,
  listDashboards,
  noteNamesIn,
  notesReaching,
  resolveLinkTarget,
  resolveNoteId,
  resolveNoteUrl,
} from '../api/source';
import { isAttachmentName } from '../api/attachment';
import { namesSystemNotesTable } from '@memorysmithapp/contracts';
import { identifierOf, linkTargetAddress, noteAddress } from '../api/note-address';
import { dashboardAddressIn } from '../api/dashboard-link';
import { isArchivedRefusal } from '../api/error-mapper';
import { queryKeys, type InterfaceQueryKey } from '../api/query-keys';
import { intlLocale } from '../../i18n/intl-locale';
import { readingStyles } from '../lib/reading-styles';
import { contentsOfBlocksAlone } from '../../features/structure/style-settings';
import { effectiveTheme, usePreferences } from '../store/preferences';
import { useWriteStatus } from '../store/write-status';
import { fileKindKey } from './file-kind';
import { useTaskWrite, type TaskWriter } from './TaskListWriter';
import { chosenProperties, PropertiesBox, type NoteHeaderParts } from './PropertiesBox';
import { TableRowDialog, type TableRowField } from './TableRowDialog';

/** What the page draws where the renderer draws the frontmatter (#300). */
const NoteHeader = createContext<NoteHeaderParts | null>(null);

/**
 * The frontmatter, where the renderer draws it (#300, #530): the part it asks
 * for — the name and the properties at the top, the name alone, or the
 * properties alone where a `properties` block or the notebook's style put
 * them — of only the keys it chose, under the title and folded as they say.
 * A surface that gives no parts draws none, as a Guidance or a Template.
 */
function NoteHeaderSlot({ part = 'whole', entries, title, fold }: PropertiesSlotProps) {
  const parts = useContext(NoteHeader);
  if (!parts) return null;
  const box = (
    <PropertiesBox
      properties={chosenProperties(
        parts.properties,
        entries.map((entry) => entry.key),
      )}
      lists={parts.lists}
      notebookId={parts.notebookId}
      title={title}
      fold={fold}
      still={parts.still ?? false}
    />
  );
  if (part === 'name') return <>{parts.title}</>;
  if (part === 'entries') return <div className="note-properties">{box}</div>;
  return (
    <>
      {parts.title}
      {box}
    </>
  );
}

/**
 * MemorySmith's look, with the frontmatter left to the page (#291). Every page
 * that draws a Content Slot shows its name and its properties where the page
 * decides — above the body on a note, on a cover or a last page in print — so
 * the renderer draws in their place only what the page hands it as `header`:
 * after the corner of the note, so *Show Markdown*, *Copy* and *Edit* stand
 * above the name and not between the properties and the text (#300).
 */
const READING_THEME = defineTheme({
  name: 'memorysmith',
  components: { properties: NoteHeaderSlot },
});
/**
 * The same look, for a notebook whose style lets justified text break words
 * with a hyphen (#498). The plain theme never does: the stylesheet takes the
 * hyphens away under its name, which the renderer puts on the note's root.
 */
const READING_THEME_HYPHENATED = defineTheme({
  name: 'memorysmith-hyphenated',
  components: { properties: NoteHeaderSlot },
});

/** The callout kinds the interface has a word for (#188). */
const CALLOUT_KINDS = [
  'note',
  'info',
  'todo',
  'abstract',
  'summary',
  'tldr',
  'tip',
  'hint',
  'important',
  'success',
  'check',
  'done',
  'question',
  'help',
  'faq',
  'warning',
  'caution',
  'attention',
  'failure',
  'fail',
  'missing',
  'danger',
  'error',
  'bug',
  'example',
  'quote',
  'cite',
] as const;

/**
 * The words of the reading surface in the language of whoever reads, from the
 * locales of the interface: the package carries no language of its own.
 */
export function noteStrings(t: TFunction, locale: string): NoteStrings {
  const callouts: Record<string, string> = {};
  for (const kind of CALLOUT_KINDS) {
    const key = `callout.${kind}`;
    const word = t(key);
    if (word !== key) callouts[kind] = word;
  }
  return {
    callouts,
    properties: t('note.properties'),
    locale,
    yes: t('note.propertyTrue'),
    no: t('note.propertyFalse'),
    footnotes: t('note.footnotes'),
    footnoteBack: (number) => t('note.footnoteBack', { number }),
    // The footer of a `table` block reads as the app's own pager (#491).
    tableShowing: (first, last, total) => t('tables.showing', { first, last, total }),
    tablePrevious: t('tables.previous'),
    tableNext: t('tables.next'),
    tableTotal: t('note.tableTotal'),
    // A table printed as an appendix (#494): a `table` block by its table, a
    // Markdown table, which has no name, by its place among the note's.
    tableAppendix: ({ number, table, markdownTable }) =>
      t('note.tableAppendix', {
        number,
        name: table ?? t('note.tableNumbered', { number: markdownTable }),
      }),
    tableAppendixReference: ({ number, table, markdownTable }) =>
      t('note.tableAppendixReference', {
        number,
        name:
          table === null
            ? t('note.tableNumbered', { number: markdownTable })
            : t('note.tableNamed', { table }),
      }),
    // A contents' lists, and a figure, a table, a listing and an equation by
    // their number (§7.17, #521, #564).
    contentsHeadings: t('note.contentsHeadings'),
    contentsFigures: t('note.contentsFigures'),
    contentsTables: t('note.contentsTables'),
    contentsListings: t('note.contentsListings'),
    contentsEquations: t('note.contentsEquations'),
    contentsAttachments: t('note.contentsAttachments'),
    figureNumber: (number) => t('note.figureNumber', { number }),
    tableNumber: (number) => t('note.tableNumber', { number }),
    listingNumber: (number) => t('note.listingNumber', { number }),
    equationNumber: (number) => t('note.equationNumber', { number }),
    tableEmpty: t('note.tableEmpty'),
    tableSortBy: (column) => t('note.tableSortBy', { column }),
    tableProblem: (code, table) => t(`note.tableProblem.${code}`, { table: table ?? '' }),
    tablePrinted: ({ table, filter, count, readAt }) =>
      [
        table,
        filter,
        t('note.tableRows', { count }),
        // The renderer hands the moment already in the reader's words; an
        // instant it could not format arrives as written, and is said as is.
        t('note.tableRead', { when: whenRead(readAt, locale) }),
      ]
        .filter(Boolean)
        .join(' · '),
    pendingLink: t('note.pendingLink'),
    pendingDashboard: t('note.pendingDashboard'),
    refusedLink: t('note.refusedLink'),
    parameter: t('note.parameter'),
    parameterLink: t('note.parameterLink'),
    attachmentMissing: t('note.attachmentMissing'),
    copy: t('note.copy'),
    copied: t('note.copied'),
    remoteImages: (hosts) =>
      t('note.remoteImages', { count: hosts.length, hosts: hosts.join(', ') }),
    linkChoice: (target) => t('note.linkChoice', { target }),
    linkLeadsNowhere: t('note.linkLeadsNowhere'),
    linkLeadsToSeveral: t('note.linkLeadsToSeveral'),
    targetPending: (target) => t('note.targetPending', { target }),
    targetNamed: (target, count) => t('note.targetNamed', { target, count }),
    targetAliased: (target, count) => t('note.targetAliased', { target, count }),
    embedSectionMissing: (section) => t('note.embedSectionMissing', { section }),
    unnamedNote: t('note.unnamed'),
    attachmentOpen: t('note.attachmentOpen'),
    attachmentDownload: t('note.attachmentDownload'),
    fileKinds: Object.fromEntries(
      FILE_MIME_TYPES.map((mimeType) => [mimeType, t(fileKindKey(mimeType))]),
    ),
    updating: t('noteEditor.updating'),
    saved: t('write.saved'),
    notSaved: t('noteEditor.notSaved'),
    edit: t('editor.editShort'),
    view: t('editor.readShort'),
    editUnavailable: t('noteEditor.editUnavailable'),
    editor: editorWords(t),
    loading: t('common.loading'),
    failed: t('errors.unexpected'),
    close: t('common.close'),
    cancel: t('common.cancel'),
  };
}

/** When a table's rows were read, short, whether the renderer formatted it or not. */
function whenRead(readAt: string, locale: string): string {
  const instant = new Date(readAt);
  return /^\d{4}-\d{2}-\d{2}T/.test(readAt) && !Number.isNaN(instant.getTime())
    ? new Intl.DateTimeFormat(locale, { dateStyle: 'short', timeStyle: 'short' }).format(instant)
    : readAt;
}

/**
 * The style of a notebook on what a page draws apart from the note (#493,
 * #497): the name on a print's cover, the properties on its last page, the
 * head of a preview. The renderer sets the same on the note itself; only the
 * serif face is set, the sans one being how every page is drawn.
 */
export function styleOfParts(style: NotebookStyle | undefined): CSSProperties {
  if (!style) return {};
  return {
    '--ms-align-headings': style.headings,
    ...(style.font === 'serif'
      ? { '--ms-face': 'var(--serif)', '--ms-face-heading': 'var(--serif)' }
      : {}),
  } as CSSProperties;
}

/**
 * The words of the editor (#300), each under `noteEditor` in the locales. The
 * package names every one it needs, so the list is read from its English and
 * a word added to it reaches a locale test before it reaches a person in
 * English.
 */
export function editorWords(t: TFunction): EditorWords {
  const words: Record<string, unknown> = {};
  for (const key of Object.keys(ENGLISH.editor)) {
    words[key] =
      typeof ENGLISH.editor[key as keyof EditorWords] === 'function'
        ? undefined
        : t(`noteEditor.${key}`);
  }
  return {
    ...(words as unknown as EditorWords),
    attachQueued: (count: number) => t('noteEditor.attachQueued', { count }),
    imageOutOfRange: (min: number, max: number, unit: string) =>
      t('noteEditor.imageOutOfRange', { min, max, unit }),
    // A `properties` and a `contents` block in edit mode where they draw
    // nothing on the screen say where they are drawn (§7.17, §7.18).
    propertiesMoveUp: (key: string) => t('noteEditor.propertiesMoveUp', { key }),
    propertiesElsewhere: (where) => elsewhere(t, 'properties', where),
    contentsElsewhere: (where) => elsewhere(t, 'contents', where),
  };
}

/** Where a block that draws nothing here is drawn, on the screen and in print, in the reader's words. */
function elsewhere(
  t: TFunction,
  block: 'properties' | 'contents',
  where: {
    readonly screen: 'here' | 'start' | 'end' | null;
    readonly print: 'here' | 'start' | 'end' | null;
  },
): string {
  const at = (place: 'here' | 'start' | 'end') =>
    t(
      place === 'here'
        ? 'noteEditor.elsewhereHere'
        : place === 'start'
          ? 'noteEditor.elsewhereStart'
          : 'noteEditor.elsewhereEnd',
    );
  const parts = [
    where.screen ? t('noteEditor.elsewhereScreen', { at: at(where.screen) }) : null,
    where.print ? t('noteEditor.elsewherePrint', { at: at(where.print) }) : null,
  ].filter((part): part is string => part !== null);
  return parts.length === 0
    ? t(`noteEditor.${block}ElsewhereNone`)
    : t(`noteEditor.${block}Elsewhere`, { where: parts.join(', ') });
}

/** The keys of the editor's words, which every locale carries (#300). */
export const EDITOR_WORD_KEYS = Object.keys(ENGLISH.editor);

/**
 * What the note page gives the editor (#300): the mode it controls, and where
 * each change goes. Without it a surface is read only, as every other surface
 * that draws a Content Slot is.
 */
export interface NoteEditing {
  readonly mode: NoteMode;
  readonly onModeChange: (mode: NoteMode) => void;
  /** Each change of the text; answered with the promise of its save. */
  readonly onChange: (markdown: string) => unknown;
  /**
   * The text the editor starts from and the host's own changes to it — their
   * version after a conflict, the note with an alias — which the editor takes
   * in as changes. Never the echo of what was typed.
   */
  readonly markdown: string;
  /** Keeps a file the author attached, and answers its name. */
  readonly attach: (
    file: File,
    attributes: AttachAttributes,
    progress: (report: AttachProgress) => void,
  ) => Promise<string>;
}

/**
 * A Content Slot drawn by `@memorysmithapp/markdown-renderer` (#291), with
 * task boxes a role that writes can tick.
 *
 * Three surfaces render the same kind of thing — the note, the guidance and
 * the template of a folder — and the package draws all three. What stays here
 * is what belongs to this application: the notebook the names resolve in, the
 * router a link follows, the cache an embed reads through, the words of the
 * locale, and the write of a ticked box.
 *
 * The text written back is the ORIGINAL one: the package reports which box
 * was ticked, `toggleTaskAt` changes that one character, and the grouped
 * writer sends it with the revision it was read at.
 */
export function NoteContent({
  raw,
  notebookId,
  noteId,
  baseRevision,
  writable,
  write,
  invalidates,
  actions = true,
  editing,
  header,
  printing = false,
  tablesAsAppendices = false,
  noteStyle,
  onFollow,
  amongOthers = false,
}: {
  /** Drawn with other notes under one contents, so only its own `contents` block draws one (#745). */
  amongOthers?: boolean;
  /**
   * Where a link of the note leads, when the page takes it in its own hands:
   * reading mode arrives at a note it already draws (#745). Every way a link is
   * followed comes here, the choice between two notes of one name included.
   * Left out, the router. Its identity is kept across renders by the page.
   */
  onFollow?: ((address: string) => void) | undefined;
  /** In print, each table at the end of the note as an appendix, a reference in its place (#494). */
  tablesAsAppendices?: boolean;
  /**
   * The style to draw the note in, over the notebook's: the Style page draws
   * its sample in what is being chosen (#493). Left out, the notebook's.
   */
  noteStyle?: NoteStyle & { readonly hyphenate?: boolean };
  /** Drawn for paper: a `table` block carries every row its filter returns (§7.15). */
  printing?: boolean;
  raw: string;
  notebookId: string;
  /**
   * The note drawn, when it is a note the notebook keeps: an embed never
   * reaches the note it is written in, so `![[x]]` in the note `x` reaches
   * another note `x`, else the file `x` (RN-DSC-067). A Guidance, a Template
   * and a dashboard are no note of the notebook and give none, and nothing is
   * left out for them.
   */
  noteId?: string;
  baseRevision: string | null;
  writable: boolean;
  write: TaskWriter;
  /**
   * What to read again once this write lands. It is typed as a key this
   * interface actually HOLDS (#170): invalidating a key nobody registered is
   * a silent no-op.
   */
  invalidates: InterfaceQueryKey;
  /**
   * Whether the note offers *Show Markdown* and *Copy Markdown* at its top
   * right (#300): reading a note's Markdown and copying it are reading, so
   * every role has them. A preview and a print, which are pictures of the
   * note, turn them off.
   */
  actions?: boolean;
  /** The editor, where the page offers one (#300). */
  editing?: NoteEditing;
  /** The name and the properties of the note, which the renderer places (#300, #530). */
  header?: NoteHeaderParts;
}) {
  // The renderer's and KaTeX's stylesheets, before the first note draws (#547).
  use(readingStyles());
  const client = useQueryClient();
  const routed = useNavigate();
  const navigate: (address: string) => void | Promise<void> = onFollow ?? routed;
  const { t, i18n } = useTranslation();
  // The block asks, and the notebook's tables answer (#366).
  const queryTable = useCallback(
    (request: TableRequest) => answerTableBlock(notebookId, request),
    [notebookId],
  );
  // The notebook's style (#493), from the structure every page of the notebook
  // already reads: the face and the alignments are the note's defaults, which
  // a `:::{style}` block of the note overrides for its passage.
  const notebookStyle = useQuery({
    queryKey: queryKeys.notebookStructure(notebookId),
    queryFn: () => getNotebookStructure(notebookId),
    enabled: notebookId !== '' && noteStyle === undefined,
    select: (structure) => structure.style,
  }).data;
  const drawnStyle = useMemo<NoteStyle | undefined>(() => {
    const style = noteStyle ?? notebookStyle;
    // The sans face is how every note is drawn without a style, so only the
    // serif is handed over: a notebook that keeps the default looks exactly as
    // before, its tags in their own face included.
    return style
      ? {
          ...(style.font === 'serif' ? { font: style.font } : {}),
          headings: style.headings,
          text: style.text,
          tables: style.tables,
          // The headings numbered 1, 1.1, 1.2, as the notebook's style says (#535).
          ...(style.numbering === 'decimal' ? { numbering: style.numbering } : {}),
        }
      : undefined;
  }, [noteStyle, notebookStyle]);
  const hyphenated = (noteStyle ?? notebookStyle)?.hyphenate === true;
  // How a note with no `properties` or `contents` block draws its properties
  // and its contents, and the defaults of one that writes a block (#530,
  // #521): the notebook's style, in the renderer's own structure.
  const hostProperties = notebookStyle?.properties as PropertiesSettings | undefined;
  const notebookContents = notebookStyle?.contents ?? null;
  const hostContents = useMemo(
    () =>
      ((amongOthers
        ? contentsOfBlocksAlone(notebookContents, printing ? 'print' : 'screen')
        : notebookContents) ?? undefined) as ContentsSettings | undefined,
    [amongOthers, notebookContents, printing],
  );
  const theme = usePreferences((state) => state.theme);
  const paper = usePreferences((state) => state.paper);
  const scheme = effectiveTheme(theme, paper);

  /**
   * What the screen holds is no longer what the server holds, either because
   * this write landed or because somebody else's did. Both answers are the
   * same: read it again.
   */
  const reload = useCallback(() => {
    void client.invalidateQueries({ queryKey: invalidates });
  }, [client, invalidates]);

  /**
   * The status belongs to the document being read. Leaving it clears the
   * frame, so a message never outlives what it was about.
   */
  useEffect(() => () => useWriteStatus.getState().clear(), []);

  const { text, toggle } = useTaskWrite({
    raw,
    baseRevision,
    write,
    onWritten: reload,
    onConflict: reload,
  });

  /**
   * The promise of the write, which the item waits on under *Updating…*
   * (#300). The package asks for the next tick only once this one settled.
   */
  const onToggleTask = useCallback(
    (ordinal: number): Promise<void> | undefined => {
      const next = toggleTaskAt(text, ordinal);
      return next === null ? undefined : toggle(next);
    },
    [text, toggle],
  );

  // The language decides the words; `i18n.language` makes the memo follow a
  // change of it, which `t` alone would not.
  const language = i18n.language;
  const strings = useMemo(() => noteStrings(t, intlLocale(language)), [t, language]);

  /** A row of a `table` block shown whole, in the app's own dialog (#491). */
  const [row, setRow] = useState<TableRowView | null>(null);
  const openTableRow = useCallback((view: TableRowView) => setRow(view), []);

  /**
   * The notes a target no single note answers may lead to, which only
   * Discovery knows, because only it reads the aliases (RN-DSC-046).
   */
  const choose = useCallback(
    async (name: string): Promise<LinkChoices> => {
      const resolved = await client.fetchQuery({
        queryKey: queryKeys.linkTarget(notebookId, name),
        queryFn: () => resolveLinkTarget(notebookId, name),
      });
      return {
        by: resolved.by,
        notes: resolved.notes.map((note) => {
          const folder = folderOfNote(notebookId, note.noteId);
          return {
            name: note.name,
            address: noteAddress(notebookId, note.noteId),
            trail: folder.trail,
            folderDescription: folder.description,
          };
        }),
      };
    },
    [client, notebookId],
  );

  /** An embed expands ONE note, read through the cache the note page reads. */
  const loadNoteById = useCallback(
    async (noteId: string): Promise<EmbeddedNote> => {
      const address = noteAddress(notebookId, noteId);
      try {
        const note = await client.fetchQuery({
          queryKey: queryKeys.note(notebookId, noteId),
          queryFn: () => getNote(notebookId, noteId),
        });
        return { markdown: note.raw, name: note.name, address };
      } catch (error) {
        // Drawn for an agent, an embed of an archived note says it is one, in
        // the place of its content (RN-KNW-121). A person is never refused it.
        if (!isArchivedRefusal(error)) throw error;
        return {
          markdown: `*${t('note.embedArchived')}*`,
          name: loadedNoteName(notebookId, noteId),
          address,
        };
      }
    },
    [client, notebookId, t],
  );
  const loadNote = useCallback(
    async (name: string): Promise<EmbeddedNote | null> => {
      const noteId = resolveNoteId(notebookId, name);
      return noteId === null ? null : loadNoteById(noteId);
    },
    [notebookId, loadNoteById],
  );

  /**
   * The note at an address `choose` gave, for an embed of the note's own name
   * that another note also carries (RN-DSC-067): by name the host answers no
   * single note there, and the renderer, having taken the note out itself,
   * asks for the one left by its address. An address of another notebook, or
   * one that is not a note's, is no note here.
   */
  const loadNoteAt = useCallback(
    async (address: string): Promise<EmbeddedNote | null> => {
      const noteId = identifierOf(address.split('/').at(-1));
      if (noteId === null || noteAddress(notebookId, noteId) !== address) return null;
      return loadNoteById(noteId);
    },
    [notebookId, loadNoteById],
  );

  /**
   * A kept file, described for the package to draw it by its type (#300): an
   * image, a player or a card. The bytes come from a link minted for it, which
   * points at the files host and never at the API.
   */
  const fileOf = useCallback(
    async (name: string): Promise<KeptFile | null> => {
      const file = fileKept(notebookId, name);
      if (!file) return null;
      return keptFile(file, await linkOf(client, notebookId, file));
    },
    [client, notebookId],
  );

  /**
   * The files the attach dialog lists. Only a picture is shown there, so only
   * a picture is given an address: minting one for every recording and
   * document of a notebook to draw a list of names would be a request each.
   */
  const files = useCallback(async (): Promise<KeptFileEntry[]> => {
    const kept = await client.fetchQuery({
      queryKey: queryKeys.notebookFiles(notebookId),
      queryFn: () => getNotebookFiles(notebookId),
    });
    return Promise.all(
      kept.map(async (file) => ({
        name: file.name,
        ...keptFile(
          file,
          rendersAs(file.mimeType) === 'image'
            ? await linkOf(client, notebookId, file).catch(() => null)
            : null,
        ),
      })),
    );
  }, [client, notebookId]);

  /** The names offered after `[[`: those that start with what was typed, then those that hold it. */
  const suggest = useCallback(
    (query: string): string[] => suggestNames(noteNamesIn(notebookId), query),
    [notebookId],
  );

  /**
   * Every function the package is handed keeps its identity across renders
   * (#300). The editor redraws each block of the note when one of them
   * changes, and a block redrawn is empty for an instant: the note shrinks
   * under the caret and the pane scrolls on its own, which a person typing
   * saw on the first key and on the first key after each save, the two
   * renders the save status causes (memorysmithapp/memorysmithapp-markdown#99).
   */
  const resolve = useCallback((name: string) => resolveNoteUrl(notebookId, name), [notebookId]);
  const reaches = useCallback(
    (name: string) => notesReaching(notebookId, name).length,
    [notebookId],
  );
  const targetAddress = useCallback(
    (name: string) => linkTargetAddress(notebookId, name),
    [notebookId],
  );
  // The dashboards of the notebook, which `[[dashboard:Name]]` leads to when no
  // note answers it (§5.10, #721): read through the cache the Dashboards page
  // reads, and handed over only once they arrived, so a slow answer draws an
  // ordinary link for a moment and never a dashboard as pending.
  const dashboards = useQuery({
    queryKey: queryKeys.notebookDashboards(notebookId),
    queryFn: () => listDashboards(notebookId),
    enabled: notebookId !== '',
  }).data;
  const dashboardAddress = useMemo(
    () => (dashboards ? dashboardAddressIn(notebookId, dashboards) : undefined),
    [notebookId, dashboards],
  );
  const follow = useCallback((address: string) => void navigate(address), [navigate]);
  const keeps = useCallback((name: string) => isAttachmentName(notebookId, name), [notebookId]);
  const renderLink = useCallback(
    ({ href, className, children }: { href: string; className?: string; children: ReactNode }) => (
      <RouterFreeLink href={href} className={className} navigate={navigate}>
        {children}
      </RouterFreeLink>
    ),
    [navigate],
  );

  return (
    <NoteHeader.Provider value={header ?? null}>
      <NoteBody
        queryTable={queryTable}
        openTableRow={openTableRow}
        {...(drawnStyle ? { noteStyle: drawnStyle } : {})}
        {...(hostProperties ? { properties: hostProperties } : {})}
        {...(hostContents ? { contents: hostContents } : {})}
        printing={printing}
        tablesAsAppendices={printing && tablesAsAppendices}
        markdown={editing?.mode === 'edit' ? editing.markdown : text}
        resolve={resolve}
        reaches={reaches}
        choose={choose}
        targetAddress={targetAddress}
        navigate={follow}
        loadNote={loadNote}
        loadNoteAt={loadNoteAt}
        {...(dashboardAddress ? { dashboardAddress } : {})}
        {...(noteId ? { noteAddress: noteAddress(notebookId, noteId) } : {})}
        keeps={keeps}
        fileOf={fileOf}
        renderLink={renderLink}
        writable={writable}
        onToggleTask={onToggleTask}
        strings={strings}
        theme={hyphenated ? READING_THEME_HYPHENATED : READING_THEME}
        scheme={scheme}
        actions={actions}
        // Icons alone, in reading and in edit mode, the word kept as each
        // button's name and title: beside the tools of the editor the words
        // took the whole width of its bar (#300).
        buttons="icon"
        {...(editing
          ? {
              editable: true,
              mode: editing.mode,
              onModeChange: editing.onModeChange,
              onChange: editing.onChange,
              attach: editing.attach,
              files,
              suggest,
            }
          : {})}
      />
      {row ? (
        <TableRowDialog
          table={row.table}
          fields={tableRowFields(row)}
          note={
            namesSystemNotesTable(row.table) && typeof row.row['note'] === 'string'
              ? noteAddress(notebookId, row.row['note'])
              : null
          }
          onClose={() => setRow(null)}
          onFollow={onFollow}
        />
      ) : null}
    </NoteHeader.Provider>
  );
}

/**
 * A link inside the product that needs no router around it (#300). The editor
 * draws a callout, a table or an embed in a React root of its own, outside the
 * router of the page, where `<Link>` throws on its missing context and the
 * whole block is left empty: every block holding a resolved wikilink vanished
 * from the editor. The `navigate` of the page is handed in instead, and a
 * click that opens a new tab or window is left to the browser.
 */
function RouterFreeLink({
  href,
  className,
  navigate,
  children,
}: {
  href: string;
  className?: string | undefined;
  navigate: (to: string) => void | Promise<void>;
  children: ReactNode;
}) {
  return (
    <a
      href={href}
      className={className}
      onClick={(event) => {
        if (
          event.defaultPrevented ||
          event.button !== 0 ||
          event.metaKey ||
          event.ctrlKey ||
          event.shiftKey ||
          event.altKey
        ) {
          return;
        }
        event.preventDefault();
        void navigate(href);
      }}
    >
      {children}
    </a>
  );
}

/**
 * A row of a `table` block shown whole: each column drawn under the label the
 * block gives it, else its name (§7.15), with its value as the block draws it,
 * in its format.
 */
export function tableRowFields(view: TableRowView): TableRowField[] {
  return view.columns.map((column, index) => ({
    name: column.label,
    value: view.values[index] ?? '',
  }));
}

/** How many names `[[` offers at most. */
const SUGGESTIONS = 12;

/**
 * Markdown drawn as a note reads, and nothing else (#439): where the notebook
 * it was written in cannot be opened — a community model, a model read as a
 * model reader — so a `[[link]]` or an `![[embed]]` that points inside it is
 * drawn as its text, a table block finds no table, and no box can be ticked.
 * `{{parameters}}` stay as written.
 */
export function ReadOnlyMarkdown({ markdown }: { markdown: string }) {
  // The renderer's stylesheets, which only a note brought before (#650).
  use(readingStyles());
  const { t, i18n } = useTranslation();
  const theme = usePreferences((state) => state.theme);
  const paper = usePreferences((state) => state.paper);
  const strings = useMemo(() => noteStrings(t, intlLocale(i18n.language)), [t, i18n.language]);
  return (
    <NoteBody
      markdown={markdown}
      resolve={() => null}
      reaches={() => 0}
      loadNote={async () => null}
      renderLink={(link) => <span className={link.className}>{link.children}</span>}
      writable={false}
      actions={false}
      strings={strings}
      theme={READING_THEME}
      scheme={effectiveTheme(theme, paper)}
    />
  );
}

/**
 * Markdown written in a form, with the editor of a note (#650): the
 * definition of an agent profile, which belongs to no note. It opens in edit
 * mode, its switch showing it as it will be read; it attaches no file and
 * suggests no `[[link]]`, and every change goes to the form, which saves it.
 */
export function MarkdownField({
  markdown,
  onChange,
}: {
  markdown: string;
  onChange: (markdown: string) => void;
}) {
  // The editor's stylesheets, which only a note brought before: without
  // them its bar and its text were drawn bare (#650).
  use(readingStyles());
  const { t, i18n } = useTranslation();
  const theme = usePreferences((state) => state.theme);
  const paper = usePreferences((state) => state.paper);
  const strings = useMemo(() => noteStrings(t, intlLocale(i18n.language)), [t, i18n.language]);
  const [mode, setMode] = useState<NoteMode>('edit');
  return (
    <div className="markdown-field">
      <NoteBody
        markdown={markdown}
        resolve={() => null}
        reaches={() => 0}
        loadNote={async () => null}
        renderLink={(link) => <span className={link.className}>{link.children}</span>}
        writable={false}
        actions={false}
        buttons="icon"
        strings={strings}
        theme={READING_THEME}
        scheme={effectiveTheme(theme, paper)}
        editable
        mode={mode}
        onModeChange={setMode}
        onChange={(next) => {
          onChange(next);
        }}
      />
    </div>
  );
}

/**
 * The names of notes that start with what was typed, then those that hold it,
 * each group in the order of the notebook; compared after NFC and without
 * regard to case, so *ata* finds *Ata 12*.
 */
export function suggestNames(names: readonly string[], query: string): string[] {
  const wanted = query.normalize('NFC').trim().toLocaleLowerCase();
  const unique = [...new Set(names)];
  if (wanted.length === 0) return unique.slice(0, SUGGESTIONS);
  const key = (name: string) => name.normalize('NFC').toLocaleLowerCase();
  const starting = unique.filter((name) => key(name).startsWith(wanted));
  const holding = unique.filter(
    (name) => !key(name).startsWith(wanted) && key(name).includes(wanted),
  );
  return [...starting, ...holding].slice(0, SUGGESTIONS);
}

/** The link to a kept file, through the cache every surface reads it from. */
function linkOf(
  client: ReturnType<typeof useQueryClient>,
  notebookId: string,
  file: NotebookFileDto,
) {
  return client.fetchQuery({
    queryKey: queryKeys.fileLink(notebookId, file.fileId),
    queryFn: () => linkToFile(notebookId, file.fileId),
    // A link lasts an hour; asking again halfway through is cheaper than
    // finding out it expired while somebody was reading.
    staleTime: 30 * 60 * 1000,
  });
}

/**
 * A kept file as the package draws it, by its type; the package offers *Open*
 * only for a type a browser shows (#171), as this page did.
 */
function keptFile(
  file: NotebookFileDto,
  link: { url: string; downloadUrl: string } | null,
): KeptFile {
  return {
    mimeType: file.mimeType,
    bytes: file.bytes,
    url: link?.url ?? '',
    ...(link ? { downloadUrl: link.downloadUrl } : {}),
    ...(file.description.length > 0 ? { description: file.description } : {}),
  };
}
