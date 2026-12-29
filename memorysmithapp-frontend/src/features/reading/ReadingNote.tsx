import { Suspense, useCallback, useEffect, useRef, useState, type MouseEvent } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Link } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import { noteAddress } from '../../shared/api/note-address';
import { queryKeys } from '../../shared/api/query-keys';
import { getNote } from '../../shared/api/source';
import { NoteContent } from '../../shared/components/NoteContent';
import { SkeletonText } from '../../shared/components/Skeleton';
import { NARROW_NOTEBOOK, useMatchMedia } from '../../shared/lib/media';
import type { NoteDetail, NoteSummary } from '../../shared/types/api';
import { scrollerOf } from './scroller';

/** How far beyond the screen a note is already asked for. */
const NEAR_MARGIN = '1000px 0px';

/**
 * One note of reading mode (#745): its name, which leads to its page, over a
 * placeholder until the note comes near the screen, then the note as its page
 * draws it, its properties left out.
 */
export function ReadingNote({
  notebookId,
  note,
  level,
  id,
  onFollow,
  onLeave,
}: {
  notebookId: string;
  note: NoteSummary;
  level: 2 | 3 | 4 | 5 | 6;
  id: string;
  /** A link in the text of the note was followed. */
  onFollow: (address: string, from: string) => void;
  /** The page of the note is about to open. */
  onLeave: (from: string) => void;
}) {
  const { t } = useTranslation();
  const follow = useCallback((address: string) => onFollow(address, id), [onFollow, id]);
  const section = useRef<HTMLElement>(null);
  const [near, setNear] = useState(false);
  // A wide and a narrow window scroll different boxes.
  const narrow = useMatchMedia(NARROW_NOTEBOOK);

  useEffect(() => {
    const element = section.current;
    if (near || !element) return;
    if (typeof IntersectionObserver === 'undefined') {
      setNear(true);
      return;
    }
    const observer = new IntersectionObserver(
      (entries) => {
        if (entries.some((entry) => entry.isIntersecting)) setNear(true);
      },
      { root: scrollerOf(element), rootMargin: NEAR_MARGIN },
    );
    observer.observe(element);
    return () => observer.disconnect();
  }, [near, narrow]);

  const Heading = `h${level}` as const;

  return (
    <section
      ref={section}
      id={id}
      tabIndex={-1}
      className="reading-note"
      onClick={keepLinksInTheNote}
    >
      <Heading className="reading-note-name">
        <Link to={noteAddress(notebookId, note.id)} onClick={() => onLeave(id)}>
          {note.name ?? t('note.unnamed')}
        </Link>
      </Heading>
      {near ? (
        <LoadedNote notebookId={notebookId} noteId={note.id} onFollow={follow} />
      ) : (
        <Placeholder state="waiting" />
      )}
    </section>
  );
}

/**
 * Every note is one document here, and two may have a heading of the same
 * name, so the same id. The renderer looks for the target of an in-page link
 * inside the note the link is in; one that names nothing there is left to the
 * browser, which would go to another note's heading, so it goes nowhere.
 */
function keepLinksInTheNote(event: MouseEvent<HTMLElement>): void {
  if ((event.target as Element).closest('a[href^="#"]')) event.preventDefault();
}

function LoadedNote({
  notebookId,
  noteId,
  onFollow,
}: {
  notebookId: string;
  noteId: string;
  onFollow: (address: string) => void;
}) {
  const { t } = useTranslation();
  const note = useQuery({
    queryKey: queryKeys.note(notebookId, noteId),
    queryFn: () => getNote(notebookId, noteId),
    // What an assistant wrote since shows the next time the mode is opened
    // (#745), and the text is not read again under the person reading: a
    // whole notebook would be asked for every time the window came back.
    refetchOnMount: 'always',
    refetchOnWindowFocus: false,
    refetchOnReconnect: false,
  });

  if (note.data) return <NoteText notebookId={notebookId} note={note.data} onFollow={onFollow} />;
  if (note.isError) {
    return (
      <p className="reading-failed" role="alert" data-reading="failed">
        {t('reading.noteFailed')}
      </p>
    );
  }
  return <Placeholder state="loading" />;
}

/** The note read only: no editor, no box to tick, and nothing to write with. */
function NoteText({
  notebookId,
  note,
  onFollow,
}: {
  notebookId: string;
  note: NoteDetail;
  onFollow: (address: string) => void;
}) {
  return (
    <div data-reading="ready">
      {/* The first note brings the stylesheets of the renderer, and waits for
          them in its own place, never taking the page with it. */}
      <Suspense fallback={<Placeholder state="loading" />}>
        <NoteContent
          raw={note.raw}
          notebookId={notebookId}
          noteId={note.id}
          baseRevision={note.revision}
          writable={false}
          write={() => Promise.reject(new Error('Reading mode writes nothing.'))}
          invalidates={queryKeys.note(notebookId, note.id)}
          actions={false}
          onFollow={onFollow}
          amongOthers
        />
      </Suspense>
    </div>
  );
}

/**
 * The room a note takes until it is drawn, so the page does not collapse. Only
 * one being loaded shimmers: a large notebook has hundreds that wait.
 */
function Placeholder({ state }: { state: 'waiting' | 'loading' }) {
  return (
    <div className="reading-placeholder" data-reading={state} aria-hidden="true">
      {state === 'loading' ? <SkeletonText lines={6} /> : null}
    </div>
  );
}
