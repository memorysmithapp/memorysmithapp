/**
 * The thesis of the product, across its surfaces: a notebook carries its own
 * instructions, an agent that reads them writes the way its owner would, a
 * person reads what the agent wrote and acts on it, and the record of the note
 * keeps both of them apart.
 */

import { expect, test } from '@playwright/test';
import { apiToken } from '../support/accounts.js';
import { Api } from '../support/api.js';
import { readConnectorToken } from '../support/connector-state.js';
import { eventually } from '../support/eventually.js';
import { beginWork, callTool, connectAgent, parsed, sessionOf } from '../support/mcp.js';
import { readState } from '../support/state.js';
import { openAs, writeNotebook } from '../web/fixtures.js';

test('an agent writes by the Guidance and the Template in a Work session, a person ticks a box on the web, sees the session, and the history names both', async ({
  page,
}) => {
  const state = readState();
  const connector = readConnectorToken();
  const owner = new Api(state.surfaces.api, await apiToken(state, state.accounts.owner));
  const notebook = await writeNotebook(owner, state);

  const agent = await connectAgent(state.surfaces.mcp, connector.accessToken);
  try {
    // The agent declares its work, then reads before it writes, in the
    // session: the skill write-notes (#659), the Guidance, the folder, its
    // Template (#577).
    const session = sessionOf(
      await beginWork(agent, {
        kind: 'write-notes',
        description: 'Write the finding the person described',
        notebooks: [notebook.notebookId],
      }),
    );
    expect(session).not.toBeNull();
    const skill = await callTool(agent, 'get_skill', { name: 'write-notes', session });
    expect(skill.isError).toBeFalsy();
    const context = await callTool(agent, 'get_notebook_context', {
      notebook: notebook.notebookId,
      session,
    });
    expect(context.text).toContain('say how it was verified');
    const template = await callTool(agent, 'get_template', {
      notebook: notebook.notebookId,
      folder: notebook.folderId,
      session,
    });
    expect(template.text).toContain('## Verification');

    const written = parsed<{ noteId: string }>(
      await callTool(agent, 'create_note', {
        notebook: notebook.notebookId,
        folder: notebook.folderId,
        content:
          '---\nname: Agent finding\n---\n\n## Finding\n\nThe agent found it.\n\n## Verification\n\n- [ ] reproduced by a person\n',
        session,
      }),
    );
    const finished = await callTool(agent, 'finish_work', {
      session,
      summary: 'Wrote the finding, with its verification left to a person.',
    });
    expect(finished.text).toContain(': done');

    // A person reads it on the web, and ticks the box the agent left.
    await openAs(page, state, state.accounts.owner, 'en_US');
    await page.goto(notebook.page(`/notes/${written.noteId.toLowerCase()}`));
    await expect(page.getByRole('heading', { level: 1, name: 'Agent finding' })).toBeVisible();
    await page
      .locator('li.task-item', { hasText: 'reproduced by a person' })
      .getByRole('checkbox')
      .check();
    await expect(page.locator('.write-status')).toHaveAttribute('data-state', 'saved', {
      timeout: 15_000,
    });

    // And the notebook shows the session the agent worked in, done (RN-KNW-103).
    await page.goto(notebook.page('#overview-sessions'));
    const card = page.locator('#overview-panel .work-session').first();
    await expect(card).toContainText('Done');
    await expect(card).toContainText('Write the finding the person described');
    await expect(card).toContainText('create_note');

    // The record keeps them apart: the same person, once through the connector.
    const history = await eventually(
      'both writes in the history of the note',
      async () =>
        parsed<Array<{ revision: string | null; userId: string; agentClientId: string | null }>>(
          await callTool(agent, 'note_history', {
            notebook: notebook.notebookId,
            note: written.noteId,
          }),
        ),
      (answer) => answer.filter((entry) => entry.revision !== null).length >= 2,
    );
    const writes = history.filter((entry) => entry.revision !== null);
    expect(writes[0]?.agentClientId).toBe(connector.clientId);
    expect(writes[writes.length - 1]?.agentClientId).toBeNull();
    expect(writes[0]?.userId).toBe(writes[writes.length - 1]?.userId);
  } finally {
    await agent.close();
  }
});
