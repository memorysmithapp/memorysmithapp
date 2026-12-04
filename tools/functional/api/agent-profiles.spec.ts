/**
 * The agent profiles of a notebook against the deployed core (#586,
 * RN-KNW-105): declared, listed, read, rewritten and deleted by whoever
 * administers the notebook, and served in its context after the Guidance. A
 * session that works as one is a case of the connector, in
 * `mcp/connector.spec.ts`.
 */

import { expect, test } from './fixtures.js';

const BODY = [
  '## Role',
  '',
  'A financial auditor of this notebook.',
  '',
  '## Knowledge context',
  '',
  'The entries of the year, folder by folder.',
  '',
  '## Behavioural constraints',
  '',
  'Reads the entries and writes opinions; never changes an entry.',
  '',
  '## Limits',
  '',
  'Stops and asks before deleting anything.',
].join('\n');

test.describe('the agent profiles of a notebook', () => {
  test('[route:GET /knowledge/notebooks/:v/agent-profiles] [route:PUT /knowledge/notebooks/:v/agent-profiles/:p] [route:GET /knowledge/notebooks/:v/agent-profiles/:p] [route:DELETE /knowledge/notebooks/:v/agent-profiles/:p] declares Smith, serves him after the Guidance, rewrites him and deletes him', async ({
    owner,
    notebook,
  }) => {
    const base = `/knowledge/notebooks/${notebook.notebookId}/agent-profiles`;
    const declared = await owner.ok<{ name: string; revision: string }>('PUT', `${base}/Smith`, {
      description: 'A financial auditor',
      content: BODY,
      baseRevision: null,
    });
    try {
      expect(declared.name).toBe('Smith');

      const listed = await owner.ok<{ profiles: Array<{ name: string; description: string }> }>(
        'GET',
        base,
      );
      expect(listed.profiles).toContainEqual(
        expect.objectContaining({ name: 'Smith', description: 'A financial auditor' }),
      );

      const read = await owner.ok<{ content: string; revision: string }>('GET', `${base}/smith`);
      expect(read.content).toBe(BODY);
      expect(read.revision).toBe(declared.revision);

      const context = await owner.call<string>(
        'GET',
        `/knowledge/notebooks/${notebook.notebookId}/context`,
      );
      const text = context.body;
      expect(text).toContain('## Agent profiles');
      expect(text).toContain('- **Smith**: A financial auditor');

      // A write that states no revision of a profile that exists is refused.
      expect(
        (await owner.call('PUT', `${base}/smith`, { description: 'x', content: BODY })).status,
      ).toBe(409);
      const rewritten = await owner.ok<{ name: string; description: string }>(
        'PUT',
        `${base}/smith`,
        { description: 'An auditor of the entries', content: BODY, baseRevision: read.revision },
      );
      expect(rewritten).toMatchObject({ name: 'Smith', description: 'An auditor of the entries' });

      // A name of two words is no profile name.
      expect(
        (
          await owner.call('PUT', `${base}/${encodeURIComponent('Agent Smith')}`, {
            description: 'x',
            content: BODY,
            baseRevision: null,
          })
        ).status,
      ).toBe(400);
    } finally {
      await owner.call('DELETE', `${base}/Smith`);
    }
    expect((await owner.call('GET', `${base}/smith`)).status).toBe(404);
    expect((await owner.call('DELETE', `${base}/smith`)).status).toBe(404);
  });
});
