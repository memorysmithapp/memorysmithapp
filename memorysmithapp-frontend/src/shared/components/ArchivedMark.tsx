import { useTranslation } from 'react-i18next';
import { ArchiveIcon } from './icons';

/**
 * What says a note is archived beside its name in a list (#740): the outline of
 * a box for who sees it, and the word for who hears it. The colour of the name
 * is never the only sign.
 */
export function ArchivedMark() {
  const { t } = useTranslation();
  return (
    <span className="archived-mark" title={t('note.archived')}>
      <ArchiveIcon width={13} height={13} aria-hidden="true" />
      <span className="visually-hidden">{t('note.archived')}</span>
    </span>
  );
}
