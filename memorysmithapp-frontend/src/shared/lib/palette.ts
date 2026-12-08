/**
 * The one list of colours of the product (#641), `--palette-1` onward in
 * `styles.css`, light and dark: the blue, the orange and the green of the
 * logo, then yellow, grey, and hues a person names apart. Every chart of a
 * dashboard takes it in this order, and so does the notebook graph.
 */
export const PALETTE_COLORS = 12;

/** The custom properties of the list, in its order. */
export const PALETTE_TOKENS: readonly string[] = Array.from(
  { length: PALETTE_COLORS },
  (_, at) => `--palette-${at + 1}`,
);
