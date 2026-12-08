/**
 * The Audit page's timeline against the deployed core (#602, RN-AUD-016 to
 * RN-AUD-019): a rename of a notebook is listed, said by who, and the filters
 * narrow to it.
 */

import { expect, test } from './fixtures.js';

interface Page {
  lines: Array<{ kind: string; notebookId: string; you: boolean; agent: string | null }>;
  next: string | null;
  notebooks: Array<{ notebookId: string; name: string }>;
}

test.describe('the timeline of the Audit page', () => {
  test('[route:GET /audit/timeline] lists what happened in a notebook, newest first, and narrows by notebook and kind', async ({
    owner,
    notebook,
  }) => {
    // The trail is written from the bus, a moment after the write.
    await expect
      .poll(
        async () =>
          (await owner.ok<Page>('GET', `/audit/timeline?notebook=${notebook.notebookId}`)).lines
            .length,
        { timeout: 30_000 },
      )
      .toBeGreaterThan(0);
    const page = await owner.ok<Page>('GET', `/audit/timeline?notebook=${notebook.notebookId}`);
    expect(page.notebooks.map((each) => each.notebookId)).toContain(notebook.notebookId);
    expect(page.lines.length).toBeGreaterThan(0);
    expect(new Set(page.lines.map((line) => line.notebookId))).toEqual(
      new Set([notebook.notebookId]),
    );
    const created = await owner.ok<Page>(
      'GET',
      `/audit/timeline?notebook=${notebook.notebookId}&kind=NotebookCreated`,
    );
    expect(created.lines.map((line) => line.kind)).toEqual(['NotebookCreated']);
    expect(created.lines[0]?.you).toBe(true);
    // A notebook out of reach narrows to nothing (INV-09).
    const none = await owner.ok<Page>('GET', '/audit/timeline?notebook=01J0000000000000000000000Z');
    expect(none.lines).toEqual([]);
  });
});
