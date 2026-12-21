/**
 * The community catalog (#360), against the deployed environment: a model
 * published by the owner of the second subscription of the run, found and read
 * with no account, created from by the owner of the first, and withdrawn by its
 * author; and one the operator of the installation withdraws, saying why, which
 * its author reads (RN-PRT-100). Nobody reports a model (#439).
 */

import { randomBytes } from 'node:crypto';
import { eventually } from '../support/eventually.js';
import type { Api } from '../support/api.js';
import { expect, test } from './fixtures.js';

interface PublicModel {
  publicId: string;
  name: string;
  author: string;
  licence: string;
}

/** A notebook of the publisher declared as a model. */
async function modelOf(publisher: Api, name: string): Promise<string> {
  const { notebookId } = await publisher.ok<{ notebookId: string }>(
    'POST',
    '/knowledge/notebooks',
    { name, description: 'A model of a functional case, for {{team}}' },
  );
  const { folderId } = await publisher.ok<{ folderId: string }>(
    'POST',
    `/knowledge/notebooks/${notebookId}/folders`,
    { name: 'Findings', description: 'One finding per note.' },
  );
  await publisher.ok('POST', `/knowledge/notebooks/${notebookId}/notes`, {
    folderId,
    content: '---\nname: An example finding\n---\n\nFound by {{team}}.\n',
  });
  await publisher.ok('PUT', `/portability/models/${notebookId}`, {
    objective: 'Keep the findings of one team',
    parameters: [{ name: 'team', description: 'The team', type: 'text', required: true }],
  });
  return notebookId;
}

test.describe('the community catalog', () => {
  // Where the environment keeps one; the case below checks where it keeps none.
  test.beforeEach(({ state }) => {
    test.skip(!state.community, 'This environment keeps no community (RN-PRT-097).');
  });

  test('[route:PUT /portability/models/:v/publication] [route:GET /public/catalog] [route:GET /public/catalog/:p] [route:GET /public/catalog/:p/contents] [route:GET /public/catalog/:p/history] [route:POST /portability/catalog/:p/notebooks] [route:DELETE /portability/models/:v/publication] publishes a model, which anybody finds and reads as it stands and a person signed in creates from, and withdraws it', async ({
    other,
    owner,
    anonymous,
  }) => {
    const marker = `catalog${randomBytes(4).toString('hex')}`;
    const notebookId = await modelOf(other, `Findings ${marker}`);
    let created: string | null = null;

    try {
      const published = await other.ok<PublicModel>(
        'PUT',
        `/portability/models/${notebookId}/publication`,
        { language: 'en', acceptLicence: true },
      );
      expect(published).toMatchObject({ author: 'Functional Author', licence: 'CC0-1.0' });

      // No account: found by a word of its name, read whole as it stands, with its history.
      const found = await eventually(
        'the model to be found',
        () => anonymous.ok<{ models: PublicModel[] }>('GET', `/public/catalog?q=${marker}`),
        (answer) => answer.models.length > 0,
      );
      expect(found.models.map((each) => each.publicId)).toEqual([published.publicId]);
      const read = await anonymous.call<PublicModel>(
        'GET',
        `/public/catalog/${published.publicId}`,
      );
      expect(read.status).toBe(200);
      expect(JSON.stringify(read.body)).not.toContain('@');
      const contents = await anonymous.ok<{ notes: Array<{ body: string }> }>(
        'GET',
        `/public/catalog/${published.publicId}/contents`,
      );
      expect(contents.notes[0]?.body).toContain('{{team}}');
      // When and what changed, never who (#431).
      const history = await anonymous.ok<{ changes: Array<Record<string, unknown>> }>(
        'GET',
        `/public/catalog/${published.publicId}/history`,
      );
      for (const change of history.changes) expect(change).not.toHaveProperty('agent');
      expect(JSON.stringify(history)).not.toContain('@');

      // Signed in, a notebook of the creator's own subscription.
      const started = await owner.call<{ transferId: string }>(
        'POST',
        `/portability/catalog/${published.publicId}/notebooks`,
        { name: `From the catalog ${marker}`, values: { team: 'Functional' } },
      );
      expect(started.status).toBe(202);
      const transfer = await eventually(
        'the notebook to be created',
        () =>
          owner.ok<{ status: string; notebookId: string | null }>(
            'GET',
            `/portability/transfers/${started.body.transferId}`,
          ),
        (each) => each.status !== 'running',
        { timeoutMs: 120_000 },
      );
      expect(transfer.status).toBe('ready');
      created = transfer.notebookId;

      expect(
        (await other.call('DELETE', `/portability/models/${notebookId}/publication`)).status,
      ).toBe(204);
      // The route answers past the edge here, which a withdrawal empties.
      expect((await anonymous.call('GET', `/public/catalog/${published.publicId}`)).status).toBe(
        404,
      );
      if (created) {
        expect((await owner.call('GET', `/knowledge/notebooks/${created}`)).status).toBe(200);
      }
    } finally {
      if (created) await owner.call('DELETE', `/knowledge/notebooks/${created}`);
      await other.call('DELETE', `/knowledge/notebooks/${notebookId}`);
    }
  });

  test('[route:POST /access/platform/catalog/:p/withdraw] lets the operator of the installation withdraw a published model, saying why, which its owner reads, and nobody else (RN-PRT-100)', async ({
    admin,
    other,
    owner,
    anonymous,
  }) => {
    const marker = `withdrawn${randomBytes(4).toString('hex')}`;
    const reason = `A functional case withdraws it (${marker})`;
    const notebookId = await modelOf(other, `Findings ${marker}`);

    try {
      const published = await other.ok<PublicModel>(
        'PUT',
        `/portability/models/${notebookId}/publication`,
        { language: 'en', acceptLicence: true },
      );
      const path = `/access/platform/catalog/${published.publicId}/withdraw`;

      // Nobody but the operator, the model's own author included.
      expect((await owner.call('POST', path, { reason })).status).toBe(404);
      expect((await other.call('POST', path, { reason })).status).toBe(404);
      expect((await anonymous.call('GET', `/public/catalog/${published.publicId}`)).status).toBe(
        200,
      );

      expect((await admin.call('POST', path, { reason: ' ' })).status).toBe(400);
      expect((await admin.call('POST', path, { reason })).status).toBe(204);
      expect((await anonymous.call('GET', `/public/catalog/${published.publicId}`)).status).toBe(
        404,
      );
      expect((await admin.call('POST', path, { reason })).status).toBe(404);

      // Its owner reads that the operator withdrew it, and why.
      const model = await other.ok<{
        publication: unknown;
        withdrawal: { by: string; reason: string } | null;
      }>('GET', `/portability/models/${notebookId}`);
      expect(model.publication).toBeNull();
      expect(model.withdrawal).toMatchObject({ by: 'operator', reason });

      // And the trail of the notebook keeps it, with the reason.
      const activity = await eventually(
        'the withdrawal to reach the trail of the notebook',
        () =>
          other.ok<{ entries: Array<{ type: string; payload: Record<string, unknown> }> }>(
            'GET',
            `/audit/notebooks/${notebookId}/activity`,
          ),
        (answer) => answer.entries.some((entry) => entry.type === 'ModelWithdrawnByOperator'),
      );
      expect(
        activity.entries.find((entry) => entry.type === 'ModelWithdrawnByOperator')?.payload,
      ).toMatchObject({ reason });
    } finally {
      await other.call('DELETE', `/knowledge/notebooks/${notebookId}`);
    }
  });

  test("[route:PUT /knowledge/notebooks/:v/tags] [route:GET /public/catalog] a published model carries its notebook's own tags, said again when they change, and is found by them (#651)", async ({
    other,
    anonymous,
  }) => {
    const marker = `tagged${randomBytes(4).toString('hex')}`;
    const notebookId = await modelOf(other, `Findings ${marker}`);

    try {
      const published = await other.ok<PublicModel & { tags: string[] }>(
        'PUT',
        `/portability/models/${notebookId}/publication`,
        { language: 'en', acceptLicence: true },
      );
      expect(published.tags).toEqual([]);

      // Tagged once published: the entry says the tags again, with nothing published again.
      await other.ok('PUT', `/knowledge/notebooks/${notebookId}/tags`, {
        tags: [`case:${marker}`],
      });
      const found = await eventually(
        'the model to be found by its tag',
        () =>
          anonymous.ok<{ models: Array<PublicModel & { tags: string[] }> }>(
            'GET',
            `/public/catalog?tag=case:${marker}`,
          ),
        (answer) => answer.models.length > 0,
      );
      expect(found.models.map((each) => [each.publicId, each.tags])).toEqual([
        [published.publicId, [`case:${marker}`]],
      ]);
      // Every tag asked has to answer: one it does not carry finds it nowhere.
      const unmatched = await anonymous.ok<{ models: PublicModel[] }>(
        'GET',
        `/public/catalog?tag=case:${marker}&tag=other:${marker}`,
      );
      expect(unmatched.models).toEqual([]);
    } finally {
      await other.call('DELETE', `/portability/models/${notebookId}/publication`);
      await other.call('DELETE', `/knowledge/notebooks/${notebookId}`);
    }
  });

  test("[route:GET /knowledge/community-tags] [route:PUT /knowledge/community-tags/:p] a person keeps their own tags on somebody else's model, seen by nobody else and never in the catalog (#653)", async ({
    other,
    owner,
    anonymous,
  }) => {
    const marker = `mine${randomBytes(4).toString('hex')}`;
    const notebookId = await modelOf(other, `Findings ${marker}`);
    let publicId: string | null = null;

    try {
      const published = await other.ok<PublicModel>(
        'PUT',
        `/portability/models/${notebookId}/publication`,
        { language: 'en', acceptLicence: true },
      );
      publicId = published.publicId;
      const path = `/knowledge/community-tags/${publicId}`;

      const set = await owner.ok<{ tags: string[] }>('PUT', path, {
        tags: [` Case : ${marker} `, `case:${marker}`],
      });
      expect(set.tags).toEqual([`Case:${marker}`]);
      const mine = await owner.ok<Array<{ publicId: string; tags: string[] }>>(
        'GET',
        '/knowledge/community-tags',
      );
      expect(mine).toContainEqual({ publicId, tags: [`Case:${marker}`] });

      // Nobody else's, its author's included, and the catalog never carries them.
      const theirs = await other.ok<Array<{ publicId: string }>>(
        'GET',
        '/knowledge/community-tags',
      );
      expect(theirs.some((each) => each.publicId === publicId)).toBe(false);
      const read = await anonymous.ok<{ tags: string[] }>('GET', `/public/catalog/${publicId}`);
      expect(read.tags).toEqual([]);
      const found = await anonymous.ok<{ models: PublicModel[] }>(
        'GET',
        `/public/catalog?tag=case:${marker}`,
      );
      expect(found.models).toEqual([]);

      // A model nobody published is not there.
      expect(
        (
          await owner.call('PUT', '/knowledge/community-tags/01J0000000000000000000000Z', {
            tags: ['x'],
          })
        ).status,
      ).toBe(404);

      // None forgets the model.
      const cleared = await owner.ok<{ tags: string[] }>('PUT', path, { tags: [] });
      expect(cleared.tags).toEqual([]);
      const after = await owner.ok<Array<{ publicId: string }>>('GET', '/knowledge/community-tags');
      expect(after.some((each) => each.publicId === publicId)).toBe(false);
    } finally {
      if (publicId) await owner.call('PUT', `/knowledge/community-tags/${publicId}`, { tags: [] });
      await other.call('DELETE', `/portability/models/${notebookId}/publication`);
      await other.call('DELETE', `/knowledge/notebooks/${notebookId}`);
    }
  });
});

test.describe('an environment that keeps no community (RN-PRT-097)', () => {
  test.beforeEach(({ state }) => {
    test.skip(state.community, 'This environment keeps a community.');
  });

  test('answers every path of the community as one that is not there, and keeps the models of its own', async ({
    other,
    owner,
    anonymous,
  }) => {
    const marker = `nocommunity${randomBytes(4).toString('hex')}`;
    const notebookId = await modelOf(other, `Findings ${marker}`);
    try {
      // Its own model stands, and nothing of it is published.
      expect((await other.call('GET', `/portability/models/${notebookId}`)).status).toBe(200);
      const paths: Array<[Api, string, string, unknown?]> = [
        [
          other,
          'PUT',
          `/portability/models/${notebookId}/publication`,
          { language: 'en', acceptLicence: true },
        ],
        [other, 'DELETE', `/portability/models/${notebookId}/publication`],
        [anonymous, 'GET', `/public/catalog?q=${marker}`],
        [anonymous, 'GET', '/public/catalog/01J0000000000000000000000Z'],
        [owner, 'GET', '/portability/catalog/01J0000000000000000000000Z'],
        [
          owner,
          'POST',
          '/portability/catalog/01J0000000000000000000000Z/notebooks',
          { name: marker, values: {} },
        ],
        [owner, 'GET', '/knowledge/community-tags'],
        [owner, 'PUT', '/knowledge/community-tags/01J0000000000000000000000Z', { tags: [] }],
      ];
      for (const [api, method, path, body] of paths) {
        expect(`${method} ${path} ${(await api.call(method, path, body)).status}`).toBe(
          `${method} ${path} 404`,
        );
      }
    } finally {
      await other.call('DELETE', `/knowledge/notebooks/${notebookId}`);
    }
  });
});
