/**
 * Tags of a notebook against the deployed core (#601): its own, set whole by
 * whoever administers it and listed with it, and the person's, kept in their
 * subscription and listed only to them (RN-KNW-111, RN-KNW-112).
 */

import { expect, test } from './fixtures.js';

test.describe('the tags of a notebook', () => {
  test("[route:PUT /knowledge/notebooks/:v/tags] sets the notebook's own tags, kept as written and once whatever their case, and lists them with it", async ({
    owner,
    notebook,
  }) => {
    const path = `/knowledge/notebooks/${notebook.notebookId}/tags`;
    try {
      const set = await owner.ok<{ tags: string[] }>('PUT', path, {
        tags: [' Semester : 1 ', 'semester:1', 'functional'],
      });
      expect(set.tags).toEqual(['Semester:1', 'functional']);
      const listed = await owner.ok<Array<{ notebookId: string; tags: string[] }>>(
        'GET',
        '/knowledge/notebooks',
      );
      expect(listed.find((each) => each.notebookId === notebook.notebookId)?.tags).toEqual([
        'Semester:1',
        'functional',
      ]);
      // Two colons are no tag.
      expect((await owner.call('PUT', path, { tags: ['a:b:c'] })).status).toBe(400);
    } finally {
      await owner.call('PUT', path, { tags: [] });
    }
  });

  test("[route:GET /knowledge/personal-tags] [route:PUT /knowledge/personal-tags/:v] keeps the person's own tags apart from the notebook's, and forgets them when none", async ({
    owner,
    notebook,
  }) => {
    const path = `/knowledge/personal-tags/${notebook.notebookId}`;
    try {
      const set = await owner.ok<{ tags: string[] }>('PUT', path, { tags: ['college'] });
      expect(set.tags).toEqual(['college']);
      const mine = await owner.ok<Array<{ notebookId: string; tags: string[] }>>(
        'GET',
        '/knowledge/personal-tags',
      );
      expect(mine).toContainEqual({ notebookId: notebook.notebookId, tags: ['college'] });
      // The notebook's own tags are untouched.
      const listed = await owner.ok<Array<{ notebookId: string; tags: string[] }>>(
        'GET',
        '/knowledge/notebooks',
      );
      expect(listed.find((each) => each.notebookId === notebook.notebookId)?.tags).toEqual([]);
      // A notebook nobody reaches is not there.
      expect(
        (
          await owner.call('PUT', '/knowledge/personal-tags/01J0000000000000000000000Z', {
            tags: ['x'],
          })
        ).status,
      ).toBe(404);
    } finally {
      await owner.call('PUT', path, { tags: [] });
    }
    const after = await owner.ok<Array<{ notebookId: string }>>('GET', '/knowledge/personal-tags');
    expect(after.some((each) => each.notebookId === notebook.notebookId)).toBe(false);
  });
});
