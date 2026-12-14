/**
 * The tooltips the charts of a dashboard build themselves. Every value they show, from a
 * table or from the dashboard's options, is shown as text: each one is escaped before it
 * is joined to the markup the tooltip itself adds (`<br/>`). The charts build their
 * tooltips only through the functions below.
 */
export function escapeTooltip(value: unknown): string {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

/** `label: value`, the tooltip of a calendar day and of a waterfall step. */
export function labelledTooltip(label: unknown, value: unknown): string {
  return `${escapeTooltip(label)}: ${escapeTooltip(value)}`;
}

/** The tooltip of a scatter point: its label, if any, then one line per axis. */
export function pointTooltip(
  label: unknown,
  x: { name: unknown; value: unknown },
  y: { name: unknown; value: unknown },
): string {
  const head = label ? `${escapeTooltip(label)}<br/>` : '';
  return `${head}${labelledTooltip(x.name, x.value)}<br/>${labelledTooltip(y.name, y.value)}`;
}

/** The tooltip of a heatmap cell: `row · column: value`. */
export function cellTooltip(row: unknown, column: unknown, value: unknown): string {
  return `${escapeTooltip(row)} · ${labelledTooltip(column, value)}`;
}
