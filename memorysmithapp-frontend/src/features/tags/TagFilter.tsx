import { useId, useState, type FormEvent } from 'react';
import { useTranslation } from 'react-i18next';
import { readTagFilter, tagKey } from '@memorysmithapp/contracts';
import { CloseIcon } from '../../shared/components/icons';

/**
 * The filter of the shelf by tags (#601): each tag chosen narrows the list,
 * a key and a colon alone (`semester:`) takes every value of the key, and the
 * field offers the tags the shelf already carries.
 */
export function TagFilter({
  filters,
  suggestions,
  onChange,
}: {
  filters: readonly string[];
  suggestions: readonly string[];
  onChange: (filters: string[]) => void;
}) {
  const { t } = useTranslation();
  const id = useId();
  const [draft, setDraft] = useState('');
  const [refused, setRefused] = useState(false);

  function add(event?: FormEvent) {
    event?.preventDefault();
    if (draft.trim() === '') return;
    const filter = readTagFilter(draft);
    if (filter === null) {
      setRefused(true);
      return;
    }
    if (!filters.some((each) => tagKey(each) === tagKey(filter))) onChange([...filters, filter]);
    setDraft('');
    setRefused(false);
  }

  return (
    <form className="tag-filter" role="search" onSubmit={add}>
      <label htmlFor={`${id}-input`} className="shelf-order-label">
        {t('tags.filter')}
      </label>
      {filters.map((filter) => (
        <span key={filter} className="tag-chip is-filter">
          {filter}
          <button
            type="button"
            className="tag-chip-remove"
            aria-label={t('tags.removeFilter', { tag: filter })}
            onClick={() => onChange(filters.filter((each) => each !== filter))}
          >
            <CloseIcon />
          </button>
        </span>
      ))}
      <input
        id={`${id}-input`}
        className="tag-filter-input"
        list={`${id}-suggestions`}
        value={draft}
        placeholder={t('tags.filterPlaceholder')}
        aria-invalid={refused ? true : undefined}
        onChange={(event) => {
          const value = event.target.value;
          setDraft(value);
          setRefused(false);
          // Choosing a suggestion of the list adds it at once.
          if (suggestions.includes(value)) {
            onChange([...filters, value]);
            setDraft('');
          }
        }}
      />
      <datalist id={`${id}-suggestions`}>
        {suggestions.map((suggestion) => (
          <option key={suggestion} value={suggestion} />
        ))}
      </datalist>
      {filters.length > 0 ? (
        <button type="button" className="link-button" onClick={() => onChange([])}>
          {t('tags.clearFilters')}
        </button>
      ) : null}
      {refused ? (
        <span className="move-refusal" role="alert">
          {t('tags.filterRefused')}
        </span>
      ) : null}
    </form>
  );
}
