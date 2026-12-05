import { useTranslation } from 'react-i18next';

/**
 * The tags of a card (#601): the notebook's own, and the person's apart from
 * them, so its reader knows nobody else sees those.
 */
export function TagChips({
  own,
  personal = [],
}: {
  own: readonly string[];
  personal?: readonly string[];
}) {
  const { t } = useTranslation();
  if (own.length === 0 && personal.length === 0) return null;
  return (
    <ul className="tag-chips" aria-label={t('tags.label')}>
      {own.map((tag) => (
        <li key={`own-${tag}`} className="tag-chip">
          {tag}
        </li>
      ))}
      {personal.map((tag) => (
        <li key={`mine-${tag}`} className="tag-chip is-personal" title={t('tags.personalHint')}>
          <span className="visually-hidden">{t('tags.personal')}: </span>
          {tag}
        </li>
      ))}
    </ul>
  );
}
