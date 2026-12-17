/**
 * The tags of the shelf (#601): the notebook's own and the person's, read
 * together for a filter, and what the filter offers to choose from.
 */

import { useQuery } from '@tanstack/react-query';
import { tagKey, tagMatches, tagsMatchAll } from '@memorysmithapp/contracts';
import { listCommunityTags, listPersonalTags } from '../../shared/api/source';
import { queryKeys } from '../../shared/api/query-keys';
import { communityOn } from '../../shared/config/runtime-config';

/** The person's own tags, by notebook. */
export function usePersonalTags(): ReadonlyMap<string, string[]> {
  const query = useQuery({ queryKey: queryKeys.personalTags(), queryFn: listPersonalTags });
  return new Map((query.data ?? []).map((entry) => [entry.notebookId, entry.tags]));
}

/**
 * The person's own tags, by community model (#653); none, and never asked, on
 * an installation with its community off.
 */
export function useCommunityTags(): ReadonlyMap<string, string[]> {
  const query = useQuery({
    queryKey: queryKeys.communityTags(),
    queryFn: listCommunityTags,
    enabled: communityOn(),
  });
  return new Map((query.data ?? []).map((entry) => [entry.publicId, entry.tags]));
}

/** Whether a notebook must carry every tag chosen, or one of them is enough (#645). */
export type TagMatch = 'all' | 'any';

/** The match an address asks for: `match=any`, and all otherwise. */
export function tagMatchOf(written: string | null): TagMatch {
  return written === 'any' ? 'any' : 'all';
}

/**
 * Whether a notebook answers the filters, by a tag of its own or one of the
 * person's: every one of them, or, when the person chose Any (#645), one.
 */
export function answersFilters(
  filters: readonly string[],
  own: readonly string[],
  personal: readonly string[],
  match: TagMatch = 'all',
): boolean {
  const tags = [...own, ...personal];
  if (match === 'any') return filters.some((filter) => tags.some((tag) => tagMatches(filter, tag)));
  return tagsMatchAll(filters, tags);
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
