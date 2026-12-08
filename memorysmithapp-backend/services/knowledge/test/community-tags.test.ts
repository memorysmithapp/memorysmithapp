/**
 * A person's own tags on a model of the community (#653, RN-KNW-112): kept by
 * the model's public identifier in the person's store, beside their tags on
 * notebooks and apart from them, set from the interface only, and refused on
 * a model the catalog does not show, as if it were not there (INV-09).
 */

import { describe, expect, it } from 'vitest';
import type { DynamoDBDocumentClient } from '@aws-sdk/lib-dynamodb';
import { AgentIdentity, Authorship, SubscriptionContext } from '@memorysmithapp/kernel';
import {
  ListCommunityPersonalTags,
  SetCommunityPersonalTags,
} from '../src/application/personal-tags.js';
import { DynamoPersonalTagStore } from '../src/adapters/outbound/dynamodb/DynamoPersonalTagStore.js';
import { InMemoryPersonalTagStore } from '../src/adapters/outbound/memory/InMemoryAdapters.js';
import type { PersonalTagStore } from '../src/domain/ports/index.js';
import { authorship, expectErr, otherUser, unwrap, user } from './fixtures.js';

const SHOWN = '01JM0DE1000000000000000000';
const HIDDEN = '01JH1DDEN00000000000000000';

function build() {
  const store = new InMemoryPersonalTagStore();
  const asked: string[] = [];
  const set = new SetCommunityPersonalTags(store, async (publicId) => {
    asked.push(publicId);
    return publicId === SHOWN;
  });
  const list = new ListCommunityPersonalTags(store);
  return { store, set, list, asked };
}

describe('personal tags on a community model (#653)', () => {
  it('are set whole and listed by the public identifier', async () => {
    const { set, list } = build();
    const tags = unwrap(
      await set.execute({ publicId: SHOWN, tags: ['college'], by: authorship() }),
    );
    expect(tags).toEqual(['college']);
    unwrap(await set.execute({ publicId: SHOWN, tags: ['college', 'later'], by: authorship() }));
    expect(unwrap(await list.execute({ userId: user.value }))).toEqual([
      { publicId: SHOWN, tags: ['college', 'later'] },
    ]);
    // Nobody else's.
    expect(unwrap(await list.execute({ userId: otherUser.value }))).toEqual([]);
  });

  it('forget the model when set to none', async () => {
    const { set, list } = build();
    unwrap(await set.execute({ publicId: SHOWN, tags: ['college'], by: authorship() }));
    expect(unwrap(await set.execute({ publicId: SHOWN, tags: [], by: authorship() }))).toEqual([]);
    expect(unwrap(await list.execute({ userId: user.value }))).toEqual([]);
  });

  it('are refused to an agent: they are written from the interface only', async () => {
    const { set, list, asked } = build();
    const agent = unwrap(AgentIdentity.create('https://claude.ai/connector', 'Claude'));
    const refused = expectErr(
      await set.execute({
        publicId: SHOWN,
        tags: ['college'],
        by: Authorship.byAgent(user, agent),
      }),
    );
    expect(refused.code).toBe('FORBIDDEN');
    expect(asked).toEqual([]);
    expect(unwrap(await list.execute({ userId: user.value }))).toEqual([]);
  });

  it('answer a model the catalog does not show as not found (INV-09)', async () => {
    const { set, list } = build();
    for (const publicId of [HIDDEN, '01JNKN0WN00000000000000000']) {
      const refused = expectErr(
        await set.execute({ publicId, tags: ['college'], by: authorship() }),
      );
      expect(refused.code).toBe('NOT_FOUND');
    }
    expect(unwrap(await list.execute({ userId: user.value }))).toEqual([]);
  });
});

describe('the DynamoDB store of personal tags', () => {
  const SUBSCRIPTION = '01JS0B5CR1PT10N00000000000';

  function fake(items: Record<string, unknown>[]) {
    const sent: { name: string; input: Record<string, unknown> }[] = [];
    const db = {
      send: async (command: { constructor: { name: string }; input: Record<string, unknown> }) => {
        sent.push({ name: command.constructor.name, input: command.input });
        return { Items: items };
      },
    } as unknown as DynamoDBDocumentClient;
    const context = unwrap(
      SubscriptionContext.fromClaims({
        sub: user.value,
        subscription_id: SUBSCRIPTION,
        subscription_status: 'active',
      }),
    );
    return { store: new DynamoPersonalTagStore(context, db, 'knowledge'), sent };
  }

  it("keeps a model's tags in the person's partition of their subscription, under MODEL# (INV-01)", async () => {
    const { store, sent } = fake([]);
    await store.putOnModel(user.value, SHOWN, ['college'], '2026-12-07T00:00:00.000Z');
    await store.putOnModel(user.value, SHOWN, [], '2026-12-07T00:00:00.000Z');
    const key = { PK: `S#${SUBSCRIPTION}#PTAGS#${user.value}`, SK: `MODEL#${SHOWN}` };
    expect(sent[0]).toMatchObject({
      name: 'PutCommand',
      input: { Item: { ...key, publicId: SHOWN, tags: ['college'] } },
    });
    expect(sent[1]).toMatchObject({ name: 'DeleteCommand', input: { Key: key } });
  });

  it('lists each kind by the prefix of its sort key, never the other', async () => {
    const { store, sent } = fake([{ publicId: SHOWN, tags: ['college'] }]);
    expect(await store.listModelsOf(user.value)).toEqual([{ publicId: SHOWN, tags: ['college'] }]);
    await store.listOf(user.value);
    expect(sent.map((each) => each.input['ExpressionAttributeValues'])).toEqual([
      { ':pk': `S#${SUBSCRIPTION}#PTAGS#${user.value}`, ':kind': 'MODEL#' },
      { ':pk': `S#${SUBSCRIPTION}#PTAGS#${user.value}`, ':kind': 'NOTEBOOK#' },
    ]);
    expect(sent[0]?.input['KeyConditionExpression']).toBe('PK = :pk AND begins_with(SK, :kind)');
  });
});

describe('the in-memory store of personal tags', () => {
  it('keeps the tags on models apart from those on notebooks, per person', async () => {
    const store: PersonalTagStore = new InMemoryPersonalTagStore();
    const at = new Date(0).toISOString();
    await store.put(user.value, '01JN0TEB00K000000000000000', ['mine'], at);
    await store.putOnModel(user.value, SHOWN, ['college'], at);
    await store.putOnModel(otherUser.value, SHOWN, ['theirs'], at);

    expect(await store.listOf(user.value)).toEqual([
      { notebookId: '01JN0TEB00K000000000000000', tags: ['mine'] },
    ]);
    expect(await store.listModelsOf(user.value)).toEqual([{ publicId: SHOWN, tags: ['college'] }]);
    expect(await store.listModelsOf(otherUser.value)).toEqual([
      { publicId: SHOWN, tags: ['theirs'] },
    ]);

    await store.putOnModel(user.value, SHOWN, [], at);
    expect(await store.listModelsOf(user.value)).toEqual([]);
    expect(await store.listOf(user.value)).toHaveLength(1);
    expect(await store.listModelsOf(otherUser.value)).toHaveLength(1);
  });

  it('hands out copies, never the tags it holds', async () => {
    const store: PersonalTagStore = new InMemoryPersonalTagStore();
    const written = ['college'];
    await store.putOnModel(user.value, SHOWN, written, new Date(0).toISOString());
    written.push('changed');
    const listed = await store.listModelsOf(user.value);
    listed[0]?.tags.push('changed too');
    expect(await store.listModelsOf(user.value)).toEqual([{ publicId: SHOWN, tags: ['college'] }]);
  });
});
