import { useState } from 'react';
import { NavLink, useLocation, useMatch } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import { readingAddress, foldersAddress } from '../../shared/api/note-address';
import { ChevronRightIcon, ReadingIcon, StructureIcon } from '../../shared/components/icons';
import { FolderTreeSkeleton } from '../../shared/components/skeletons';
import type { FolderNode } from '../../shared/types/api';
import { readingOrder } from '../reading/reading-order';
import { FolderTree } from './FolderTree';

interface ContentsProps {
  notebookId: string;
  /** Absent while the structure loads. */
  folders?: FolderNode[] | undefined;
  view: ContentsView;
}

/** How the menu shows the content: all of it as one row, or its structure, open or folded. */
export interface ContentsView {
  readonly whole: boolean;
  readonly setWhole: (whole: boolean) => void;
  readonly open: boolean;
  readonly setOpen: (open: boolean) => void;
}

/**
 * The choice of a notebook, held over the sidebar because its two forms, whole
 * and folded to its icons, share it. Arriving at the whole notebook, by any way
 * in, turns the switch to it, so the row of the open page is in sight. Nothing
 * else turns it but the person, in the content itself: the page of the folders
 * is a part of the Context too, and opening it from there leaves it as it was.
 * A folder or a note unfolds the tree it is in.
 */
export function useContentsView(notebookId: string): ContentsView {
  const { pathname } = useLocation();
  const reading = useMatch('/notebooks/:notebookId/read') !== null;
  const atRoot = useMatch('/notebooks/:notebookId/folders') !== null;
  const inStructure = useInStructure();
  const [whole, setWhole] = useState(reading);
  const [open, setOpen] = useState(true);
  const [last, setLast] = useState({ pathname, notebookId });
  if (last.pathname !== pathname || last.notebookId !== notebookId) {
    setLast({ pathname, notebookId });
    if (reading) setWhole(true);
    else if (last.notebookId !== notebookId) setWhole(false);
    if (atRoot || inStructure || last.notebookId !== notebookId) setOpen(true);
  }
  return { whole, setWhole, open, setOpen };
}

/** Whether the page is a folder or a note, which the structure holds. */
function useInStructure(): boolean {
  const folder = useMatch('/notebooks/:notebookId/folders/:folderId/*');
  const note = useMatch('/notebooks/:notebookId/notes/:noteId/*');
  return folder !== null || note !== null;
}

/** Whether the notebook is being read whole, and whether that is offered. */
function useReading(folders: FolderNode[] | undefined) {
  const reading = useMatch('/notebooks/:notebookId/read') !== null;
  return { reading, readable: !folders || readingOrder(folders).length > 0 || reading };
}

/**
 * The content where the sidebar is folded to its icons (#414), which has no
 * room for the switch: an icon for each of the two ways, the same that opens
 * its row in the whole sidebar. Each opens its page, and the sidebar stays
 * folded.
 */
export function ContentsIcons({ notebookId, folders, view }: ContentsProps) {
  const { t } = useTranslation();
  const { readable } = useReading(folders);
  const root = t('structure.folders');
  const all = t('reading.openNotebook');
  return (
    <>
      <NavLink
        to={foldersAddress(notebookId)}
        end
        className="nav-row"
        title={root}
        aria-label={root}
        // Chosen here, the folders are what the menu shows once it is unfolded.
        onClick={() => view.setWhole(false)}
      >
        <StructureIcon />
      </NavLink>
      {readable ? (
        <NavLink to={readingAddress(notebookId)} className="nav-row" title={all} aria-label={all}>
          <ReadingIcon />
        </NavLink>
      ) : null}
    </>
  );
}

/**
 * The content of a notebook in its menu, in one of two ways (#745): its
 * structure, to open one folder or note at a time, or all of it, a single row
 * that opens the notebook as one text. The switch changes only the menu; the
 * page changes when a row is chosen.
 */
export function NotebookContents({ notebookId, folders, view }: ContentsProps) {
  const { t } = useTranslation();
  const { readable } = useReading(folders);
  const { whole, setWhole, open, setOpen } = view;
  const all = readable && whole;

  return (
    <>
      {readable ? (
        <div className="contents-head">
          <p className="sidebar-caption">{t('structure.content')}</p>
          <input
            type="checkbox"
            role="switch"
            className="contents-switch"
            checked={all}
            aria-label={t('structure.contentSwitch')}
            title={t('structure.contentSwitch')}
            onChange={(event) => setWhole(event.target.checked)}
          />
        </div>
      ) : (
        <p className="sidebar-caption">{t('structure.content')}</p>
      )}
      {all ? (
        <NavLink to={readingAddress(notebookId)} className="nav-row">
          <ReadingIcon />
          <span className="nav-row-label">{t('reading.openNotebook')}</span>
        </NavLink>
      ) : null}
      {/* Hidden and not taken away, so the folders come back as they were left. */}
      <div hidden={all}>
        <div className="nav-row-wrap">
          <NavLink to={foldersAddress(notebookId)} end className="nav-row">
            <StructureIcon />
            <span className="nav-row-label">{t('structure.folders')}</span>
          </NavLink>
          <button
            type="button"
            className={`nav-fold${open ? ' is-open' : ''}`}
            aria-expanded={open}
            aria-controls="notebook-tree"
            aria-label={t('structure.folders')}
            onClick={() => setOpen(!open)}
          >
            <ChevronRightIcon width={13} height={13} strokeWidth={2.2} />
          </button>
        </div>
        <div className="nav-children contents-tree" id="notebook-tree" hidden={!open}>
          {folders ? (
            <FolderTree notebookId={notebookId} folders={folders} />
          ) : (
            <FolderTreeSkeleton />
          )}
        </div>
      </div>
    </>
  );
}
