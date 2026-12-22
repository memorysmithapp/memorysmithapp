/**
 * The invitations of the people of an open installation in the access table
 * (#741).
 *
 * Under the subscription of whoever invites (INV-01):
 *
 * - `S#{owner} / INVITE#{notebook}#{address}`, a notebook offered to an address
 *   that has no subscription yet, which the Share dialog lists;
 * - `S#{inviter} / INVITED#{invitation}`, the history: who invited, for which
 *   notebook and what became of it, with no address while nobody accepted;
 * - `S#{inviter} / INVITED#{invitation}#ADDRESS`, that address, which the TTL
 *   of the table erases 30 days after an invitation nobody accepted expires.
 *
 * Under the free subscription, which is the platform's, what is found by an
 * address or counted by a person across subscriptions, an address always as
 * its digest:
 *
 * - `S#FREE / INVITEE#{address}`, the one open invitation of an address and
 *   the notebooks offered to it, read by its sign-in;
 * - `S#FREE / INVITES`, the daily number of e-mails;
 * - `S#FREE / DAY#{day}#ASKS#{person}`, the e-mails a person asked about and
 *   wrote to in a day;
 * - `S#FREE / REFUSAL#{token}` and `S#FREE / REFUSED#{address}`, the link that
 *   asks for no other invitation, and the addresses that did.
 *
 * The history is listed across subscriptions, for the platform administrator,
 * through GSI2, as the invitations of the platform are.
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
import {
  type Authorship,
  ConcurrencyError,
  Instant,
  NotebookId,
  ok,
  type Result,
  SubscriptionId,
  type SubscriptionContext,
  UserId,
} from '@memorysmithapp/kernel';
import type { ShareProfile } from '../../../domain/share/Share.js';
import type {
  InvitationOffer,
  MemberInvitation,
  MemberInvitationStore,
  OpenInvitation,
} from '../../../domain/ports/index.js';
import type { Item } from './items.js';

const PLATFORM = `S#${FREE_SUBSCRIPTION_ID}`;
const SETTINGS = { PK: PLATFORM, SK: 'INVITES' };
const HISTORY = 'PLATFORM#member-invitation';
/** The counts of a day outlive it by one, for a clock that is behind. */
const DAY_SECONDS = 2 * 24 * 60 * 60;

type Transaction = NonNullable<
  ConstructorParameters<typeof TransactWriteCommand>[0]['TransactItems']
>;

const inviteeItem = (key: string) => ({ PK: PLATFORM, SK: `INVITEE#${key}` });
const refusedItem = (key: string) => ({ PK: PLATFORM, SK: `REFUSED#${key}` });
const dayItem = (user: UserId, day: string) => ({
  PK: PLATFORM,
  SK: `DAY#${day}#ASKS#${user.value}`,
});
const historyItem = (subscriptionId: string, invitationId: string) => ({
  PK: `S#${subscriptionId}`,
  SK: `INVITED#${invitationId}`,
});
const addressItem = (subscriptionId: string, invitationId: string) => ({
  PK: `S#${subscriptionId}`,
  SK: `INVITED#${invitationId}#ADDRESS`,
});
const offerItem = (subscriptionId: string, notebookId: string, key: string) => ({
  PK: `S#${subscriptionId}`,
  SK: `INVITE#${notebookId}#${key}`,
});

function need<T>(result: { ok: true; value: T } | { ok: false; error: { message: string } }): T {
  if (!result.ok) throw new Error(`An invitation holds a bad value: ${result.error.message}`);
  return result.value;
}

const instantOf = (value: unknown): Instant => need(Instant.fromISO(String(value)));
const maybe = (value: unknown): Instant | null => (value ? instantOf(value) : null);

function named(error: unknown, name: string): boolean {
  return (error as { name?: string })?.name === name;
}

function offerFields(offer: InvitationOffer): Item {
  return {
    key: offer.key,
    email: offer.email,
    notebookId: offer.notebookId.value,
    ownerSubscriptionId: offer.ownerSubscriptionId.value,
    ownerUserId: offer.ownerUserId.value,
    ownerEmail: offer.ownerEmail,
    profile: offer.profile,
    invitedAt: offer.invitedAt.toISOString(),
    expiresAt: offer.expiresAt.toISOString(),
  };
}

function parseOffer(item: Item): InvitationOffer {
  return {
    key: String(item['key']),
    email: String(item['email']),
    notebookId: need(NotebookId.create(String(item['notebookId']))),
    ownerSubscriptionId: need(SubscriptionId.fromClaim(String(item['ownerSubscriptionId']))),
    ownerUserId: need(UserId.create(String(item['ownerUserId']))),
    ownerEmail: String(item['ownerEmail']),
    profile: item['profile'] as ShareProfile,
    invitedAt: instantOf(item['invitedAt']),
    expiresAt: instantOf(item['expiresAt']),
  };
}

function parseOpen(key: string, item: Item): OpenInvitation {
  return {
    key,
    invitationId: String(item['invitationId']),
    inviterSubscriptionId: need(SubscriptionId.fromClaim(String(item['inviterSubscriptionId']))),
    expiresAt: instantOf(item['expiresAt']),
    claim: item['claim'] ? need(SubscriptionId.fromClaim(String(item['claim']))) : null,
    offers: Object.values((item['offers'] ?? {}) as Record<string, Item>).map(parseOffer),
  };
}

/** The records of a history, each joined with its address while it is kept. */
function historyOf(items: Item[], now: Instant): MemberInvitation[] {
  const addresses = new Map<string, string>();
  for (const item of items) {
    // The TTL sweeps hours late: past its time an address is already gone.
    if (item['entity'] !== 'INVITED_ADDRESS') continue;
    if (Number(item['ttl']) > now.toEpochSeconds()) {
      addresses.set(String(item['invitationId']), String(item['email']));
    }
  }
  return items
    .filter((item) => item['entity'] === 'INVITED')
    .map((item) => ({
      invitationId: String(item['invitationId']),
      inviterUserId: String(item['inviterUserId']),
      inviterEmail: String(item['inviterEmail']),
      inviterSubscriptionId: String(item['inviterSubscriptionId']),
      notebookId: String(item['notebookId']),
      notebookName: String(item['notebookName']),
      email:
        (item['joinedEmail'] ? String(item['joinedEmail']) : null) ??
        addresses.get(String(item['invitationId'])) ??
        null,
      invitedAt: instantOf(item['invitedAt']),
      expiresAt: instantOf(item['expiresAt']),
      joinedAt: maybe(item['joinedAt']),
      joinedUserId: item['joinedUserId'] ? String(item['joinedUserId']) : null,
      canceledAt: maybe(item['canceledAt']),
    }))
    .sort((a, b) => b.invitedAt.epochMillis - a.invitedAt.epochMillis);
}

export class DynamoMemberInvitations implements MemberInvitationStore {
  constructor(
    private readonly db: DynamoDBDocumentClient,
    private readonly tableName: string,
  ) {}

  async dailyEmails(): Promise<number | null> {
    const item = await this.get(SETTINGS);
    return typeof item?.['dailyEmails'] === 'number' ? item['dailyEmails'] : null;
  }

  async setDailyEmails(limit: number): Promise<void> {
    await this.put({ ...SETTINGS, entity: 'INVITES', dailyEmails: limit });
  }

  async ask(user: UserId, key: string, day: string, limit: number): Promise<boolean> {
    return this.mark(user, key, day, 'asked', {
      condition: 'attribute_not_exists(#set) OR contains(#set, :key) OR size(#set) < :limit',
      values: { ':limit': limit },
    });
  }

  async sentMessage(user: UserId, key: string, day: string): Promise<boolean> {
    const sent = (await this.get(dayItem(user, day)))?.['sent'];
    return sent instanceof Set && sent.has(key);
  }

  async claimMessage(user: UserId, key: string, day: string): Promise<boolean> {
    return this.mark(user, key, day, 'sent', { condition: 'NOT contains(#set, :key)', values: {} });
  }

  async releaseMessage(user: UserId, key: string, day: string): Promise<void> {
    await this.db.send(
      new UpdateCommand({
        TableName: this.tableName,
        Key: dayItem(user, day),
        UpdateExpression: 'DELETE sent :one',
        ExpressionAttributeValues: { ':one': new Set([key]) },
      }),
    );
  }

  async refuses(key: string): Promise<boolean> {
    return (await this.get(refusedItem(key))) !== null;
  }

  async keepRefusal(tokenDigest: string, key: string, until: Instant): Promise<void> {
    await this.put({
      PK: PLATFORM,
      SK: `REFUSAL#${tokenDigest}`,
      entity: 'INVITATION_REFUSAL',
      key,
      ttl: until.toEpochSeconds(),
    });
  }

  async refuse(tokenDigest: string, at: Instant): Promise<void> {
    const found = await this.get({ PK: PLATFORM, SK: `REFUSAL#${tokenDigest}` });
    if (!found || Number(found['ttl']) <= at.toEpochSeconds()) return;
    await this.put({
      ...refusedItem(String(found['key'])),
      entity: 'INVITATION_REFUSED',
      refusedAt: at.toISOString(),
    });
  }

  async open(key: string): Promise<OpenInvitation | null> {
    const item = await this.get(inviteeItem(key));
    return item ? parseOpen(key, item) : null;
  }

  async invite(
    input: Parameters<MemberInvitationStore['invite']>[0],
  ): Promise<Result<void, ConcurrencyError>> {
    const { offer } = input;
    const owner = offer.ownerSubscriptionId.value;
    const notebook = offer.notebookId.value;
    const ttl = input.forgetAddressAt.toEpochSeconds();
    const line = {
      Put: {
        TableName: this.tableName,
        Item: {
          ...offerItem(owner, notebook, offer.key),
          entity: 'INVITE',
          ...offerFields(offer),
          ttl,
        },
      },
    };
    if (input.joins) {
      const open = await this.open(offer.key);
      if (open?.invitationId !== input.joins) return { ok: false, error: new ConcurrencyError() };
      const inviter = open.inviterSubscriptionId.value;
      return this.write([
        {
          Update: {
            TableName: this.tableName,
            Key: inviteeItem(offer.key),
            UpdateExpression: 'SET offers.#notebook = :offer, expiresAt = :until, #ttl = :ttl',
            // Once a sign-in began to accept it, it takes no other notebook.
            ConditionExpression: 'invitationId = :id AND attribute_not_exists(claim)',
            ExpressionAttributeNames: { '#notebook': notebook, '#ttl': 'ttl' },
            ExpressionAttributeValues: {
              ':offer': offerFields(offer),
              ':until': offer.expiresAt.toISOString(),
              ':ttl': ttl,
              ':id': input.joins,
            },
          },
        },
        line,
        {
          Update: {
            TableName: this.tableName,
            Key: historyItem(inviter, input.joins),
            UpdateExpression: 'SET expiresAt = :until',
            ConditionExpression: 'attribute_exists(PK)',
            ExpressionAttributeValues: { ':until': offer.expiresAt.toISOString() },
          },
        },
        {
          Update: {
            TableName: this.tableName,
            Key: addressItem(inviter, input.joins),
            UpdateExpression: 'SET #ttl = :ttl',
            ConditionExpression: 'attribute_exists(PK)',
            ExpressionAttributeNames: { '#ttl': 'ttl' },
            ExpressionAttributeValues: { ':ttl': ttl },
          },
        },
      ]);
    }

    // An identifier of its own, in the shape every identifier has.
    const invitationId = SubscriptionId.generate().value;
    const invitedAt = offer.invitedAt.toISOString();
    const listed = {
      GSI2PK: HISTORY,
      GSI2SK: `INVITED#${invitedAt}#${invitationId}`,
    };
    return this.write([
      {
        Put: {
          TableName: this.tableName,
          Item: {
            ...inviteeItem(offer.key),
            entity: 'INVITEE',
            invitationId,
            inviterSubscriptionId: owner,
            expiresAt: offer.expiresAt.toISOString(),
            offers: { [notebook]: offerFields(offer) },
            ttl,
          },
          ...(input.replaces
            ? {
                ConditionExpression: 'attribute_not_exists(PK) OR invitationId = :old',
                ExpressionAttributeValues: { ':old': input.replaces },
              }
            : { ConditionExpression: 'attribute_not_exists(PK)' }),
        },
      },
      line,
      {
        Put: {
          TableName: this.tableName,
          Item: {
            ...historyItem(owner, invitationId),
            entity: 'INVITED',
            invitationId,
            inviterUserId: offer.ownerUserId.value,
            inviterEmail: offer.ownerEmail,
            inviterSubscriptionId: owner,
            notebookId: notebook,
            notebookName: input.notebookName,
            invitedAt,
            expiresAt: offer.expiresAt.toISOString(),
            ...listed,
          },
        },
      },
      {
        Put: {
          TableName: this.tableName,
          Item: {
            ...addressItem(owner, invitationId),
            entity: 'INVITED_ADDRESS',
            invitationId,
            email: offer.email,
            ttl,
            ...listed,
            GSI2SK: `${listed.GSI2SK}#ADDRESS`,
          },
        },
      },
    ]);
  }

  async offersOf(owner: SubscriptionContext, notebookId: NotebookId): Promise<InvitationOffer[]> {
    const items = await this.query(
      `S#${owner.subscriptionId.value}`,
      `INVITE#${notebookId.value}#`,
    );
    const now = Instant.now().toEpochSeconds();
    return items.filter((item) => Number(item['ttl']) > now).map(parseOffer);
  }

  async withdraw(
    owner: SubscriptionContext,
    notebookId: NotebookId,
    key: string,
    by: Authorship,
  ): Promise<Result<boolean, ConcurrencyError>> {
    return this.takeBack(owner, notebookId, key, by);
  }

  async removeNotebook(owner: SubscriptionContext, notebookId: NotebookId): Promise<void> {
    for (const offer of await this.offersOf(owner, notebookId)) {
      for (let attempt = 0; attempt < 3; attempt++) {
        if ((await this.takeBack(owner, notebookId, offer.key, null)).ok) break;
      }
    }
  }

  async claim(
    key: string,
    invitationId: string,
    proposed: SubscriptionId,
  ): Promise<OpenInvitation | null> {
    try {
      const claimed = await this.db.send(
        new UpdateCommand({
          TableName: this.tableName,
          Key: inviteeItem(key),
          UpdateExpression: 'SET claim = if_not_exists(claim, :proposed)',
          ConditionExpression: 'invitationId = :id',
          ExpressionAttributeValues: { ':proposed': proposed.value, ':id': invitationId },
          ReturnValues: 'ALL_NEW',
        }),
      );
      return claimed.Attributes ? parseOpen(key, claimed.Attributes as Item) : null;
    } catch (error) {
      if (named(error, 'ConditionalCheckFailedException')) return null;
      throw error;
    }
  }

  async complete(
    invitation: OpenInvitation,
    joined: { readonly user: UserId; readonly email: string; readonly at: Instant },
  ): Promise<void> {
    const inviter = invitation.inviterSubscriptionId.value;
    // Closed already by another sign-in of the person: there is nothing to add.
    await this.write([
      {
        Delete: {
          TableName: this.tableName,
          Key: inviteeItem(invitation.key),
          ConditionExpression: 'invitationId = :id',
          ExpressionAttributeValues: { ':id': invitation.invitationId },
        },
      },
      {
        Update: {
          TableName: this.tableName,
          Key: historyItem(inviter, invitation.invitationId),
          UpdateExpression: 'SET joinedAt = :at, joinedUserId = :user, joinedEmail = :email',
          ConditionExpression: 'attribute_exists(PK)',
          ExpressionAttributeValues: {
            ':at': joined.at.toISOString(),
            ':user': joined.user.value,
            ':email': joined.email,
          },
        },
      },
      {
        Delete: {
          TableName: this.tableName,
          Key: addressItem(inviter, invitation.invitationId),
        },
      },
      ...invitation.offers.map((offer) => ({
        Delete: {
          TableName: this.tableName,
          Key: offerItem(offer.ownerSubscriptionId.value, offer.notebookId.value, offer.key),
        },
      })),
    ]);
  }

  async ofInviter(owner: SubscriptionContext): Promise<MemberInvitation[]> {
    return historyOf(
      await this.query(`S#${owner.subscriptionId.value}`, 'INVITED#'),
      Instant.now(),
    );
  }

  async all(): Promise<MemberInvitation[]> {
    const items: Item[] = [];
    let start: Record<string, unknown> | undefined;
    do {
      const page = await this.db.send(
        new QueryCommand({
          TableName: this.tableName,
          IndexName: 'GSI2',
          KeyConditionExpression: 'GSI2PK = :pk',
          ExpressionAttributeValues: { ':pk': HISTORY },
          ...(start ? { ExclusiveStartKey: start } : {}),
        }),
      );
      items.push(...((page.Items ?? []) as Item[]));
      start = page.LastEvaluatedKey;
    } while (start);
    return historyOf(items, Instant.now());
  }

  /**
   * An offer taken off its invitation and off its owner's list. Withdrawn by
   * its owner, `by`, the last one cancels the invitation; gone with its
   * notebook, it leaves the invitation as it is.
   */
  private async takeBack(
    owner: SubscriptionContext,
    notebookId: NotebookId,
    key: string,
    by: Authorship | null,
  ): Promise<Result<boolean, ConcurrencyError>> {
    const line = offerItem(owner.subscriptionId.value, notebookId.value, key);
    if (!(await this.get(line))) return ok(false);
    const removeLine = { Delete: { TableName: this.tableName, Key: line } };
    const open = await this.open(key);
    const held = open?.offers.some((offer) => offer.notebookId.equals(notebookId));
    if (!open || !held) {
      await this.db.send(new DeleteCommand({ TableName: this.tableName, Key: line }));
      return ok(true);
    }
    const last = by !== null && open.offers.length === 1;
    const condition =
      'invitationId = :id AND attribute_not_exists(claim) AND attribute_exists(offers.#notebook)';
    const names = { '#notebook': notebookId.value };
    const written = await this.write([
      last
        ? {
            Delete: {
              TableName: this.tableName,
              Key: inviteeItem(key),
              ConditionExpression: `${condition} AND size(offers) = :one`,
              ExpressionAttributeNames: names,
              ExpressionAttributeValues: { ':id': open.invitationId, ':one': 1 },
            },
          }
        : {
            Update: {
              TableName: this.tableName,
              Key: inviteeItem(key),
              UpdateExpression: 'REMOVE offers.#notebook',
              ConditionExpression: condition,
              ExpressionAttributeNames: names,
              ExpressionAttributeValues: { ':id': open.invitationId },
            },
          },
      removeLine,
      ...(last
        ? [
            {
              Update: {
                TableName: this.tableName,
                Key: historyItem(open.inviterSubscriptionId.value, open.invitationId),
                UpdateExpression: 'SET canceledAt = :at, canceledBy = :by',
                ConditionExpression: 'attribute_exists(PK)',
                ExpressionAttributeValues: { ':at': by.at.toISOString(), ':by': by.toJSON() },
              },
            },
          ]
        : []),
    ]);
    return written.ok ? ok(true) : written;
  }

  /** Adds an address to a set of the person's day, under a condition of that set. */
  private async mark(
    user: UserId,
    key: string,
    day: string,
    set: 'asked' | 'sent',
    rule: { readonly condition: string; readonly values: Record<string, unknown> },
  ): Promise<boolean> {
    const expires = Math.floor(Date.parse(`${day}T00:00:00.000Z`) / 1000) + DAY_SECONDS;
    try {
      await this.db.send(
        new UpdateCommand({
          TableName: this.tableName,
          Key: dayItem(user, day),
          UpdateExpression: 'ADD #set :one SET #ttl = :ttl',
          ConditionExpression: rule.condition,
          ExpressionAttributeNames: { '#set': set, '#ttl': 'ttl' },
          ExpressionAttributeValues: {
            ':one': new Set([key]),
            ':key': key,
            ':ttl': expires,
            ...rule.values,
          },
        }),
      );
      return true;
    } catch (error) {
      if (named(error, 'ConditionalCheckFailedException')) return false;
      throw error;
    }
  }

  private async write(items: Transaction): Promise<Result<void, ConcurrencyError>> {
    try {
      await this.db.send(new TransactWriteCommand({ TransactItems: items }));
      return ok();
    } catch (error) {
      if (named(error, 'TransactionCanceledException')) {
        return { ok: false, error: new ConcurrencyError() };
      }
      throw error;
    }
  }

  private async put(item: Item): Promise<void> {
    await this.db.send(new PutCommand({ TableName: this.tableName, Item: item }));
  }

  private async get(key: { PK: string; SK: string }): Promise<Item | null> {
    const found = await this.db.send(
      new GetCommand({ TableName: this.tableName, Key: key, ConsistentRead: true }),
    );
    return (found.Item as Item | undefined) ?? null;
  }

  private async query(partition: string, prefix: string): Promise<Item[]> {
    const items: Item[] = [];
    let start: Record<string, unknown> | undefined;
    do {
      const page = await this.db.send(
        new QueryCommand({
          TableName: this.tableName,
          KeyConditionExpression: 'PK = :pk AND begins_with(SK, :prefix)',
          ExpressionAttributeValues: { ':pk': partition, ':prefix': prefix },
          ConsistentRead: true,
          ...(start ? { ExclusiveStartKey: start } : {}),
        }),
      );
      items.push(...((page.Items ?? []) as Item[]));
      start = page.LastEvaluatedKey;
    } while (start);
    return items;
  }
}
