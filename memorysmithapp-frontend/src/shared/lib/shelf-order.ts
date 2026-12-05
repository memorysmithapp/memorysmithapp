/**
 * How a shelf is shown and ordered (#600, RN-KNW-110): Notebooks, Models and Community
 * show their items as cards or as a list, in the order the person chooses,
 * and the browser remembers both per page.
 */

export type ShelfPage = 'notebooks' | 'models' | 'community';
export type ShelfView = 'cards' | 'list';
export type ShelfOrder = 'name' | 'updated' | 'notes' | 'created';

export interface ShelfChoice {
  view: ShelfView;
  order: ShelfOrder;
  /** The order turned around: Z–A, oldest first, fewest notes first. */
  reversed: boolean;
}

/**
 * The orders each page offers: a community model holds no count of notes the
 * catalog answers, so its page orders by what the catalog carries.
 */
export const SHELF_ORDERS: Record<ShelfPage, readonly ShelfOrder[]> = {
  notebooks: ['name', 'updated', 'notes', 'created'],
  models: ['name', 'updated', 'notes', 'created'],
  community: ['name', 'updated', 'created'],
};

/** What a page shows before the person chose: the order each one always had. */
export const DEFAULT_SHELF: Record<ShelfPage, ShelfChoice> = {
  notebooks: { view: 'cards', order: 'name', reversed: false },
  models: { view: 'cards', order: 'name', reversed: false },
  community: { view: 'cards', order: 'updated', reversed: false },
};

/** A remembered choice made whole and valid for its page: a value the page no longer offers falls back. */
export function shelfChoiceOf(page: ShelfPage, remembered: unknown): ShelfChoice {
  const fallback = DEFAULT_SHELF[page];
  if (typeof remembered !== 'object' || remembered === null) return fallback;
  const { view, order, reversed } = remembered as Partial<Record<keyof ShelfChoice, unknown>>;
  return {
    view: view === 'list' || view === 'cards' ? view : fallback.view,
    order: SHELF_ORDERS[page].includes(order as ShelfOrder)
      ? (order as ShelfOrder)
      : fallback.order,
    reversed: typeof reversed === 'boolean' ? reversed : fallback.reversed,
  };
}

/** What an item is ordered by. A value nobody knows is null, and goes last whatever the direction. */
export interface ShelfKeys {
  name: string;
  updatedAt?: string | null;
  noteCount?: number | null;
  createdAt?: string | null;
}

const CROCKFORD = '0123456789ABCDEFGHJKMNPQRSTVWXYZ';

/**
 * The instant a ULID was minted, as an ISO string, or null for anything else.
 * A notebook's identifier is a ULID minted when the notebook was created (an
 * import mints a new one), so its first ten characters are its creation.
 */
export function ulidTime(id: string): string | null {
  if (!/^[0-9A-HJKMNP-TV-Z]{26}$/i.test(id)) return null;
  let ms = 0;
  for (const char of id.slice(0, 10).toUpperCase()) ms = ms * 32 + CROCKFORD.indexOf(char);
  const date = new Date(ms);
  return Number.isNaN(date.getTime()) ? null : date.toISOString();
}

/**
 * The items in the order chosen. By name as the reader's language compares
 * names, numbers by value (*Ata 2* before *Ata 10*) and accents ignored; the
 * others newest or largest first. Reversed turns the direction; an item with
 * no value for the order stays at the end either way, and a tie goes by name.
 */
export function orderShelf<T>(
  items: readonly T[],
  keysOf: (item: T) => ShelfKeys,
  order: ShelfOrder,
  reversed: boolean,
  locale: string,
): T[] {
  const collator = new Intl.Collator(locale, { sensitivity: 'base', numeric: true });
  const byName = (a: ShelfKeys, b: ShelfKeys) => collator.compare(a.name, b.name);
  const valueOf = (keys: ShelfKeys): number | null => {
    switch (order) {
      case 'updated':
        return keys.updatedAt ? Date.parse(keys.updatedAt) : null;
      case 'created':
        return keys.createdAt ? Date.parse(keys.createdAt) : null;
      case 'notes':
        return keys.noteCount ?? null;
      default:
        return null;
    }
  };
  const direction = reversed ? -1 : 1;
  return items
    .map((item) => ({ item, keys: keysOf(item) }))
    .sort((a, b) => {
      if (order === 'name') return direction * byName(a.keys, b.keys);
      const va = valueOf(a.keys);
      const vb = valueOf(b.keys);
      if (va === null || vb === null || Number.isNaN(va) || Number.isNaN(vb)) {
        const missingA = va === null || Number.isNaN(va);
        const missingB = vb === null || Number.isNaN(vb);
        if (missingA !== missingB) return missingA ? 1 : -1;
        return byName(a.keys, b.keys);
      }
      // Newest and largest first; a tie by name, A–Z whatever the direction.
      return va === vb ? byName(a.keys, b.keys) : direction * (vb - va);
    })
    .map(({ item }) => item);
}
