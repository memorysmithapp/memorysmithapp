/**
 * The outbox of a notebook, for an event another context tells about it: a
 * model notebook published and withdrawn (INV-07). It writes the item a
 * notebook transaction writes, in the notebook's partition, and nothing else.
 */

import { describe, expect, it } from 'vitest';
import type { DynamoDBDocumentClient } from '@aws-sdk/lib-dynamodb';
import { createEvent, NotebookId, SubscriptionId, ulid } from '@memorysmithapp/kernel';
import { DynamoNotebookOutbox } from '../src/adapters/outbound/dynamodb/DynamoNotebookOutbox.js';
import { authorship, unwrap } from './fixtures.js';

const subscriptionId = unwrap(SubscriptionId.fromClaim(ulid()));
const notebookId = NotebookId.generate();

function recorded() {
  const sent: Array<{ command: string; input: Record<string, unknown> }> = [];
  const db = {
    send: async (command: { constructor: { name: string }; input: Record<string, unknown> }) => {
      sent.push({ command: command.constructor.name, input: command.input });
      return {};
    },
  } as unknown as DynamoDBDocumentClient;
  return { sent, outbox: new DynamoNotebookOutbox(db, 'knowledge', subscriptionId) };
}

function published(subject: 'NOTEBOOK' | 'NOTE' = 'NOTEBOOK', subscription = subscriptionId) {
  return createEvent({
    type: 'ModelPublished',
    subscriptionId: subscription,
    subject,
    subjectId: notebookId.value,
    authorship: authorship(),
    payload: { notebookId: notebookId.value, publicId: ulid(), language: 'pt-BR' },
  });
}

describe('the outbox of a notebook', () => {
  it('writes the event as an outbox item of the notebook partition', async () => {
    const { sent, outbox } = recorded();
    const event = published();
    await outbox.publish([event]);
    expect(sent).toHaveLength(1);
    expect(sent[0]?.command).toBe('PutCommand');
    expect(sent[0]?.input['Item']).toMatchObject({
      PK: `S#${subscriptionId.value}#NOTEBOOK#${notebookId.value}`,
      SK: `EVENT#${event.eventId}`,
      entity: 'EVENT',
      type: 'ModelPublished',
      subject: 'NOTEBOOK',
      subjectId: notebookId.value,
    });
  });

  it('takes no event of another subject or another subscription', async () => {
    const { sent, outbox } = recorded();
    await expect(outbox.publish([published('NOTE')])).rejects.toThrow('events of a notebook');
    const other = unwrap(SubscriptionId.fromClaim(ulid()));
    await expect(outbox.publish([published('NOTEBOOK', other)])).rejects.toThrow('INV-01');
    expect(sent).toEqual([]);
  });
});
