/**
 * The free subscription of the open edition in the access table (#705).
 *
 * Every key is under the free subscription (INV-01) but the person's link,
 * which is exception 1:
 *
 * - `S#FREE / META`, the subscription, as any other's;
 * - `S#FREE / FREE`, its settings and its seats, out of the META item, which
 *   the aggregate rewrites whole;
 * - `S#FREE / PERSON#{sub}`, one per person holding a seat, written and
 *   deleted with the link in one transaction;
 * - `S#FREE / DAY#{day}#USER#{sub}`, the requests of a person in a day, gone
 *   by the table's TTL two days later.
 */

import type { DynamoDBDocumentClient } from '@aws-sdk/lib-dynamodb';
import {
  DeleteCommand,
  GetCommand,
  PutCommand,
  QueryCommand,
  TransactWriteCommand,
  UpdateCommand,
} from '@aws-sdk/lib-dynamodb';
import { FREE_SUBSCRIPTION_ID } from '@memorysmithapp/contracts';
import { SubscriptionId, UserId } from '@memorysmithapp/kernel';
import type { Subscription } from '../../../domain/subscription/Subscription.js';
import type {
  FreePerson,
  FreeSettings,
  FreeSubscriptionStore,
  Invitation,
  InvitationStore,
} from '../../../domain/ports/index.js';
import { subscriptionItem } from './DynamoAccess.js';
import { outboxItemFor, type Item, type OutboxSink } from './items.js';

const PARTITION = `S#${FREE_SUBSCRIPTION_ID}`;
const SETTINGS = { PK: PARTITION, SK: 'FREE' };
/** How long the count of a day is kept: past the day, and the TTL sweeps it later still. */
const DAY_SECONDS = 2 * 24 * 60 * 60;

function cancelled(error: unknown): boolean {
  return (error as { name?: string })?.name === 'TransactionCanceledException';
}

function conditionFailed(error: unknown): boolean {
  return (error as { name?: string })?.name === 'ConditionalCheckFailedException';
}

export class DynamoFreeSubscription implements FreeSubscriptionStore {
  constructor(
    private readonly db: DynamoDBDocumentClient,
    private readonly tableName: string,
    private readonly outbox: OutboxSink,
  ) {}

  async settings(): Promise<FreeSettings | null> {
    const found = await this.db.send(new GetCommand({ TableName: this.tableName, Key: SETTINGS }));
    const item = found.Item as Item | undefined;
    if (!item) return null;
    const number = (value: unknown): number | null =>
      typeof value === 'number' && Number.isFinite(value) ? value : null;
    const waiting = item['waiting'];
    return {
      dailyLimit: number(item['dailyLimit']),
      seatCeiling: number(item['seatCeiling']),
      seatsTaken: number(item['taken']) ?? 0,
      waiting: waiting instanceof Set ? [...(waiting as Set<string>)] : [],
    };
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
            {
              Put: {
                TableName: this.tableName,
                Item: { ...SETTINGS, entity: 'FREE', taken: 0 },
                ConditionExpression: 'attribute_not_exists(PK)',
              },
            },
            ...events.map((event) => ({
              Put: { TableName: this.tableName, Item: outboxItemFor(event, PARTITION) },
            })),
          ],
        }),
      );
    } catch (error) {
      // Opened by another call in the meantime: it is there, which is all this asked.
      if (cancelled(error)) return;
      throw error;
    }
    subscription.markPersisted();
    await this.outbox.published(events);
  }

  async setLimits(limits: {
    readonly dailyLimit?: number | null;
    readonly seatCeiling?: number | null;
  }): Promise<void> {
    const set: string[] = [];
    const remove: string[] = [];
    const values: Record<string, unknown> = {};
    for (const [name, value] of Object.entries(limits)) {
      if (value === undefined) continue;
      if (value === null) remove.push(name);
      else {
        set.push(`${name} = :${name}`);
        values[`:${name}`] = value;
      }
    }
    if (set.length === 0 && remove.length === 0) return;
    await this.db.send(
      new UpdateCommand({
        TableName: this.tableName,
        Key: SETTINGS,
        UpdateExpression: [
          set.length ? `SET ${set.join(', ')}` : '',
          remove.length ? `REMOVE ${remove.join(', ')}` : '',
        ]
          .filter(Boolean)
          .join(' '),
        ConditionExpression: 'attribute_exists(PK)',
        ...(Object.keys(values).length ? { ExpressionAttributeValues: values } : {}),
      }),
    );
  }

  async claimSeat(user: UserId, at: string): Promise<'claimed' | 'full'> {
    try {
      await this.db.send(
        new TransactWriteCommand({
          TransactItems: [
            {
              Update: {
                TableName: this.tableName,
                Key: SETTINGS,
                UpdateExpression: 'ADD taken :one DELETE waiting :user',
                ConditionExpression:
                  'attribute_exists(PK) AND (attribute_not_exists(seatCeiling) OR taken < seatCeiling)',
                ExpressionAttributeValues: { ':one': 1, ':user': new Set([user.value]) },
              },
            },
            {
              Put: {
                TableName: this.tableName,
                Item: {
                  PK: PARTITION,
                  SK: `PERSON#${user.value}`,
                  entity: 'FREE_PERSON',
                  userId: user.value,
                  joinedAt: at,
                },
                ConditionExpression: 'attribute_not_exists(PK)',
              },
            },
            {
              Put: {
                TableName: this.tableName,
                Item: {
                  PK: `USER#${user.value}`,
                  SK: `SUB#${FREE_SUBSCRIPTION_ID}`,
                  entity: 'LINK',
                  subscriptionId: FREE_SUBSCRIPTION_ID,
                  isOwner: false,
                  isDefault: true,
                  joinedAt: at,
                },
              },
            },
          ],
        }),
      );
      return 'claimed';
    } catch (error) {
      if (!cancelled(error)) throw error;
    }
    await this.db.send(
      new UpdateCommand({
        TableName: this.tableName,
        Key: SETTINGS,
        UpdateExpression: 'ADD waiting :user',
        ConditionExpression: 'attribute_exists(PK)',
        ExpressionAttributeValues: { ':user': new Set([user.value]) },
      }),
    );
    return 'full';
  }

  async leave(user: UserId): Promise<boolean> {
    try {
      await this.db.send(
        new TransactWriteCommand({
          TransactItems: [
            {
              Delete: {
                TableName: this.tableName,
                Key: { PK: PARTITION, SK: `PERSON#${user.value}` },
                ConditionExpression: 'attribute_exists(PK)',
              },
            },
            {
              Delete: {
                TableName: this.tableName,
                Key: { PK: `USER#${user.value}`, SK: `SUB#${FREE_SUBSCRIPTION_ID}` },
              },
            },
            {
              Update: {
                TableName: this.tableName,
                Key: SETTINGS,
                UpdateExpression: 'ADD taken :less',
                ExpressionAttributeValues: { ':less': -1 },
              },
            },
          ],
        }),
      );
      return true;
    } catch (error) {
      if (!cancelled(error)) throw error;
    }
    // No seat, but a link left over by hand still goes.
    await this.db.send(
      new DeleteCommand({
        TableName: this.tableName,
        Key: { PK: `USER#${user.value}`, SK: `SUB#${FREE_SUBSCRIPTION_ID}` },
      }),
    );
    return false;
  }

  async people(): Promise<FreePerson[]> {
    const people: FreePerson[] = [];
    let start: Record<string, unknown> | undefined;
    do {
      const page = await this.db.send(
        new QueryCommand({
          TableName: this.tableName,
          KeyConditionExpression: 'PK = :pk AND begins_with(SK, :prefix)',
          ExpressionAttributeValues: { ':pk': PARTITION, ':prefix': 'PERSON#' },
          ...(start ? { ExclusiveStartKey: start } : {}),
        }),
      );
      for (const item of (page.Items ?? []) as Item[]) {
        const userId = UserId.create(String(item['userId']));
        if (!userId.ok) continue;
        people.push({
          userId: userId.value,
          joinedAt: String(item['joinedAt']),
          lastActiveOn: item['lastActiveOn'] ? String(item['lastActiveOn']) : null,
        });
      }
      start = page.LastEvaluatedKey;
    } while (start);
    return people;
  }

  async countRequest(user: UserId, day: string, limit: number | null): Promise<number | null> {
    const expires = Math.floor(Date.parse(`${day}T00:00:00.000Z`) / 1000) + DAY_SECONDS;
    try {
      const counted = await this.db.send(
        new UpdateCommand({
          TableName: this.tableName,
          Key: { PK: PARTITION, SK: `DAY#${day}#USER#${user.value}` },
          UpdateExpression: 'ADD requests :one SET #ttl = if_not_exists(#ttl, :ttl)',
          ...(limit === null
            ? {}
            : { ConditionExpression: 'attribute_not_exists(requests) OR requests < :limit' }),
          ExpressionAttributeNames: { '#ttl': 'ttl' },
          ExpressionAttributeValues: {
            ':one': 1,
            ':ttl': expires,
            ...(limit === null ? {} : { ':limit': limit }),
          },
          ReturnValues: 'UPDATED_NEW',
        }),
      );
      return Number(counted.Attributes?.['requests'] ?? 1);
    } catch (error) {
      if (conditionFailed(error)) return null;
      throw error;
    }
  }

  async touch(user: UserId, day: string): Promise<void> {
    try {
      await this.db.send(
        new UpdateCommand({
          TableName: this.tableName,
          Key: { PK: PARTITION, SK: `PERSON#${user.value}` },
          UpdateExpression: 'SET lastActiveOn = :day',
          ConditionExpression: 'attribute_exists(PK)',
          ExpressionAttributeValues: { ':day': day },
        }),
      );
    } catch (error) {
      // A token minted before the seat was given back still counts, and touches nothing.
      if (!conditionFailed(error)) throw error;
    }
  }

  async claimNotice(day: string): Promise<boolean> {
    try {
      await this.db.send(
        new UpdateCommand({
          TableName: this.tableName,
          Key: SETTINGS,
          UpdateExpression: 'SET noticeOn = :day',
          ConditionExpression:
            'attribute_exists(PK) AND (attribute_not_exists(noticeOn) OR noticeOn < :day)',
          ExpressionAttributeValues: { ':day': day },
        }),
      );
      return true;
    } catch (error) {
      if (conditionFailed(error)) return false;
      throw error;
    }
  }
}

/**
 * The invitations of the open edition (#705): one item beside the subscription
 * it opens, `S#{id} / INVITATION`, listed through the platform's index.
 */
export class DynamoInvitations implements InvitationStore {
  constructor(
    private readonly db: DynamoDBDocumentClient,
    private readonly tableName: string,
  ) {}

  async record(invitation: Invitation): Promise<void> {
    await this.db.send(
      new PutCommand({
        TableName: this.tableName,
        Item: {
          PK: `S#${invitation.subscriptionId.value}`,
          SK: 'INVITATION',
          entity: 'INVITATION',
          email: invitation.email,
          userId: invitation.userId.value,
          subscriptionId: invitation.subscriptionId.value,
          invitedAt: invitation.invitedAt,
          GSI2PK: 'PLATFORM#invitation',
          GSI2SK: `INVITED#${invitation.invitedAt}#${invitation.subscriptionId.value}`,
        },
      }),
    );
  }

  async list(): Promise<Invitation[]> {
    const found: Invitation[] = [];
    let start: Record<string, unknown> | undefined;
    do {
      const page = await this.db.send(
        new QueryCommand({
          TableName: this.tableName,
          IndexName: 'GSI2',
          KeyConditionExpression: 'GSI2PK = :pk',
          ExpressionAttributeValues: { ':pk': 'PLATFORM#invitation' },
          ...(start ? { ExclusiveStartKey: start } : {}),
        }),
      );
      for (const item of (page.Items ?? []) as Item[]) {
        const userId = UserId.create(String(item['userId']));
        const subscriptionId = SubscriptionId.fromClaim(String(item['subscriptionId']));
        if (!userId.ok || !subscriptionId.ok) continue;
        found.push({
          email: String(item['email']),
          userId: userId.value,
          subscriptionId: subscriptionId.value,
          invitedAt: String(item['invitedAt']),
        });
      }
      start = page.LastEvaluatedKey;
    } while (start);
    return found;
  }

  async forget(subscriptionId: SubscriptionId): Promise<boolean> {
    const deleted = await this.db.send(
      new DeleteCommand({
        TableName: this.tableName,
        Key: { PK: `S#${subscriptionId.value}`, SK: 'INVITATION' },
        ReturnValues: 'ALL_OLD',
      }),
    );
    return deleted.Attributes !== undefined;
  }
}
