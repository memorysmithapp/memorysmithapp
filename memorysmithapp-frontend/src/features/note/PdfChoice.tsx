import { useCallback, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { folderPdfAddress, notebookPdfAddress, pdfAddress } from '../../shared/api/note-address';
import { Button } from '../../shared/components/Button';
import { ChevronDownIcon, PrinterIcon } from '../../shared/components/icons';
import { Menu, MenuLink } from '../../shared/components/Menu';
import { BarLink } from '../structure/NotebookBreadcrumb';

/**
 * *Generate PDF* on a note (#522, #746): one click makes the PDF of the note,
 * and the menu beside it offers its folder and the whole notebook. Every
 * choice is a link that opens the tab which becomes the file.
 */
export function PdfChoice({
  notebookId,
  noteId,
  folderId,
}: {
  notebookId: string;
  noteId: string;
  folderId: string;
}) {
  const { t } = useTranslation();
  const trigger = useRef<HTMLButtonElement>(null);
  const [open, setOpen] = useState(false);
  const close = useCallback(() => setOpen(false), []);
  // The focus goes back to what opened the menu, not to the page.
  const chosen = () => {
    trigger.current?.focus();
    close();
  };

  return (
    <div className="pdf-choice">
      <BarLink
        icon={<PrinterIcon />}
        label={t('print.short')}
        title={t('print.open')}
        to={pdfAddress(notebookId, noteId)}
      />
      <Button
        ref={trigger}
        variant="bar"
        className="pdf-choice-more"
        aria-label={t('print.more')}
        title={t('print.more')}
        aria-haspopup="menu"
        aria-expanded={open}
        onClick={() => setOpen((value) => !value)}
      >
        <ChevronDownIcon width={16} height={16} aria-hidden="true" />
      </Button>
      <Menu
        open={open}
        onClose={close}
        trigger={trigger}
        label={t('print.more')}
        title={t('print.short')}
        className="pdf-choice-menu"
      >
        <MenuLink to={folderPdfAddress(notebookId, folderId)} onSelect={chosen}>
          {t('print.folder')}
        </MenuLink>
        <MenuLink to={notebookPdfAddress(notebookId)} onSelect={chosen}>
          {t('print.notebook')}
        </MenuLink>
      </Menu>
    </div>
  );
}
