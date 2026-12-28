import { useEffect, useLayoutEffect, useRef, type CSSProperties, type MouseEvent } from 'react';
import { useLocation, useOutletContext, useParams } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import { folderPdfAddress, identifierOf, notebookPdfAddress } from '../../shared/api/note-address';
import { useDocumentTitle } from '../../shared/components/document-title';
import { PrinterIcon } from '../../shared/components/icons';
import { BarLink, NotebookBar, folderCrumbs } from '../structure/NotebookBreadcrumb';
import type { NotebookOutletContext } from '../structure/NotebookLayout';
import { useNotebookId } from '../structure/route-ids';
import { folderTrailOf } from '../structure/trail';
import { holdAt } from './arrival';
import { keepPlace } from './keep-place';
import { ReadingNote } from './ReadingNote';
import { scrollerOf } from './scroller';
import { readingOrder, type ReadingEntry } from './reading-order';
import './reading.css';

const anchorOf = (entry: ReadingEntry) =>
  entry.kind === 'folder' ? `reading-folder-${entry.folder.id}` : `reading-note-${entry.note.id}`;

/** Past this many entries the contents open folded, so the text is not far below them. */
const CONTENTS_OPEN = 40;

/** A folder is a heading a level above what it holds, down to the last level there is. */
const levelOf = (depth: number) => Math.min(6, depth + 2) as 2 | 3 | 4 | 5 | 6;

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
  const arrive = (anchor: string) => {
    const root = page.current;
    const target = root?.querySelector<HTMLElement>(`[id="${anchor}"]`);
    if (!root || !target) return;
    release.current();
    release.current = holdAt(target, root);
    // The keyboard and a screen reader go on from what was chosen.
    target.focus({ preventScroll: true });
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
  const sequence = entries.map(anchorOf).join(' ');
  useEffect(() => (page.current ? keepPlace(page.current) : undefined), [sequence]);

  if (scoped && !folder) return <p className="status">{t('common.notFound')}</p>;

  const choose = (anchor: string) => (event: MouseEvent) => {
    if (event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey) return;
    event.preventDefault();
    arrive(anchor);
  };
  const nameOf = (entry: ReadingEntry) =>
    entry.kind === 'folder' ? entry.folder.name : (entry.note.name ?? t('note.unnamed'));

  return (
    <>
      <NotebookBar crumbs={[...folderCrumbs(notebookId, chain), { label: t('reading.title') }]}>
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
      <article className="content-pane is-wide reading-page" ref={page}>
        <h1 className="visually-hidden">{name}</h1>
        {entries.length === 0 ? (
          <p className="folder-empty">
            {scoped ? t('reading.emptyFolder') : t('reading.emptyNotebook')}
          </p>
        ) : (
          <nav className="reading-contents" aria-label={t('reading.contents')}>
            <details open={entries.length <= CONTENTS_OPEN}>
              <summary className="reading-contents-title">{t('reading.contents')}</summary>
              <ul>
                {entries.map((entry) => (
                  <li
                    key={anchorOf(entry)}
                    className={entry.kind === 'folder' ? 'is-folder' : undefined}
                    style={{ '--reading-depth': entry.depth } as CSSProperties}
                  >
                    <a href={`#${anchorOf(entry)}`} onClick={choose(anchorOf(entry))}>
                      {nameOf(entry)}
                    </a>
                  </li>
                ))}
              </ul>
            </details>
          </nav>
        )}
        {entries.map((entry) => {
          if (entry.kind === 'note') {
            return (
              <ReadingNote
                // Another note starts from a placeholder of its own.
                key={entry.note.id}
                id={anchorOf(entry)}
                notebookId={notebookId}
                note={entry.note}
                level={levelOf(entry.depth)}
              />
            );
          }
          const Heading = `h${levelOf(entry.depth)}` as const;
          return (
            <Heading
              key={entry.folder.id}
              id={anchorOf(entry)}
              tabIndex={-1}
              className="reading-folder-name"
            >
              {entry.folder.name}
            </Heading>
          );
        })}
      </article>
    </>
  );
}
