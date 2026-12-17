/**
 * The outbox of a notebook, for an event another context tells about it: a
 * model notebook published to the community and withdrawn (INV-07). The item
 * is the one a notebook transaction writes, in the notebook's own partition,
 * so the relay carries it to the bus and the trail records it as any other.
 *
 * It writes an outbox item and nothing else: never the notebook's META
 * (INV-10), and never an event of a subject that is not a notebook.
 */

import {
  NotebookId,
  type DomainEvent,
  type EventPublisher,
  type SubscriptionId,
} from '@memorysmithapp/kernel';
import type { DynamoDBDocumentClient } from '@aws-sdk/lib-dynamodb';
import { PutCommand } from '@aws-sdk/lib-dynamodb';
import { KnowledgeKeys } from './keys.js';
import { outboxItem } from './items.js';

export class DynamoNotebookOutbox implements EventPublisher {
  private readonly keys: KnowledgeKeys;

  constructor(
    private readonly db: DynamoDBDocumentClient,
    private readonly tableName: string,
    private readonly subscriptionId: SubscriptionId,
  ) {
    this.keys = new KnowledgeKeys(subscriptionId);
  }

  async publish(events: DomainEvent[]): Promise<void> {
    for (const event of events) {
      if (event.subject !== 'NOTEBOOK') {
        throw new Error(
          `The outbox of a notebook takes events of a notebook, not of ${event.subject}`,
        );
      }
      if (event.subscriptionId.value !== this.subscriptionId.value) {
        throw new Error('An event is told in the subscription it belongs to (INV-01)');
      }
      const notebookId = NotebookId.create(event.subjectId);
      if (!notebookId.ok) throw new Error(`Not a notebook: ${event.subjectId}`);
      const pk = this.keys.notebook(notebookId.value);
      await this.db.send(
        new PutCommand({
          TableName: this.tableName,
          Item: outboxItem(event, pk, this.keys.event(event.eventId)),
        }),
      );
    }
  }
}
