/**
 * The tags of the shelf (#601): the notebook's own and the person's, read
 * together for a filter, and what the filter offers to choose from.
 */

import { useQuery } from '@tanstack/react-query';
import { tagKey, tagsMatchAll } from '@memorysmithapp/contracts';
import { listPersonalTags } from '../../shared/api/source';
import { queryKeys } from '../../shared/api/query-keys';

/** The person's own tags, by notebook. */
export function usePersonalTags(): ReadonlyMap<string, string[]> {
  const query = useQuery({ queryKey: queryKeys.personalTags(), queryFn: listPersonalTags });
  return new Map((query.data ?? []).map((entry) => [entry.notebookId, entry.tags]));
}

/** Whether a notebook answers every filter, by a tag of its own or one of the person's. */
export function answersFilters(
  filters: readonly string[],
  own: readonly string[],
  personal: readonly string[],
): boolean {
  return tagsMatchAll(filters, [...own, ...personal]);
}

/**
 * What a filter offers: every tag on the shelf, once whatever its case, and
 * the key of each key:value with a colon alone (`semester:`), which every
 * value of the key answers. Those already chosen are left out.
 */
export function filterSuggestions(
  tags: readonly string[],
  chosen: readonly string[],
  locale: string,
): string[] {
  const taken = new Set(chosen.map(tagKey));
  const offered = new Map<string, string>();
  for (const tag of tags) {
    const colon = tag.indexOf(':');
    for (const each of colon > 0 ? [`${tag.slice(0, colon)}:`, tag] : [tag]) {
      const key = tagKey(each);
      if (!taken.has(key) && !offered.has(key)) offered.set(key, each);
    }
  }
  const collator = new Intl.Collator(locale, { sensitivity: 'base', numeric: true });
  return [...offered.values()].sort((a, b) => collator.compare(a, b));
}
