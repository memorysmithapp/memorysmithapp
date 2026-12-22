/**
 * Links to a dashboard of the notebook, `[[dashboard:Name]]` (§5.10, #721).
 *
 * The renderer reads the link and asks where the dashboard of a name is;
 * Discovery, which reaches no dashboard, keeps the link pending and says which
 * dashboard it names. Both answers are completed here with the dashboards the
 * notebook keeps, compared as the specification compares them: after NFC, with
 * case folded.
 */

import { dashboardsAddress } from './note-address';

/** A dashboard's name as a link compares it (§5.10). */
function dashboardKey(name: string): string {
  return name.normalize('NFC').toLowerCase();
}

/**
 * Where a dashboard a link names is opened: the Dashboards page of the
 * notebook, open on it under the name it carries, since the page opens the one
 * whose name is exactly the one asked. A name no dashboard carries is `null`,
 * which the renderer draws as pending.
 */
export function dashboardAddressIn(
  notebookId: string,
  dashboards: ReadonlyArray<{ readonly name: string }>,
): (name: string) => string | null {
  const kept = new Map(
    dashboards.map((dashboard) => [dashboardKey(dashboard.name), dashboard.name]),
  );
  return (name) => {
    const dashboard = kept.get(dashboardKey(name));
    return dashboard === undefined ? null : dashboardsAddress(notebookId, dashboard);
  };
}

/**
 * The pending links of a notebook without those to a dashboard it keeps, which
 * lead somewhere. Until the dashboards are read, every link is left as
 * Discovery answered it.
 */
export function pendingBeyondDashboards<T extends { readonly dashboard?: string | undefined }>(
  pending: readonly T[],
  dashboards: ReadonlyArray<{ readonly name: string }> | undefined,
): T[] {
  if (!dashboards) return [...pending];
  const kept = new Set(dashboards.map((dashboard) => dashboardKey(dashboard.name)));
  return pending.filter(
    (link) => link.dashboard === undefined || !kept.has(dashboardKey(link.dashboard)),
  );
}
