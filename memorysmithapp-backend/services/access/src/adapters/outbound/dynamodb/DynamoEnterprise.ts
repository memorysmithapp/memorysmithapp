/**
 * The enterprise subscription of an organization's installation in the access
 * table (#707, ADR-039). Every key is under it (INV-01):
 *
 * - `S#ENT / META`, the subscription, as any other's;
 * - `S#ENT / PERSON#{sub}`, one per member, naming the storage that is theirs
 *   and the name their account carries (#738).
 *
 * A member's storage is a subscription of its own, `S#{storageId}`, whose META
 * names the enterprise subscription it belongs to.
 */

import type { DynamoDBDocumentClient } from '@aws-sdk/lib-dynamodb';
import {
  GetCommand,
  PutCommand,
  QueryCommand,
  TransactWriteCommand,
  UpdateCommand,
} from '@aws-sdk/lib-dynamodb';
import { SubscriptionId, UserId, type Authorship } from '@memorysmithapp/kernel';
import type { Subscription } from '../../../domain/subscription/Subscription.js';
import type { EnterpriseMember, EnterpriseStore } from '../../../domain/ports/index.js';
import { parseSubscription, subscriptionItem } from './DynamoAccess.js';
import {
  ENTERPRISE_PARTITION,
  enterpriseMemberItem,
  outboxItemFor,
  type Item,
  type OutboxSink,
} from './items.js';

function failed(error: unknown, name: string): boolean {
  return (error as { name?: string })?.name === name;
}

function memberOf(item: Item): EnterpriseMember | null {
  const userId = UserId.create(String(item['userId']));
  const storageId = SubscriptionId.fromClaim(String(item['storageId']));
  if (!userId.ok || !storageId.ok) return null;
  return {
    userId: userId.value,
    email: String(item['email'] ?? ''),
    storageId: storageId.value,
    joinedAt: String(item['joinedAt']),
    name: typeof item['name'] === 'string' && item['name'] !== '' ? item['name'] : null,
    removedAt: item['removedAt'] ? String(item['removedAt']) : null,
  };
}

export class DynamoEnterprise implements EnterpriseStore {
  constructor(
    private readonly db: DynamoDBDocumentClient,
    private readonly tableName: string,
    private readonly outbox: OutboxSink,
  ) {}

  async find(): Promise<Subscription | null> {
    const found = await this.db.send(
      new GetCommand({ TableName: this.tableName, Key: { PK: ENTERPRISE_PARTITION, SK: 'META' } }),
    );
    return found.Item ? parseSubscription(found.Item as Item) : null;
  }

  async open(subscription: Subscription): Promise<void> {
    const events = subscription.pullEvents();
    try {
      await this.db.send(
        new TransactWriteCommand({
          TransactItems: [
            {
              Put: {
                TableName: this.tableName,
                Item: { ...subscriptionItem(subscription), memberCount: 0 },
                ConditionExpression: 'attribute_not_exists(PK)',
              },
            },
            ...events.map((event) => ({
              Put: { TableName: this.tableName, Item: outboxItemFor(event, ENTERPRISE_PARTITION) },
            })),
          ],
        }),
      );
    } catch (error) {
      // Opened by another call in the meantime: it is there, which is all this asked.
      if (failed(error, 'TransactionCanceledException')) return;
      throw error;
    }
    subscription.markPersisted();
    await this.outbox.published(events);
  }

  async members(): Promise<EnterpriseMember[]> {
    const found: EnterpriseMember[] = [];
    let start: Record<string, unknown> | undefined;
    do {
      const page = await this.db.send(
        new QueryCommand({
          TableName: this.tableName,
          KeyConditionExpression: 'PK = :pk AND begins_with(SK, :prefix)',
          ExpressionAttributeValues: { ':pk': ENTERPRISE_PARTITION, ':prefix': 'PERSON#' },
          ...(start ? { ExclusiveStartKey: start } : {}),
        }),
      );
      for (const item of (page.Items ?? []) as Item[]) {
        const member = memberOf(item);
        if (member) found.push(member);
      }
      start = page.LastEvaluatedKey;
    } while (start);
    return found;
  }

  async member(user: UserId): Promise<EnterpriseMember | null> {
    const found = await this.db.send(
      new GetCommand({
        TableName: this.tableName,
        Key: { PK: ENTERPRISE_PARTITION, SK: `PERSON#${user.value}` },
      }),
    );
    return found.Item ? memberOf(found.Item as Item) : null;
  }

  async rename(user: UserId, name: string): Promise<void> {
    try {
      await this.db.send(
        new UpdateCommand({
          TableName: this.tableName,
          Key: { PK: ENTERPRISE_PARTITION, SK: `PERSON#${user.value}` },
          UpdateExpression: 'SET #name = :name',
          // Written only to a member, and only when it changed: most sign-ins write nothing.
          ConditionExpression:
            'attribute_exists(PK) AND (attribute_not_exists(#name) OR #name <> :name)',
          ExpressionAttributeNames: { '#name': 'name' },
          ExpressionAttributeValues: { ':name': name },
        }),
      );
    } catch (error) {
      if (!failed(error, 'ConditionalCheckFailedException')) throw error;
    }
  }

  async join(member: Omit<EnterpriseMember, 'removedAt'>): Promise<void> {
    try {
      await this.db.send(
        new PutCommand({
          TableName: this.tableName,
          Item: enterpriseMemberItem(member),
          ConditionExpression: 'attribute_not_exists(PK)',
        }),
      );
    } catch (error) {
      // Recorded already: the member keeps the item they have.
      if (!failed(error, 'ConditionalCheckFailedException')) throw error;
    }
  }

  async remove(user: UserId, by: Authorship): Promise<boolean> {
    try {
      await this.db.send(
        new UpdateCommand({
          TableName: this.tableName,
          Key: { PK: ENTERPRISE_PARTITION, SK: `PERSON#${user.value}` },
          UpdateExpression:
            'SET removedAt = if_not_exists(removedAt, :at), removedBy = if_not_exists(removedBy, :by)',
          ConditionExpression: 'attribute_exists(PK)',
          ExpressionAttributeValues: { ':at': by.at.toISOString(), ':by': by.user.value },
        }),
      );
      return true;
    } catch (error) {
      if (failed(error, 'ConditionalCheckFailedException')) return false;
      throw error;
    }
  }
}
