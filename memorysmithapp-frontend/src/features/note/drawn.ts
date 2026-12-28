import type { QueryClient } from '@tanstack/react-query';

/**
 * Resolves once what arrives after the text has arrived, or after ten seconds,
 * or as long as a file of many notes is given (#746)
 * — a picture that never loads may not keep a page drawn for paper, or for an
 * agent to see, from ever being done.
 *
 * Drawn means: no request in flight (a link to a file, a transcluded note),
 * every picture decoded or failed, no diagram still drawing, and the fonts in —
 * also a face asked for only once its text arrived, as the one of a table
 * block's sort marker, which loads when the rows are drawn (#722). It has to
 * hold twice in a row, because a request that ends can start the
 * next one — a transclusion arrives and asks for the picture it embeds.
 *
 * The print page (#258) and the preview page (#260) both wait on it, so what
 * the server captures of either is the note whole.
 */
export async function whenDrawn(
  root: HTMLElement | null,
  client: QueryClient,
  wait = 10_000,
): Promise<void> {
  const deadline = Date.now() + wait;
  await document.fonts.ready;
  let quiet = 0;
  while (Date.now() < deadline) {
    const settled =
      client.isFetching() === 0 &&
      document.fonts.status !== 'loading' &&
      // A `table` block marks itself busy until its rows arrive (§7.15).
      !root?.querySelector(
        '.mermaid-loading, .attachment-loading, .skeleton, [aria-busy="true"]',
      ) &&
      [...(root?.querySelectorAll('img') ?? [])].every((image) => image.complete);
    quiet = settled ? quiet + 1 : 0;
    if (quiet >= 2) return;
    await new Promise((resolve) => setTimeout(resolve, 250));
  }
}
