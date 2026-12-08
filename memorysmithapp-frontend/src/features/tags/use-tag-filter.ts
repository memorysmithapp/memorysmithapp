import { useSearchParams } from 'react-router-dom';
import { tagMatchOf, type TagMatch } from './tags';

/**
 * The tags a shelf is filtered by (#601), and whether a card must carry all of
 * them or any (#645), in the address, so a filtered shelf is a link:
 * `?tag=semester:1&tag=college&match=any`. Taking the tags out takes the
 * match back to All. The Notebooks and the Models pages filter alike (#648).
 */
export function useTagFilter(): {
  filters: string[];
  match: TagMatch;
  /** The match a card is held to: All while fewer than two tags are chosen. */
  effective: TagMatch;
  setFilters: (next: string[], match?: TagMatch) => void;
} {
  const [search, setSearch] = useSearchParams();
  const filters = search.getAll('tag');
  const match = tagMatchOf(search.get('match'));
  const setFilters = (next: string[], nextMatch: TagMatch = match) =>
    setSearch(
      (current) => {
        const params = new URLSearchParams(current);
        params.delete('tag');
        params.delete('match');
        for (const filter of next) params.append('tag', filter);
        if (next.length > 1 && nextMatch === 'any') params.set('match', 'any');
        return params;
      },
      { replace: true },
    );
  return { filters, match, effective: filters.length > 1 ? match : 'all', setFilters };
}
