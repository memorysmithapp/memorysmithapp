/**
 * The tables the notebook's graph draws (#661). A table the notebook keeps is
 * drawn whether or not anything uses it, alone when nothing does
 * (RN-DSC-069). `system-notes` is not kept: it is the notes themselves, one
 * row per note (#517), so it is drawn only where something uses it — a note
 * that shows it in a `table` block, a dashboard that draws from it — as the
 * bridge between them, and never as a node unrelated to the notes.
 */

export interface GraphTable {
  readonly id: string;
  readonly name: string;
  readonly system: boolean;
  readonly notes: readonly string[];
}

export function drawnTables<T extends GraphTable>(
  tables: readonly T[],
  dashboards: ReadonlyArray<{ readonly tables: readonly string[] }>,
): T[] {
  const used = new Set(dashboards.flatMap((dashboard) => dashboard.tables));
  return tables.filter((table) => !table.system || table.notes.length > 0 || used.has(table.id));
}
