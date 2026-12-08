/**
 * The personal tags of a subscription's people (#601), in `S#{s}#PTAGS#{user}`:
 * one item per notebook the person tagged, under `NOTEBOOK#{v}`, and one per
 * model of the community they tagged, under `MODEL#{publicId}` (#653). Setting
 * none deletes the item, so each listing holds only what carries a tag.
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
    return (await this.tagged(userId, this.keys.personalTagsOf(''))).map(({ item, tags }) => ({
      notebookId: String(item['notebookId']),
      tags,
    }));
  }

  async put(
    userId: string,
    notebookId: string,
    tags: readonly string[],
    at: string,
  ): Promise<void> {
    await this.write(
      { PK: this.keys.personalTags(userId), SK: this.keys.personalTagsOf(notebookId) },
      { entity: 'PERSONAL_TAGS', notebookId },
      tags,
      at,
    );
  }

  async listModelsOf(userId: string): Promise<{ publicId: string; tags: string[] }[]> {
    return (await this.tagged(userId, this.keys.personalTagsOfModel(''))).map(({ item, tags }) => ({
      publicId: String(item['publicId']),
      tags,
    }));
  }

  async putOnModel(
    userId: string,
    publicId: string,
    tags: readonly string[],
    at: string,
  ): Promise<void> {
    await this.write(
      { PK: this.keys.personalTags(userId), SK: this.keys.personalTagsOfModel(publicId) },
      { entity: 'PERSONAL_MODEL_TAGS', publicId },
      tags,
      at,
    );
  }

  /** The items of one kind in the person's partition, by the prefix of their sort key. */
  private async tagged(userId: string, prefix: string): Promise<{ item: Item; tags: string[] }[]> {
    const listed: { item: Item; tags: string[] }[] = [];
    let start: Record<string, unknown> | undefined;
    do {
      const page = await this.db.send(
        new QueryCommand({
          TableName: this.tableName,
          KeyConditionExpression: 'PK = :pk AND begins_with(SK, :kind)',
          ExpressionAttributeValues: { ':pk': this.keys.personalTags(userId), ':kind': prefix },
          ExclusiveStartKey: start,
        }),
      );
      for (const item of (page.Items ?? []) as Item[]) {
        const tags = Array.isArray(item['tags']) ? item['tags'].map(String) : [];
        if (tags.length > 0) listed.push({ item, tags });
      }
      start = page.LastEvaluatedKey;
    } while (start);
    return listed;
  }

  private async write(
    key: { PK: string; SK: string },
    what: Record<string, string>,
    tags: readonly string[],
    at: string,
  ): Promise<void> {
    if (tags.length === 0) {
      await this.db.send(new DeleteCommand({ TableName: this.tableName, Key: key }));
      return;
    }
    await this.db.send(
      new PutCommand({
        TableName: this.tableName,
        Item: { ...key, ...what, tags: [...tags], updatedAt: at },
      }),
    );
  }
}
