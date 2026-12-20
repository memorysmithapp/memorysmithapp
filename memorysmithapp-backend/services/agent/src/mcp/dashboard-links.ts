import { likelyMeant } from '@memorysmithapp/contracts';
import type { NotebookCheck, NoteLink } from './gateway.js';

/**
 * Links to a dashboard of the notebook, `[[dashboard:Name]]` (§5.10, #721).
 *
 * Discovery reads the link and says which dashboard a target no note answers
 * names; it reaches no dashboard (ADR-013), and a link to one is never an edge,
 * so it keeps the target pending. Knowledge keeps the dashboards. The connector
 * holds both answers, and this is where they meet: a target naming a dashboard
 * the notebook keeps leads to it, and one naming a dashboard it does not keep
 * is pending, as the page draws it. Nothing here reads a note.
 */

/** A dashboard's name as it is compared: after NFC, with case folded (§5.10). */
function dashboardKey(name: string): string {
  return name.normalize('NFC').toLowerCase();
}

/** The dashboards of a notebook by the name a link compares, each under the name it carries. */
export type KeptDashboards = ReadonlyMap<string, string>;

export function keptDashboards(
  dashboards: ReadonlyArray<{ readonly name: string }>,
): KeptDashboards {
  return new Map(dashboards.map((dashboard) => [dashboardKey(dashboard.name), dashboard.name]));
}

/** The dashboard the notebook keeps under a name a link wrote, or `null`. */
export function dashboardKept(kept: KeptDashboards, name: string): string | null {
  return kept.get(dashboardKey(name)) ?? null;
}

/** Whether any of these names a dashboard, so the notebook's dashboards are worth reading. */
export function namesADashboard(entries: ReadonlyArray<{ readonly dashboard?: string }>): boolean {
  return entries.some((entry) => entry.dashboard !== undefined);
}

/**
 * The links of a note, each naming a dashboard the notebook keeps answered as
 * that dashboard's, under the name it carries; one naming a dashboard it does
 * not keep stays pending.
 */
export function linksToDashboards(links: readonly NoteLink[], kept: KeptDashboards): NoteLink[] {
  return links.map((link) => {
    if (link.dashboard === undefined || link.resolvedBy !== 'pending') return link;
    const dashboard = dashboardKept(kept, link.dashboard);
    return dashboard === null ? link : { ...link, resolvedBy: 'dashboard', dashboard };
  });
}

/**
 * What a notebook left pending, without the links to a dashboard it keeps: they
 * lead somewhere. A link to a dashboard it does not keep stays, saying which
 * dashboard it names, and what it most likely meant is a dashboard the
 * notebook has, by the rule every pending link is read by.
 */
export function pendingWithDashboards(
  pending: NotebookCheck['pending'],
  kept: KeptDashboards,
): NotebookCheck['pending'] {
  const candidates = [...kept.values()].map((name) => ({ name, kind: 'dashboard' as const }));
  return pending.flatMap((entry) => {
    if (entry.dashboard === undefined) return [entry];
    if (dashboardKept(kept, entry.dashboard) !== null) return [];
    const meant = likelyMeant(entry.dashboard, candidates);
    return [
      {
        ...entry,
        likelyMeant: meant ? { name: meant.name, kind: meant.kind, noteId: null } : null,
      },
    ];
  });
}
