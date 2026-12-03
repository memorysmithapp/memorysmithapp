/**
 * The Work sessions against the deployed core (#577), from the side of the
 * interface: a session is opened by an agent, through the connector, so the
 * person's own token opens none, reaches none it did not open, and lists the
 * sessions of a notebook it reads. The sessions themselves, opened, gated and
 * closed, are cases of the connector, in `mcp/connector.spec.ts`.
 */

import { expect, test } from './fixtures.js';

test.describe('the Work sessions, from the interface', () => {
  test('[route:POST /knowledge/work-sessions] [route:GET /knowledge/work-sessions/:w] [route:POST /knowledge/work-sessions/:w/intents] [route:POST /knowledge/work-sessions/:w/calls] [route:POST /knowledge/work-sessions/:w/finish] [route:GET /knowledge/notebooks/:v/work-sessions] opens none, reaches none it did not open, and lists those of a notebook', async ({
    owner,
    notebook,
  }) => {
    const begun = await owner.call('POST', '/knowledge/work-sessions', {
      kind: 'write-notes',
      description: 'Through the interface',
      notebooks: [notebook.notebookId],
    });
    expect(begun.status).toBe(400);

    // A session nobody opened answers as missing on every route (INV-09).
    const missing = '/knowledge/work-sessions/01JZZZZZZZZZZZZZZZZZZZZZZZ';
    expect((await owner.call('GET', missing)).status).toBe(404);
    expect(
      (
        await owner.call('POST', `${missing}/intents`, {
          kind: 'write-notes',
          description: 'More',
          notebooks: [notebook.notebookId],
        })
      ).status,
    ).toBe(404);
    expect(
      (
        await owner.call('POST', `${missing}/calls`, {
          phase: 'read',
          tool: 'get_notebook_context',
          notebook: notebook.notebookId,
        })
      ).status,
    ).toBe(404);
    expect((await owner.call('POST', `${missing}/finish`, { summary: 'Nothing' })).status).toBe(
      404,
    );

    const listed = await owner.ok<{ sessions: unknown[] }>(
      'GET',
      `/knowledge/notebooks/${notebook.notebookId}/work-sessions`,
    );
    expect(listed.sessions).toEqual([]);
  });
});
