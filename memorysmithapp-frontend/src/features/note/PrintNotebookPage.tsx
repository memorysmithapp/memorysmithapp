import { useEffect, useMemo, useRef, useState, type CSSProperties } from 'react';
import { useParams } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { DEFAULT_NOTEBOOK_STYLE } from '@memorysmithapp/contracts';
import {
  getNote,
  getNotebookFiles,
  getNotebookNames,
  getNotebookStructure,
} from '../../shared/api/source';
import { identifierOf } from '../../shared/api/note-address';
import { queryKeys } from '../../shared/api/query-keys';
import { NotebookIdProvider } from '../../shared/components/notebook-id';
import { NoteContent, styleOfParts } from '../../shared/components/NoteContent';
import { NoteSkeleton } from '../../shared/components/skeletons';
import { orderedProperties } from '../../shared/components/PropertyValue';
import type { NoteDetail } from '../../shared/types/api';
import { readingOrder, type ReadingEntry } from '../reading/reading-order';
import { useNotebookId } from '../structure/route-ids';
import { contentsWhere } from '../structure/style-settings';
import { folderTrailOf } from '../structure/trail';
import { whenDrawn } from './drawn';
import { paginate, unpaginate } from './paginate';
import { drawnTooLarge, notesToPrint } from './print-notes';
import { fitTables, markPropertiesAtTheEnd, usePaper, useSheetScale } from './sheet';
import './print-notebook.css';

/** How long the pictures and diagrams of many notes are waited for. */
const DRAWN_MILLIS = 30_000;

/** What goes before every id of a note, and the id its name has then. */
const idsOf = (noteId: string) => `note-${noteId}-`;
const anchorOf = (entry: ReadingEntry) =>
  entry.kind === 'folder' ? `folder-${entry.folder.id}` : `${idsOf(entry.note.id)}name`;

/**
 * A notebook, or one of its folders, laid on A4 pages (#746): the page the
 * server's browser opens to make the PDF of several notes, as `PrintNotePage`
 * is for one, and never a page of the interface. The notes come in the order
 * of reading mode, each drawn as its own PDF draws it, with one contents over
 * them all where the notebook's style prints one (RN-PRT-103).
 *
 * What is larger than the renderer lays in time is refused before it is drawn,
 * and the reason is on the element the renderer reads (`data-failure`).
 */
export function PrintNotebookPage() {
  const { t } = useTranslation();
  const notebookId = useNotebookId();
  const { folderId: segment } = useParams();
  const scoped = segment !== undefined;
  const folderId = identifierOf(segment);
  const client = useQueryClient();
  const source = useRef<HTMLDivElement>(null);
  const preview = useRef<HTMLDivElement>(null);
  const [pages, setPages] = useState<number | null>(null);
  const [tooLarge, setTooLarge] = useState(false);

  usePaper();

  const enabled = notebookId !== '' && (!scoped || folderId !== null);
  const structure = useQuery({
    queryKey: queryKeys.notebookStructure(notebookId),
    queryFn: () => getNotebookStructure(notebookId),
    enabled,
  });
  const names = useQuery({
    queryKey: queryKeys.notebookNames(notebookId),
    queryFn: () => getNotebookNames(notebookId),
    enabled,
  });
  const files = useQuery({
    queryKey: queryKeys.notebookFiles(notebookId),
    queryFn: () => getNotebookFiles(notebookId),
    enabled,
  });

  const folders = structure.data?.folders;
  const folder = folders && folderId ? (folderTrailOf(folders, folderId).at(-1) ?? null) : null;
  const entries = useMemo(
    () => readingOrder(scoped ? (folder ? [folder] : []) : (folders ?? [])),
    [scoped, folder, folders],
  );
  const notes = useQuery({
    queryKey: [...queryKeys.notebookStructure(notebookId), 'print', folderId],
    // The entries go with the notes that were read for them: a note written
    // meanwhile is in the next file, and never an entry with nothing under it.
    queryFn: async () => {
      const ids = entries.flatMap((entry) => (entry.kind === 'note' ? [entry.note.id] : []));
      const read = await notesToPrint(ids, (id) => getNote(notebookId, id));
      return read && { entries, notes: read };
    },
    enabled: structure.isSuccess,
  });

  const style = structure.data?.style ?? DEFAULT_NOTEBOOK_STYLE;
  const fit = style.printTables === 'shrink' ? 'shrink' : 'wrap';
  const orientation = style.orientation;
  const asAppendices = style.printTables === 'appendices';
  const appendixOrientation = style.appendixOrientation ?? orientation;
  const pageWord = t('print.appendixPage');
  const scale = useSheetScale(preview, orientation);

  const missing =
    !enabled || structure.isError || (scoped && structure.isSuccess && folder === null);
  // Only of a notebook that is reached: one that is not answers these too, and
  // the renderer believes the first reason the page gives.
  const failed = structure.isSuccess && [names, files, notes].some((query) => query.isError);
  const ready = [structure, names, files, notes].every((query) => query.isSuccess) && !missing;
  const notebookName = structure.data?.notebook.name;
  const title = folder?.name ?? notebookName;

  // What a browser names the PDF after.
  useEffect(() => {
    if (!title || !notebookName) return;
    const before = document.title;
    document.title = title === notebookName ? title : `${notebookName} - ${title}`;
    return () => {
      document.title = before;
    };
  }, [title, notebookName]);

  const drawing = ready && notes.data !== null;
  useEffect(() => {
    if (!drawing) return;
    let alive = true;
    void whenDrawn(source.current, client, DRAWN_MILLIS).then(async () => {
      if (!alive || !source.current || !preview.current) return;
      if (drawnTooLarge(source.current)) {
        setTooLarge(true);
        return;
      }
      fitTables(source.current, fit);
      markPropertiesAtTheEnd(source.current);
      // What follows the properties of a note is not written under them.
      for (const note of source.current.querySelectorAll('.print-note:has(.print-end)')) {
        note.nextElementSibling?.classList.add('print-opens');
      }
      const total = await paginate(
        source.current,
        preview.current,
        orientation,
        asAppendices ? { orientation: appendixOrientation, pageWord } : null,
        style.contentsPages,
      ).catch(() => 0);
      if (alive) setPages(total);
    });
    return () => {
      alive = false;
    };
  }, [
    drawing,
    client,
    fit,
    orientation,
    asAppendices,
    appendixOrientation,
    pageWord,
    style.contentsPages,
  ]);

  useEffect(() => () => unpaginate(preview.current), []);

  if (missing) return <p className="status">{t('common.notFound')}</p>;
  if (failed || pages === 0) {
    return (
      <p className="status" data-failure="FAILED">
        {t('pdf.failed')}
      </p>
    );
  }
  if (tooLarge || notes.data === null) return <p className="status" data-failure="TOO_LARGE" />;

  const printed = notes.data?.entries ?? [];
  const drawn = new Map((notes.data?.notes ?? []).map((note) => [note.id, note]));
  const nameOf = (entry: ReadingEntry) =>
    entry.kind === 'folder' ? entry.folder.name : (entry.note.name ?? t('note.unnamed'));

  // Where the notebook's style prints the contents, or nowhere (RN-KNW-097).
  const where = printed.length > 0 ? contentsWhere(style.contents, 'print') : 'none';
  const contents = (
    <nav className="print-contents" aria-label={t('reading.contents')}>
      <ul className="contents-entries">
        {printed.map((entry) => (
          <li
            key={anchorOf(entry)}
            className={`contents-item${entry.kind === 'folder' ? ' is-folder' : ''}`}
            style={{ '--print-depth': entry.depth } as CSSProperties}
          >
            <a className="contents-entry" href={`#${anchorOf(entry)}`}>
              {nameOf(entry)}
            </a>
          </li>
        ))}
      </ul>
    </nav>
  );

  return (
    <NotebookIdProvider notebookId={notebookId}>
      <div
        className="print-page"
        style={styleOfParts(style)}
        data-orientation={orientation}
        {...(asAppendices ? { 'data-appendix-orientation': appendixOrientation } : {})}
      >
        <div className="print-source" ref={source} aria-hidden="true">
          {ready ? (
            <>
              <section className="print-part content-pane">
                <h1 className="print-cover">{title}</h1>
                {printed.length === 0 ? (
                  <p>{scoped ? t('reading.emptyFolder') : t('reading.emptyNotebook')}</p>
                ) : null}
                {where === 'start' ? contents : null}
              </section>
              {printed.map((entry, index) => {
                if (entry.kind === 'folder') {
                  // A folder opens a page, and the folder it opens with stays under it.
                  const opens = index === 0 || printed[index - 1]?.kind === 'note';
                  return (
                    <section
                      key={anchorOf(entry)}
                      className={`print-part content-pane${opens ? ' print-opens' : ''}`}
                    >
                      <h1 className="print-folder" id={anchorOf(entry)}>
                        {entry.folder.name}
                      </h1>
                    </section>
                  );
                }
                const note = drawn.get(entry.note.id);
                return note ? (
                  <PrintedNote
                    key={note.id}
                    notebookId={notebookId}
                    note={note}
                    fit={fit}
                    asAppendices={asAppendices}
                  />
                ) : null;
              })}
              {where === 'end' ? (
                <section className="print-part content-pane print-opens">{contents}</section>
              ) : null}
            </>
          ) : null}
        </div>

        {pages === null ? (
          <div className="print-waiting">
            <NoteSkeleton />
          </div>
        ) : null}
        <div
          className="print-preview"
          ref={preview}
          data-pages={pages ?? undefined}
          data-ready={pages ? 'true' : undefined}
          style={{ '--preview-scale': scale } as CSSProperties}
        />
      </div>
    </NotebookIdProvider>
  );
}

/** One note of the file, its name and its properties where the notebook's style prints them. */
function PrintedNote({
  notebookId,
  note,
  fit,
  asAppendices,
}: {
  notebookId: string;
  note: NoteDetail;
  fit: 'wrap' | 'shrink';
  asAppendices: boolean;
}) {
  const { t } = useTranslation();
  return (
    <article
      className="print-part print-note content-pane"
      data-ids={idsOf(note.id)}
      data-tables={fit}
    >
      <NoteContent
        raw={note.raw}
        notebookId={notebookId}
        noteId={note.id}
        baseRevision={note.revision}
        writable={false}
        write={() => Promise.reject(new Error('A page drawn for paper writes nothing.'))}
        invalidates={queryKeys.note(notebookId, note.id)}
        actions={false}
        printing
        amongOthers
        tablesAsAppendices={asAppendices}
        header={{
          title: (
            <h1 id="name" className={note.name === null ? 'note-title note-unnamed' : 'note-title'}>
              {note.name ?? t('note.unnamed')}
            </h1>
          ),
          properties: orderedProperties(
            Object.entries(note.frontmatter).filter(([, value]) => value !== ''),
          ),
          lists: new Set(note.listProperties ?? []),
          notebookId,
          still: true,
        }}
      />
    </article>
  );
}
