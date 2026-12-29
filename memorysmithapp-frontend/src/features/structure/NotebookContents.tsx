import { NavLink, useMatch, useNavigate } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import { notebookAddress, readingAddress } from '../../shared/api/note-address';
import { ReadingIcon } from '../../shared/components/icons';
import { Segmented } from '../../shared/components/Segmented';
import { FolderTreeSkeleton } from '../../shared/components/skeletons';
import type { FolderNode } from '../../shared/types/api';
import { readingOrder } from '../reading/reading-order';
import { FolderTree } from './FolderTree';

interface ContentsProps {
  notebookId: string;
  /** Absent while the structure loads. */
  folders?: FolderNode[] | undefined;
}

/** Whether the notebook is being read whole, and whether that is offered. */
function useReading(folders: FolderNode[] | undefined) {
  const reading = useMatch('/notebooks/:notebookId/read') !== null;
  return { reading, readable: !folders || readingOrder(folders).length > 0 || reading };
}

/**
 * The same way in where the sidebar is folded to its icons (#414), which has no
 * room for the choice: the icon alone, its name said to whoever points at it or
 * hears it.
 */
export function ReadAllRow({ notebookId, folders }: ContentsProps) {
  const { t } = useTranslation();
  const { readable } = useReading(folders);
  if (!readable) return null;
  const name = t('reading.openNotebook');
  return (
    <NavLink to={readingAddress(notebookId)} className="nav-row" title={name} aria-label={name}>
      <ReadingIcon />
    </NavLink>
  );
}

/**
 * The content of a notebook in its menu, in one of two ways (#745): its folders,
 * to open one note at a time, or the whole of it read as one text, when the
 * page is all there is and the folders leave the menu. Which one is told by the
 * address and kept nowhere, so the menu never disagrees with the page.
 */
export function NotebookContents({ notebookId, folders }: ContentsProps) {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const { reading, readable } = useReading(folders);

  return (
    <>
      {readable ? (
        <Segmented<'folders' | 'all'>
          label={t('structure.content')}
          options={[
            { value: 'folders', label: t('structure.content') },
            { value: 'all', label: t('reading.openNotebook') },
          ]}
          value={reading ? 'all' : 'folders'}
          onChange={(chosen) => {
            if (chosen === 'all' && !reading) navigate(readingAddress(notebookId));
            if (chosen === 'folders' && reading) navigate(notebookAddress(notebookId));
          }}
        />
      ) : (
        <p className="sidebar-caption">{t('structure.content')}</p>
      )}
      {/* Hidden and not taken away, so the folders come back as they were left. */}
      <div hidden={reading}>
        {folders ? (
          <FolderTree notebookId={notebookId} folders={folders} />
        ) : (
          <FolderTreeSkeleton />
        )}
      </div>
    </>
  );
}
