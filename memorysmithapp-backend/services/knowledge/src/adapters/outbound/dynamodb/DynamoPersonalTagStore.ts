/**
 * The personal tags of a subscription's people (#601), in `S#{s}#PTAGS#{user}`:
 * one item per notebook the person tagged. Setting none deletes the item, so
 * the listing holds only the notebooks that carry a tag.
 */

import type { SubscriptionContext } from '@memorysmithapp/kernel';
import type { DynamoDBDocumentClient } from '@aws-sdk/lib-dynamodb';
import { DeleteCommand, PutCommand, QueryCommand } from '@aws-sdk/lib-dynamodb';
import type { PersonalTagStore } from '../../../domain/ports/index.js';
import { KnowledgeKeys } from './keys.js';
import type { Item } from './items.js';

export class DynamoPersonalTagStore implements PersonalTagStore {
  private readonly keys: KnowledgeKeys;

  constructor(
    context: SubscriptionContext,
    private readonly db: DynamoDBDocumentClient,
    private readonly tableName: string,
  ) {
    this.keys = new KnowledgeKeys(context.subscriptionId);
  }

  async listOf(userId: string): Promise<{ notebookId: string; tags: string[] }[]> {
    const listed: { notebookId: string; tags: string[] }[] = [];
    let start: Record<string, unknown> | undefined;
    do {
      const page = await this.db.send(
        new QueryCommand({
          TableName: this.tableName,
          KeyConditionExpression: 'PK = :pk',
          ExpressionAttributeValues: { ':pk': this.keys.personalTags(userId) },
          ExclusiveStartKey: start,
        }),
      );
      for (const item of (page.Items ?? []) as Item[]) {
        const tags = Array.isArray(item['tags']) ? item['tags'].map(String) : [];
        if (tags.length > 0) listed.push({ notebookId: String(item['notebookId']), tags });
      }
      start = page.LastEvaluatedKey;
    } while (start);
    return listed;
  }

  async put(
    userId: string,
    notebookId: string,
    tags: readonly string[],
    at: string,
  ): Promise<void> {
    const key = { PK: this.keys.personalTags(userId), SK: this.keys.personalTagsOf(notebookId) };
    if (tags.length === 0) {
      await this.db.send(new DeleteCommand({ TableName: this.tableName, Key: key }));
      return;
    }
    await this.db.send(
      new PutCommand({
        TableName: this.tableName,
        Item: { ...key, entity: 'PERSONAL_TAGS', notebookId, tags: [...tags], updatedAt: at },
      }),
    );
  }
}
