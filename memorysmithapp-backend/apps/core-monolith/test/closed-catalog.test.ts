/**
 * The catalog of an installation with its community off: what was published
 * stays stored and unreachable, and comes back if the community is turned on
 * again; deleting a model notebook still takes its entry.
 */

import { describe, expect, it } from 'vitest';
import { InMemoryCatalogStore } from '@memorysmithapp/svc-portability/adapters/catalog';
import type { CatalogEntry } from '@memorysmithapp/svc-portability/domain/catalog';
import { closedCatalog, communityOf, isCommunityPath } from '../src/catalog.js';

const ENTRY: CatalogEntry = {
  publicId: '01JBQ2X0000000000000000009',
  subscriptionId: '01JBQ2X0000000000000000000',
  notebookId: '01JBQ2X0000000000000000001',
  ownerUserId: 'user-owner',
  authorName: 'Ana Pereira',
  authorEmail: 'owner@example.com',
  name: 'Licitações',
  objective: 'Follow the public procurement of one public body',
  description: 'Notices, bids and contracts',
  audience: 'Procurement analysts',
  language: 'pt-BR',
  basedOn: null,
  publishedAt: '2026-12-01T00:00:00.000Z',
  updatedAt: '2026-12-01T00:00:00.000Z',
  parameters: [],
  tags: [],
};

describe('the catalog of a community turned off', () => {
  it('finds nothing of what was published, and gives it back when the community is on', async () => {
    const store = new InMemoryCatalogStore();
    await store.put(ENTRY);
    const closed = closedCatalog(store);
    expect(await closed.get(ENTRY.publicId)).toBeNull();
    expect(await closed.list()).toEqual([]);
    expect(await store.get(ENTRY.publicId)).toEqual(ENTRY);
  });

  it('publishes nothing new, and still removes an entry when its model notebook goes', async () => {
    const store = new InMemoryCatalogStore();
    await store.put(ENTRY);
    const closed = closedCatalog(store);
    await expect(closed.put({ ...ENTRY, publicId: '01JBQ2X000000000000000000A' })).rejects.toThrow(
      /community is off/,
    );
    await closed.remove(ENTRY.publicId);
    expect(await store.list()).toEqual([]);
  });

  it('is on unless the installation says off', () => {
    expect(communityOf({})).toBe(true);
    expect(communityOf({ COMMUNITY: 'on' })).toBe(true);
    expect(communityOf({ COMMUNITY: 'off' })).toBe(false);
  });

  it('names the paths of the community, and no other', () => {
    for (const path of [
      '/public/catalog',
      '/public/catalog/01JBQ2X0000000000000000009/contents',
      '/portability/catalog/01JBQ2X0000000000000000009/notebooks',
      '/portability/models/01JBQ2X0000000000000000001/publication',
      '/access/platform/catalog/01JBQ2X0000000000000000009/withdraw',
      '/knowledge/community-tags',
      '/knowledge/community-tags/01JBQ2X0000000000000000009',
    ]) {
      expect(isCommunityPath(path)).toBe(true);
    }
    for (const path of [
      '/portability/models/01JBQ2X0000000000000000001',
      '/portability/models/01JBQ2X0000000000000000001/notebooks',
      '/public/catalogue',
      '/access/platform/subscriptions',
      '/knowledge/notebooks',
      '/knowledge/community-tagsx',
    ]) {
      expect(isCommunityPath(path)).toBe(false);
    }
  });
});
