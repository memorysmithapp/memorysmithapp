import { useId, useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { readTagFilter, tagKey } from '@memorysmithapp/contracts';
import { ChipSelect } from '../../shared/components/ChipSelect';
import { Segmented } from '../../shared/components/Segmented';
import type { TagMatch } from './tags';

/**
 * The filter of the shelf by tags (#601): each tag chosen narrows the list,
 * a key and a colon alone (`semester:`) takes every value of the key, and the
 * field offers the tags the shelf already carries. It is a field of chips
 * (#631), like the Audit page's, and stays on the page when no notebook has
 * a tag yet, saying how to give one, so the filter is found before it is
 * needed.
 */
export function TagFilter({
  filters,
  suggestions,
  onChange,
  match = 'all',
  onMatch,
}: {
  filters: readonly string[];
  suggestions: readonly string[];
  onChange: (filters: string[]) => void;
  /** Every tag chosen, or any of them (#645); asked only while two or more are. */
  match?: TagMatch;
  onMatch?: (match: TagMatch) => void;
}) {
  const { t } = useTranslation();
  const id = useId();
  const [refused, setRefused] = useState(false);

  // A filter written by hand, or opened from a link, is offered too, so its
  // chip has a name and the list can take it out.
  const options = useMemo(
    () => [...new Set([...suggestions, ...filters])].map((tag) => ({ value: tag, label: tag })),
    [suggestions, filters],
  );

  function write(typed: string): boolean {
    const filter = readTagFilter(typed);
    if (filter === null) {
      setRefused(true);
      return false;
    }
    if (!filters.some((each) => tagKey(each) === tagKey(filter))) onChange([...filters, filter]);
    setRefused(false);
    return true;
  }

  return (
    <div className="tag-filter" role="search" aria-labelledby={`${id}-label`}>
      <span id={`${id}-label`} className="shelf-order-label">
        {t('tags.filter')}
      </span>
      <ChipSelect
        label={t('tags.filter')}
        placeholder={t('tags.filterPlaceholder')}
        options={options}
        selected={filters}
        onChange={(next) => {
          setRefused(false);
          onChange(next);
        }}
        write={write}
        writeLabel={(typed) => t('tags.filterWritten', { tag: typed })}
        empty={suggestions.length === 0 ? t('tags.noneYet') : undefined}
        invalid={refused}
      />
      {filters.length > 1 && onMatch ? (
        <Segmented<TagMatch>
          label={t('tags.match')}
          value={match}
          onChange={onMatch}
          options={[
            { value: 'all', label: t('tags.matchAll') },
            { value: 'any', label: t('tags.matchAny') },
          ]}
        />
      ) : null}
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
    </div>
  );
}
