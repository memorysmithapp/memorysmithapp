/**
 * The search of the community catalog asks whether each author's subscription
 * grants access once, and all of them at once (#420): it used to ask them one
 * after another, so the answer waited for their sum. A model is also found by
 * the tags of its notebook (#651).
 */

import { describe, expect, it } from 'vitest';
import type { DynamoDBDocumentClient } from '@aws-sdk/lib-dynamodb';
import { tagsMatchAll } from '@memorysmithapp/contracts';
import { Authorship, UserId, ulid } from '@memorysmithapp/kernel';
import { DynamoCatalogStore, InMemoryCatalogStore } from '../src/adapters/catalog.js';
import { createPublicCatalogRoutes } from '../src/adapters/catalog-http.js';
import {
  PublishModel,
  ReadCatalogContents,
  ReadCatalogHistory,
  ReadCatalogModel,
  refreshPublication,
  SearchCatalog,
} from '../src/application/Catalog.js';
import { matches, type CatalogEntry, type CatalogStore } from '../src/domain/CommunityCatalog.js';
import type { ModelStore, NotebookModel } from '../src/domain/NotebookModel.js';

function entryOf(
  publicId: string,
  subscriptionId: string,
  updatedAt: string,
  tags: readonly string[] = [],
): CatalogEntry {
  return {
    publicId,
    subscriptionId,
    notebookId: `notebook-${publicId}`,
    ownerUserId: `user-${subscriptionId}`,
    authorName: 'Ana',
    authorEmail: 'ana@example.com',
    name: `Model ${publicId}`,
    objective: 'Procurement',
    description: '',
    audience: '',
    language: 'pt-BR',
    basedOn: null,
    publishedAt: updatedAt,
    updatedAt,
    parameters: [],
    tags,
  };
}

describe('the search of the catalog', () => {
  it('asks each subscription once, all at once, and keeps out a suspended one', async () => {
    const entries = [
      entryOf('m1', 'sub-a', '2026-11-01T00:00:00.000Z'),
      entryOf('m2', 'sub-b', '2026-11-03T00:00:00.000Z'),
      entryOf('m3', 'sub-a', '2026-11-02T00:00:00.000Z'),
      entryOf('m4', 'sub-c', '2026-11-04T00:00:00.000Z'),
    ];
    const asked: string[] = [];
    let asking = 0;
    let mostAtOnce = 0;
    const search = new SearchCatalog({
      catalog: { list: async () => entries } as unknown as CatalogStore,
      access: {
        grants: async (subscriptionId: string) => {
          asked.push(subscriptionId);
          asking += 1;
          mostAtOnce = Math.max(mostAtOnce, asking);
          await new Promise((resolve) => setTimeout(resolve, 5));
          asking -= 1;
          return subscriptionId !== 'sub-b';
        },
      },
    });

    const found = await search.execute({ text: '', language: null });

    // The newest first, the suspended author's model left out (RN-SUB-007).
    expect(found.models.map((model) => model.publicId)).toEqual(['m4', 'm3', 'm1']);
    expect(found.next).toBeNull();
    expect([...asked].sort()).toEqual(['sub-a', 'sub-b', 'sub-c']);
    expect(mostAtOnce).toBe(3);
  });

  it('answers a page at a time, the newest published first, with where the next starts (#432)', async () => {
    const entries = Array.from({ length: 5 }, (_, at) =>
      entryOf(`m${at}`, 'sub-a', `2026-11-0${at + 1}T00:00:00.000Z`),
    );
    const search = new SearchCatalog({
      catalog: { list: async () => entries } as unknown as CatalogStore,
      access: { grants: async () => true },
    });

    const first = await search.execute({ text: '', language: null, limit: 2 });
    expect(first.models.map((model) => model.publicId)).toEqual(['m4', 'm3']);
    const second = await search.execute({ text: '', language: null, limit: 2, cursor: first.next });
    expect(second.models.map((model) => model.publicId)).toEqual(['m2', 'm1']);
    const last = await search.execute({ text: '', language: null, limit: 2, cursor: second.next });
    expect(last.models.map((model) => model.publicId)).toEqual(['m0']);
    expect(last.next).toBeNull();
    // Every page says how many there are in all (#438).
    expect([first.total, second.total, last.total]).toEqual([5, 5, 5]);
  });
});

describe('the tags of a published model (#651)', () => {
  const tagged = entryOf('m1', 'sub-a', '2026-11-01T00:00:00.000Z', [
    'Environment:Production',
    'licitação',
  ]);
  const filter = (filters: string[]) => (tags: readonly string[]) => tagsMatchAll(filters, tags);

  it('finds a model by a word of its tags, as by a word of its name', () => {
    expect(matches(tagged, { text: 'licitacao', language: null })).toBe(true);
    expect(matches(tagged, { text: 'production procurement', language: null })).toBe(true);
    expect(matches(tagged, { text: 'staging', language: null })).toBe(false);
  });

  it('finds a model only when it carries every tag asked, a key alone answering every value', () => {
    const asked = (filters: string[]) =>
      matches(tagged, { text: '', language: null, tagged: filter(filters) });
    expect(asked(['environment:production'])).toBe(true);
    expect(asked(['environment:'])).toBe(true);
    expect(asked(['environment:', 'Licitação'])).toBe(true);
    expect(asked(['environment:staging'])).toBe(false);
    expect(asked(['environment:', 'school'])).toBe(false);
    expect(asked(['region:'])).toBe(false);
    // Text and tags together: both have to answer.
    expect(
      matches(tagged, { text: 'procurement', language: null, tagged: filter(['environment:']) }),
    ).toBe(true);
    expect(
      matches(tagged, { text: 'contracts', language: null, tagged: filter(['environment:']) }),
    ).toBe(false);
    // An entry said before the tags carries none, and answers no tag.
    expect(
      matches(entryOf('m0', 'sub-a', '2026-10-01T00:00:00.000Z'), {
        text: '',
        language: null,
        tagged: filter(['environment:']),
      }),
    ).toBe(false);
  });

  it('answers the tags asked on the public route, `tag=` once each, and refuses what is no tag', async () => {
    const catalog = new InMemoryCatalogStore();
    await catalog.put(tagged);
    await catalog.put(entryOf('m2', 'sub-a', '2026-11-02T00:00:00.000Z', ['school']));
    const reading = { catalog, access: { grants: async () => true } };
    const routes = createPublicCatalogRoutes({
      search: () => new SearchCatalog(reading),
      readModel: () => new ReadCatalogModel(reading),
      readContents: () => new ReadCatalogContents({ ...reading, readingOf: () => ({}) as never }),
      readHistory: () => new ReadCatalogHistory({ ...reading, readingOf: () => ({}) as never }),
    });
    const found = async (query: string) =>
      (
        (await (await routes.request(`/?${query}`)).json()) as {
          models: Array<{ publicId: string; tags: string[] }>;
        }
      ).models;

    expect(
      (await found('tag=environment:&tag=licita%C3%A7%C3%A3o')).map((model) => model.publicId),
    ).toEqual(['m1']);
    expect(await found('tag=environment:staging')).toEqual([]);
    expect((await found('')).map((model) => [model.publicId, model.tags])).toEqual([
      ['m2', ['school']],
      ['m1', ['Environment:Production', 'licitação']],
    ]);
    expect((await routes.request('/?tag=a:b:c')).status).toBe(400);
  });

  it('reads an entry said before the tags as carrying none', async () => {
    const old = {
      PK: 'CATALOG',
      SK: 'MODEL#m0',
      publicId: 'm0',
      subscriptionId: 'sub-a',
      notebookId: 'notebook-m0',
      name: 'Old model',
      publishedAt: '2026-10-01T00:00:00.000Z',
    };
    const store = new DynamoCatalogStore(
      { send: async () => ({ Item: old, Items: [old] }) } as unknown as DynamoDBDocumentClient,
      'portability',
    );
    expect((await store.get('m0'))?.tags).toEqual([]);
    expect((await store.list())[0]?.tags).toEqual([]);
  });

  it("keeps the notebook's own tags at publish, and says them again when they change", async () => {
    let tags: readonly string[] = ['school', 'environment:production'];
    let name = 'Licitações';
    let held = {
      notebookId: 'notebook-1',
      objective: 'Procurement',
      description: '',
      audience: '',
      parameters: [],
      basedOn: null,
      ownerUserId: 'user-a',
      declaredAt: '2026-11-01T00:00:00.000Z',
      updatedAt: '2026-11-01T00:00:00.000Z',
      licenceAcceptedAt: null,
      publicId: null,
    } as unknown as NotebookModel;
    const models = {
      get: async () => held,
      put: async (model: NotebookModel) => {
        held = model;
      },
    } as unknown as ModelStore;
    const notebooks = { own: async () => ({ name, noteCount: 1, tags }) };
    const catalog = new InMemoryCatalogStore();
    const published = await new PublishModel(
      {
        models,
        notebooks,
        catalog,
        cache: { invalidate: async () => undefined },
        events: { publish: async () => undefined },
      },
      { subscriptionId: ulid(), userId: 'user-a', isOwner: true },
    ).execute({
      notebookId: 'notebook-1',
      language: 'pt-BR',
      acceptLicence: true,
      author: { name: 'Ana', email: 'ana@example.com' },
      by: Authorship.byHuman(
        (() => {
          const user = UserId.create('user-a');
          if (!user.ok) throw new Error('a user id');
          return user.value;
        })(),
      ),
    });
    expect(published.ok && published.value.tags).toEqual(['school', 'environment:production']);

    tags = ['college'];
    name = 'Licitações públicas';
    await refreshPublication({ models, notebooks, catalog }, 'notebook-1');
    const [entry] = await catalog.list();
    expect(entry?.tags).toEqual(['college']);
    expect(entry?.name).toBe('Licitações públicas');
  });
});
