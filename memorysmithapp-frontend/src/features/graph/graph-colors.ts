import { PALETTE_COLORS } from '../../shared/lib/palette';

/**
 * The colours of the notebook graph, from the one list of the product
 * (#641): `--palette-1` onward in `styles.css`, which every chart of a
 * dashboard reads in the same order. Its first two are the blue and the
 * orange of the logo, and here they mean one thing each: the notes wear the
 * blue, and the agents' activity the orange. The kinds of node a notebook
 * keeps besides its notes — folders, files, tables, dashboards, one colour
 * each — and the attributes switched on in the gear, one colour each, take
 * the list from its third, the green, on. Once it runs out, everything else
 * wears ink.
 *
 * The order is the list's own, the same in every notebook: the folders are
 * always the green and the files always the yellow.
 */

/** The colours the graph keeps for its own meanings: the notes' blue and the activity's orange. */
const RESERVED = 2;

/** The position each kind of node takes after the reserved colours; the attributes take the next ones. */
export const KIND_SLOT = { folder: 0, file: 1, table: 2, dashboard: 3 } as const;
export const FIRST_ATTRIBUTE_SLOT = 4;

/** How many slots the list leaves the kinds and the attributes. */
export const GRAPH_SLOTS = PALETTE_COLORS - RESERVED;

/** The custom property a slot wears: a colour of the list, or ink once it ran out. */
export function slotToken(slot: number): string {
  return slot >= 0 && slot < GRAPH_SLOTS ? `--palette-${slot + RESERVED + 1}` : '--palette-none';
}

/** The lowest slot an attribute may take that no switched-on attribute holds. */
export function freeAttributeSlot(taken: Iterable<number>): number {
  const used = new Set(taken);
  let slot = FIRST_ATTRIBUTE_SLOT;
  while (used.has(slot)) slot += 1;
  return slot;
}
