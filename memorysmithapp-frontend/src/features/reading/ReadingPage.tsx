import { useCallback, useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { useLocation, useNavigate, useOutletContext, useParams } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import {
  folderPdfAddress,
  identifierOf,
  noteAddress,
  notebookPdfAddress,
} from '../../shared/api/note-address';
import { useDocumentTitle } from '../../shared/components/document-title';
import { FolderIcon, PrinterIcon } from '../../shared/components/icons';
import { BarLink, NotebookBar, folderCrumbs } from '../structure/NotebookBreadcrumb';
import type { NotebookOutletContext } from '../structure/NotebookLayout';
import { useNotebookId } from '../structure/route-ids';
import { folderTrailForNote, folderTrailOf } from '../structure/trail';
import { holdAt } from './arrival';
import { keepPlace } from './keep-place';
import type { ReadingItem } from './ReadingEntries';
import { ReadingNow } from './ReadingNow';
import { ReadingNote } from './ReadingNote';
import { scrollerOf } from './scroller';
import { readingOrder, type ReadingEntry } from './reading-order';
import './reading.css';

const anchorOf = (entry: ReadingEntry) =>
  entry.kind === 'folder' ? `reading-folder-${entry.folder.id}` : `reading-note-${entry.note.id}`;

/** A folder is a heading a level above what it holds, down to the last level there is. */
const levelOf = (depth: number) => Math.min(6, depth + 2) as 2 | 3 | 4 | 5 | 6;

/** Leaving: the address keeps the note, so going back arrives at it. */
const keepNote = (from: string) =>
  window.history.replaceState(window.history.state, '', `#${from}`);

/**
 * A notebook, or one of its folders, read from the first note to the last as
 * one text (#745). Every role that reads the notebook has it, and it changes
 * nothing: a note is edited on its own page, which its name leads to.
 */
export function ReadingPage() {
  const { t } = useTranslation();
  const notebookId = useNotebookId();
  const { folderId: segment } = useParams();
  const { structure } = useOutletContext<NotebookOutletContext>();
  const scoped = segment !== undefined;
  const folderId = identifierOf(segment);
  const chain = folderId ? folderTrailOf(structure.folders, folderId) : [];
  const folder = chain[chain.length - 1] ?? null;
  const entries = readingOrder(scoped ? (folder ? [folder] : []) : structure.folders);
  const name = folder?.name ?? structure.notebook.name;

  useDocumentTitle(t('reading.title'), folder?.name, structure.notebook.name);

  const page = useRef<HTMLElement>(null);
  const release = useRef<() => void>(() => undefined);
  const [arrived, setArrived] = useState<{ anchor: string } | null>(null);
  const arrive = (anchor: string, focus = true) => {
    const root = page.current;
    const target = root?.querySelector<HTMLElement>(`[id="${anchor}"]`);
    if (!root || !target) return;
    release.current();
    release.current = holdAt(target, root);
    // The keyboard and a screen reader go on from what was chosen.
    if (focus) target.focus({ preventScroll: true });
    setArrived({ anchor });
  };

  // The box that scrolls outlives the page, and the page of a note read here
  // is drawn at once: it would open already scrolled.
  useLayoutEffect(() => {
    const root = page.current;
    return () => {
      const box = root && scrollerOf(root);
      if (box) box.scrollTop = 0;
    };
  }, []);

  // An entry of the contents opened in a tab of its own arrives too.
  const { hash } = useLocation();
  useEffect(() => {
    if (hash.startsWith('#reading-')) arrive(hash.slice(1));
    return () => release.current();
  }, []);

  // Watched again when the notes of the page change.
  // A note or a folder that changes parent is drawn anew.
  const sequence = entries
    .map((entry) =>
      entry.kind === 'note'
        ? `${anchorOf(entry)}@${entry.note.folderId}`
        : `${anchorOf(entry)}@${entry.folder.parentId}`,
    )
    .join(' ');
  useEffect(() => (page.current ? keepPlace(page.current) : undefined), [sequence]);

  /**
   * A link to a note that is read here arrives at its text instead of opening
   * its page: the mode is for reading on, not for going from note to note. The
   * name of a note is the one that leads to its page, where it is edited. Its
   * identity is kept, or every note would draw its text again on each render.
   */
  const navigate = useNavigate();
  const followed = (address: string, from: string) => {
    const { pathname, origin } = new URL(address, window.location.href);
    const read =
      origin === window.location.origin
        ? entries.find(
            (entry) => entry.kind === 'note' && noteAddress(notebookId, entry.note.id) === pathname,
          )
        : undefined;
    if (read) {
      arrive(anchorOf(read));
      return;
    }
    keepNote(from);
    void navigate(address);
  };
  const latest = useRef(followed);
  useEffect(() => {
    latest.current = followed;
  });
  const follow = useCallback((address: string, from: string) => latest.current(address, from), []);

  if (scoped && !folder) return <p className="status">{t('common.notFound')}</p>;

  const nameOf = (entry: ReadingEntry) =>
    entry.kind === 'folder' ? entry.folder.name : (entry.note.name ?? t('note.unnamed'));

  /**
   * A folder holds what is inside it, on the page as in the notebook: the
   * notes of a folder come after its subfolders, and only what surrounds them
   * tells that they are not of the last one (#745).
   */
  const draw = (inside: readonly ReadingEntry[], inner = false): ReactNode[] => {
    const drawn: ReactNode[] = [];
    for (let at = 0; at < inside.length; at += 1) {
      const entry = inside[at]!;
      if (entry.kind === 'note') {
        drawn.push(
          <ReadingNote
            // Another note starts from a placeholder of its own.
            key={entry.note.id}
            id={anchorOf(entry)}
            notebookId={notebookId}
            note={entry.note}
            level={levelOf(entry.depth)}
            onFollow={follow}
            onLeave={keepNote}
          />,
        );
        continue;
      }
      const next = inside.findIndex((other, index) => index > at && other.depth <= entry.depth);
      const end = next === -1 ? inside.length : next;
      const Heading = `h${levelOf(entry.depth)}` as const;
      drawn.push(
        <section
          key={entry.folder.id}
          className={inner ? 'reading-folder is-inner' : 'reading-folder'}
        >
          <Heading id={anchorOf(entry)} tabIndex={-1} className="reading-folder-name">
            <FolderIcon />
            <span>{entry.folder.name}</span>
          </Heading>
          {draw(inside.slice(at + 1, end), true)}
        </section>,
      );
      at = end - 1;
    }
    return drawn;
  };

  const items = entries.map((entry): ReadingItem => ({
    anchor: anchorOf(entry),
    name: nameOf(entry),
    depth: entry.depth,
    kind: entry.kind,
  }));
  /** Down from the folder the page opens on: the bar names those over it. */
  const trailOf = (anchor: string) => {
    const entry = entries.find((each) => anchorOf(each) === anchor);
    if (!entry) return [];
    const folders =
      entry.kind === 'folder'
        ? folderTrailOf(structure.folders, entry.folder.id)
        : folderTrailForNote(structure.folders, entry.note.id);
    return folders.slice(Math.max(0, chain.length - 1)).map((each) => each.name);
  };

  return (
    <>
      <NotebookBar
        crumbs={[
          ...(folder ? folderCrumbs(notebookId, t, chain) : []),
          { label: t('reading.title') },
        ]}
      >
        {/* The PDF of what is being read, when there is something to read (#746). */}
        {entries.length > 0 ? (
          <BarLink
            icon={<PrinterIcon />}
            label={t('print.short')}
            title={folder ? t('print.openFolder') : t('print.openNotebook')}
            to={folder ? folderPdfAddress(notebookId, folder.id) : notebookPdfAddress(notebookId)}
          />
        ) : null}
      </NotebookBar>
      {items.length > 0 ? (
        <ReadingNow
          page={page}
          items={items}
          trailOf={trailOf}
          arrived={arrived}
          onArrive={arrive}
        />
      ) : null}
      <article className="content-pane is-wide reading-page" ref={page}>
        <h1 className="visually-hidden">{name}</h1>
        {entries.length === 0 ? (
          <p className="folder-empty">
            {scoped ? t('reading.emptyFolder') : t('reading.emptyNotebook')}
          </p>
        ) : null}
        {draw(entries)}
      </article>
    </>
  );
}
