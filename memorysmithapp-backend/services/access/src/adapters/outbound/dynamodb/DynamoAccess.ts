/**
 * DynamoDB adapters of the Access context, over mv-access.
 *
 *   S#{s}          / META                  subscription
 *   S#{s}          / MEMBER#{userId}       membership (EDITOR | VIEWER)
 *   USER#{u}       / SUB#{s}               the link, exception 1 of INV-01
 *   S#{s}          / CONNECTOR#TOKEN#{jti}      the connector of an access token
 *   S#{s}          / CONNECTOR#REFRESH#{sha256} the connector a refresh token renews
 *   S#{s}          / AVATAR#{userId}       the face of that person in this subscription
 *   S#{s}          / SHARE#{n}#USER#{u}    a notebook of this subscription shared with u
 *   USER#{u}       / SHARED#{n}            the same share, from u's side (exception 1)
 *   S#ENT          / PERSON#{u}            a member of the enterprise subscription (#707)
 *
 *   GSI2: PLATFORM#{st}   -> REQUESTED#{ts}#{s}                   platform queue
 *
 * The subscription and its members share ONE partition, so a single Query
 * brings the whole aggregate back, the way the notebook already loads its tree.
 *
 * The OWNER is not a MEMBER item: ownership is the `ownerId` field of the META
 * item, which is how "exactly one OWNER" becomes the shape of the data.
 */

import {
  AgentIdentity,
  ConcurrencyError,
  Instant,
  NotebookId,
  ok,
  Role,
  SubscriptionId,
  SubscriptionStatus,
  UserId,
  type Result,
  type SubscriptionContext,
} from '@memorysmithapp/kernel';
import {
  DeleteCommand,
  GetCommand,
  PutCommand,
  QueryCommand,
  TransactWriteCommand,
  UpdateCommand,
  type DynamoDBDocumentClient,
} from '@aws-sdk/lib-dynamodb';
import { Subscription } from '../../../domain/subscription/Subscription.js';
import type { Membership } from '../../../domain/subscription/Subscription.js';
import {
  Share,
  SHARE_PROFILES,
  type ShareProfile,
  type ShareReading,
  type ShareState,
} from '../../../domain/share/Share.js';
import {
  ACCESS_LIMITS,
  hourOf,
  AvatarSource,
  Email,
  RejectionReason,
  StorageQuota,
  SubscriptionType,
} from '../../../domain/values.js';
import type {
  AvatarRepository,
  EnterpriseMember,
  MemberAvatar,
  ConnectorBinding,
  ConnectorBindingRepository,
  Connection,
  ConnectionRefusals,
  PlatformSubscriptionAdmin,
  PlatformSubscriptionView,
  ShareRepository,
  SubscriptionLink,
  SubscriptionOnboarding,
  SubscriptionRepository,
  UserLinkRepository,
} from '../../../domain/ports/index.js';
import { enterpriseMemberItem, outboxItemFor, type Item, type OutboxSink } from './items.js';

function need<T>(result: { ok: true; value: T } | { ok: false; error: { message: string } }): T {
  if (!result.ok) throw new Error(`Corrupted item in mv-access: ${result.error.message}`);
  return result.value;
}

export function subscriptionItem(subscription: Subscription): Item {
  return {
    PK: `S#${subscription.id.value}`,
    SK: 'META',
    entity: 'SUBSCRIPTION',
    subscriptionId: subscription.id.value,
    ownerId: subscription.ownerId.value,
    ownerEmail: subscription.ownerEmail,
    status: subscription.status.name,
    type: subscription.type.name,
    quota: subscription.quota.name,
    requestedAt: subscription.requestedAt.toISOString(),
    reviewedBy: subscription.reviewedBy?.value ?? null,
    reviewedAt: subscription.reviewedAt?.toISOString() ?? null,
    rejectionReason: subscription.rejectionReason?.value ?? null,
    // A member's storage names the enterprise subscription it belongs to (#707).
    ...(subscription.enterpriseId ? { enterpriseId: subscription.enterpriseId.value } : {}),
    version: subscription.version + 1,
    // The platform queue reads this and nothing else (exception 2).
    GSI2PK: `PLATFORM#${subscription.status.name}`,
    GSI2SK: `REQUESTED#${subscription.requestedAt.toISOString()}#${subscription.id.value}`,
  };
}

export function parseSubscription(item: Item, members: Membership[] = []): Subscription {
  return Subscription.rehydrate({
    members,
    id: need(SubscriptionId.fromClaim(String(item['subscriptionId']))),
    ownerId: need(UserId.create(String(item['ownerId']))),
    ownerEmail: String(item['ownerEmail']),
    status: need(SubscriptionStatus.create(String(item['status']))),
    // An item written before the plan existed carries neither field, and the
    // default is what it always had in practice: the only type there is.
    type: item['type']
      ? need(SubscriptionType.create(String(item['type'])))
      : SubscriptionType.DEFAULT,
    quota: item['quota'] ? need(StorageQuota.create(String(item['quota']))) : StorageQuota.DEFAULT,
    requestedAt: need(Instant.fromISO(String(item['requestedAt']))),
    reviewedBy: item['reviewedBy'] ? need(UserId.create(String(item['reviewedBy']))) : null,
    reviewedAt: item['reviewedAt'] ? need(Instant.fromISO(String(item['reviewedAt']))) : null,
    rejectionReason: item['rejectionReason']
      ? need(RejectionReason.create(String(item['rejectionReason'])))
      : null,
    version: Number(item['version'] ?? 0),
    enterpriseId: item['enterpriseId']
      ? need(SubscriptionId.fromClaim(String(item['enterpriseId'])))
      : null,
  });
}

function memberItem(member: Membership, subscriptionId: SubscriptionId): Item {
  return {
    PK: `S#${subscriptionId.value}`,
    SK: `MEMBER#${member.userId.value}`,
    entity: 'MEMBER',
    userId: member.userId.value,
    email: member.email.value,
    role: member.role.name,
    invitedBy: member.invitedBy?.value ?? null,
    joinedAt: member.joinedAt.toISOString(),
  };
}

function parseMember(item: Item): Membership {
  return {
    userId: need(UserId.create(String(item['userId']))),
    email: need(Email.create(String(item['email']))),
    role: need(Role.membership(String(item['role']))),
    invitedBy: item['invitedBy'] ? need(UserId.create(String(item['invitedBy']))) : null,
    joinedAt: need(Instant.fromISO(String(item['joinedAt']))),
  };
}

export class DynamoSubscriptionRepository implements SubscriptionRepository {
  constructor(
    private readonly sub: SubscriptionContext,
    private readonly db: DynamoDBDocumentClient,
    private readonly tableName: string,
    private readonly outbox: OutboxSink,
  ) {}

  /**
   * ONE Query brings the subscription and its members back: `MEMBER#` sorts
   * before `META`, so both come from the same partition in the same read, and
   * no authorization decision costs an extra round trip.
   */
  async find(): Promise<Subscription | null> {
    const response = await this.db.send(
      new QueryCommand({
        TableName: this.tableName,
        KeyConditionExpression: 'PK = :pk AND SK BETWEEN :from AND :to',
        ExpressionAttributeValues: {
          ':pk': `S#${this.sub.subscriptionId.value}`,
          ':from': 'MEMBER#',
          ':to': 'META',
        },
      }),
    );
    const items = (response.Items ?? []) as Item[];
    const meta = items.find((item) => item['SK'] === 'META');
    if (!meta) return null;
    return parseSubscription(
      meta,
      items.filter((item) => String(item['SK']).startsWith('MEMBER#')).map(parseMember),
    );
  }

  async save(subscription: Subscription): Promise<Result<void, ConcurrencyError>> {
    return saveSubscription(this.db, this.tableName, this.outbox, subscription);
  }
}

async function saveSubscription(
  db: DynamoDBDocumentClient,
  tableName: string,
  outbox: OutboxSink,
  subscription: Subscription,
): Promise<Result<void, ConcurrencyError>> {
  const events = subscription.pullEvents();
  const partition = `S#${subscription.id.value}`;

  // Whoever left the member list has to leave the table too, or a removed
  // member would keep their item and the next read would bring them back.
  const stored = await db.send(
    new QueryCommand({
      TableName: tableName,
      KeyConditionExpression: 'PK = :pk AND begins_with(SK, :prefix)',
      ExpressionAttributeValues: { ':pk': partition, ':prefix': 'MEMBER#' },
      ProjectionExpression: 'SK',
    }),
  );
  const current = new Set(subscription.members.map((member) => `MEMBER#${member.userId.value}`));
  const removed = ((stored.Items ?? []) as Item[])
    .map((item) => String(item['SK']))
    .filter((sk) => !current.has(sk));

  try {
    await db.send(
      new TransactWriteCommand({
        TransactItems: [
          {
            Put: {
              TableName: tableName,
              Item: subscriptionItem(subscription),
              ConditionExpression: 'attribute_not_exists(PK) OR version = :expected',
              ExpressionAttributeValues: { ':expected': subscription.version },
            },
          },
          ...subscription.members.map((member) => ({
            Put: { TableName: tableName, Item: memberItem(member, subscription.id) },
          })),
          ...removed.map((sk) => ({
            Delete: { TableName: tableName, Key: { PK: partition, SK: sk } },
          })),
          ...events.map((event) => ({
            Put: { TableName: tableName, Item: outboxItemFor(event, partition) },
          })),
        ],
      }),
    );
  } catch (error) {
    const name = (error as { name?: string })?.name ?? '';
    if (name === 'TransactionCanceledException')
      return { ok: false, error: new ConcurrencyError() };
    throw error;
  }
  subscription.markPersisted();
  await outbox.published(events);
  return ok();
}

/** Exception 1: identity is global, so this repository holds no context. */
export class DynamoUserLinkRepository implements UserLinkRepository {
  constructor(
    private readonly db: DynamoDBDocumentClient,
    private readonly tableName: string,
  ) {}

  async linksOf(user: UserId): Promise<SubscriptionLink[]> {
    const response = await this.db.send(
      new QueryCommand({
        TableName: this.tableName,
        KeyConditionExpression: 'PK = :pk AND begins_with(SK, :prefix)',
        ExpressionAttributeValues: { ':pk': `USER#${user.value}`, ':prefix': 'SUB#' },
      }),
    );
    return ((response.Items ?? []) as Item[]).map((item) => ({
      userId: user,
      subscriptionId: need(SubscriptionId.fromClaim(String(item['subscriptionId']))),
      isOwner: Boolean(item['isOwner']),
      isDefault: Boolean(item['isDefault']),
      joinedAt: String(item['joinedAt']),
      welcomedAt: item['welcomedAt'] ? String(item['welcomedAt']) : null,
    }));
  }

  /**
   * An update and not a put, so the fields this repository does not own
   * survive it. A put here is what would un-welcome somebody the moment
   * ownership of their subscription changed hands (#167).
   */
  async link(link: Omit<SubscriptionLink, 'welcomedAt'>): Promise<void> {
    await this.db.send(
      new UpdateCommand({
        TableName: this.tableName,
        Key: { PK: `USER#${link.userId.value}`, SK: `SUB#${link.subscriptionId.value}` },
        UpdateExpression:
          'SET entity = :entity, subscriptionId = :id, isOwner = :owner, ' +
          'isDefault = :active, joinedAt = :joined',
        ExpressionAttributeValues: {
          ':entity': 'LINK',
          ':id': link.subscriptionId.value,
          ':owner': link.isOwner,
          ':active': link.isDefault,
          ':joined': link.joinedAt,
        },
      }),
    );
  }

  async markWelcomed(user: UserId, at: string): Promise<void> {
    // Every link, because being welcomed happens to a PERSON and not to one of
    // their subscriptions: joining a second one does not make the product new.
    for (const link of await this.linksOf(user)) {
      await this.db.send(
        new UpdateCommand({
          TableName: this.tableName,
          Key: { PK: `USER#${user.value}`, SK: `SUB#${link.subscriptionId.value}` },
          UpdateExpression: 'SET welcomedAt = if_not_exists(welcomedAt, :at)',
          ExpressionAttributeValues: { ':at': at },
        }),
      );
    }
  }

  async unlink(user: UserId, subscriptionId: SubscriptionId): Promise<void> {
    await this.db.send(
      new DeleteCommand({
        TableName: this.tableName,
        Key: { PK: `USER#${user.value}`, SK: `SUB#${subscriptionId.value}` },
      }),
    );
  }

  async setDefault(user: UserId, subscriptionId: SubscriptionId): Promise<void> {
    for (const link of await this.linksOf(user)) {
      await this.db.send(
        new UpdateCommand({
          TableName: this.tableName,
          Key: { PK: `USER#${user.value}`, SK: `SUB#${link.subscriptionId.value}` },
          UpdateExpression: 'SET isDefault = :value',
          ExpressionAttributeValues: {
            ':value': link.subscriptionId.equals(subscriptionId),
          },
        }),
      );
    }
  }
}

/** Exception 2: the platform queue, metadata only, straight from GSI2. */
export class DynamoPlatformAdmin implements PlatformSubscriptionAdmin {
  constructor(
    private readonly db: DynamoDBDocumentClient,
    private readonly tableName: string,
    private readonly outbox: OutboxSink,
  ) {}

  async listByStatus(status: SubscriptionStatus): Promise<PlatformSubscriptionView[]> {
    const items: Item[] = [];
    let start: Record<string, unknown> | undefined;
    do {
      const page = await this.db.send(
        new QueryCommand({
          TableName: this.tableName,
          IndexName: 'GSI2',
          KeyConditionExpression: 'GSI2PK = :pk',
          ExpressionAttributeValues: { ':pk': `PLATFORM#${status.name}` },
          ...(start ? { ExclusiveStartKey: start } : {}),
        }),
      );
      items.push(...((page.Items ?? []) as Item[]));
      start = page.LastEvaluatedKey;
    } while (start);
    return items.map((item) => ({
      subscriptionId: String(item['subscriptionId']),
      ownerEmail: String(item['ownerEmail']),
      status: String(item['status']),
      type: String(item['type'] ?? SubscriptionType.DEFAULT.name),
      quota: String(item['quota'] ?? StorageQuota.DEFAULT.name),
      requestedAt: String(item['requestedAt']),
      memberCount: Number(item['memberCount'] ?? 0),
    }));
  }

  /**
   * The subscription with its members, as the repository of a session reads
   * it: a save writes the members it holds and deletes the ones it does not,
   * so an aggregate read without them would take every member away (#707).
   */
  async findById(id: SubscriptionId): Promise<Subscription | null> {
    const response = await this.db.send(
      new QueryCommand({
        TableName: this.tableName,
        KeyConditionExpression: 'PK = :pk AND SK BETWEEN :from AND :to',
        ExpressionAttributeValues: { ':pk': `S#${id.value}`, ':from': 'MEMBER#', ':to': 'META' },
      }),
    );
    const items = (response.Items ?? []) as Item[];
    const meta = items.find((item) => item['SK'] === 'META');
    if (!meta) return null;
    return parseSubscription(
      meta,
      items.filter((item) => String(item['SK']).startsWith('MEMBER#')).map(parseMember),
    );
  }

  async save(subscription: Subscription): Promise<Result<void, ConcurrencyError>> {
    return saveSubscription(this.db, this.tableName, this.outbox, subscription);
  }
}

export class DynamoOnboarding implements SubscriptionOnboarding {
  constructor(
    private readonly db: DynamoDBDocumentClient,
    private readonly tableName: string,
    private readonly outbox: OutboxSink,
  ) {}

  async ownedBy(user: UserId): Promise<SubscriptionId | null> {
    const response = await this.db.send(
      new QueryCommand({
        TableName: this.tableName,
        KeyConditionExpression: 'PK = :pk AND begins_with(SK, :prefix)',
        FilterExpression: 'isOwner = :owner',
        ExpressionAttributeValues: {
          ':pk': `USER#${user.value}`,
          ':prefix': 'SUB#',
          ':owner': true,
        },
      }),
    );
    const owned = ((response.Items ?? []) as Item[])[0];
    return owned ? need(SubscriptionId.fromClaim(String(owned['subscriptionId']))) : null;
  }

  async create(input: {
    subscription: Subscription;
    link: SubscriptionLink;
    member?: Omit<EnterpriseMember, 'removedAt'>;
  }): Promise<Result<void, ConcurrencyError>> {
    const events = input.subscription.pullEvents();
    const partition = `S#${input.subscription.id.value}`;
    try {
      await this.db.send(
        new TransactWriteCommand({
          TransactItems: [
            {
              Put: {
                TableName: this.tableName,
                Item: { ...subscriptionItem(input.subscription), memberCount: 0 },
                ConditionExpression: 'attribute_not_exists(PK)',
              },
            },
            {
              Put: {
                TableName: this.tableName,
                Item: {
                  PK: `USER#${input.link.userId.value}`,
                  SK: `SUB#${input.link.subscriptionId.value}`,
                  entity: 'LINK',
                  subscriptionId: input.link.subscriptionId.value,
                  isOwner: input.link.isOwner,
                  isDefault: input.link.isDefault,
                  joinedAt: input.link.joinedAt,
                },
              },
            },
            // A member's storage and the member's item under the enterprise
            // subscription, in the same write: no storage without its member.
            ...(input.member
              ? [
                  {
                    Put: {
                      TableName: this.tableName,
                      Item: enterpriseMemberItem(input.member),
                      ConditionExpression: 'attribute_not_exists(PK)',
                    },
                  },
                ]
              : []),
            ...events.map((event) => ({
              Put: { TableName: this.tableName, Item: outboxItemFor(event, partition) },
            })),
          ],
        }),
      );
    } catch (error) {
      const name = (error as { name?: string })?.name ?? '';
      if (name === 'TransactionCanceledException') {
        return { ok: false, error: new ConcurrencyError() };
      }
      throw error;
    }
    input.subscription.markPersisted();
    await this.outbox.published(events);
    return ok();
  }
}

/**
 * The connector of each token of the connector proxy (ADR-009).
 *
 * The access token is bound ONCE, by a conditional put: a token never changes
 * connector, and a second attempt to bind it is refused rather than obeyed.
 * Both items carry a TTL equal to their expiry, and the TTL removes an expired
 * binding eventually rather than on the second, so every read checks the expiry
 * as well.
 */
export class DynamoConnectorBindingRepository implements ConnectorBindingRepository {
  constructor(
    private readonly sub: SubscriptionContext,
    private readonly db: DynamoDBDocumentClient,
    private readonly tableName: string,
    /** The refresh token validity of the installation's app clients (`SESSION_DAYS`, #707). */
    private readonly refreshTokenDays: number = ACCESS_LIMITS.connectorRefreshTokenDays,
  ) {}

  private get pk(): string {
    return `S#${this.sub.subscriptionId.value}`;
  }

  async bindAccessToken(
    tokenId: string,
    agent: AgentIdentity,
    expiresAt: Instant,
    connectionId: string | null,
  ): Promise<boolean> {
    try {
      await this.db.send(
        new PutCommand({
          TableName: this.tableName,
          Item: this.item(`CONNECTOR#TOKEN#${tokenId}`, agent, expiresAt, connectionId),
          ConditionExpression: 'attribute_not_exists(PK)',
        }),
      );
      return true;
    } catch (error) {
      if ((error as { name?: string })?.name === 'ConditionalCheckFailedException') return false;
      throw error;
    }
  }

  async bindRefreshToken(
    tokenHash: string,
    agent: AgentIdentity,
    expiresAt: Instant,
    connectionId: string | null,
  ): Promise<void> {
    await this.db.send(
      new PutCommand({
        TableName: this.tableName,
        Item: this.item(`CONNECTOR#REFRESH#${tokenHash}`, agent, expiresAt, connectionId),
      }),
    );
  }

  async agentOfAccessToken(tokenId: string, now: Instant): Promise<AgentIdentity | null> {
    return (await this.read(`CONNECTOR#TOKEN#${tokenId}`, now))?.agent ?? null;
  }

  bindingOfAccessToken(tokenId: string, now: Instant): Promise<ConnectorBinding | null> {
    return this.read(`CONNECTOR#TOKEN#${tokenId}`, now);
  }

  bindingOfRefreshToken(tokenHash: string, now: Instant): Promise<ConnectorBinding | null> {
    return this.read(`CONNECTOR#REFRESH#${tokenHash}`, now);
  }

  // ---- Connections (#695) ---------------------------------------------------

  async openConnection(connection: Connection): Promise<void> {
    await this.db.send(
      new PutCommand({ TableName: this.tableName, Item: this.connectionItem(connection) }),
    );
  }

  async connection(userId: string, connectionId: string): Promise<Connection | null> {
    const response = await this.db.send(
      new GetCommand({
        TableName: this.tableName,
        Key: { PK: this.pk, SK: connectionKey(userId, connectionId) },
      }),
    );
    return response.Item ? connectionOf(response.Item as Item) : null;
  }

  async connectionsOf(userId: string): Promise<Connection[]> {
    return (await this.under(`CONNECTION#${userId}#`))
      .filter((item) => item['entity'] === 'CONNECTION')
      .map(connectionOf);
  }

  async touchConnection(userId: string, connectionId: string, at: Instant): Promise<void> {
    await this.db
      .send(
        new UpdateCommand({
          TableName: this.tableName,
          Key: { PK: this.pk, SK: connectionKey(userId, connectionId) },
          UpdateExpression: 'SET lastUsedAt = :at, #ttl = :ttl',
          ConditionExpression: 'attribute_exists(PK) AND attribute_not_exists(revokedAt)',
          ExpressionAttributeNames: { '#ttl': 'ttl' },
          ExpressionAttributeValues: {
            ':at': at.toISOString(),
            ':ttl': liveUntil(at, this.refreshTokenDays).toEpochSeconds(),
          },
        }),
      )
      .catch((error: unknown) => {
        if ((error as { name?: string })?.name === 'ConditionalCheckFailedException') return;
        throw error;
      });
  }

  async revokeConnection(userId: string, connectionId: string, at: Instant): Promise<boolean> {
    try {
      await this.db.send(
        new UpdateCommand({
          TableName: this.tableName,
          Key: { PK: this.pk, SK: connectionKey(userId, connectionId) },
          UpdateExpression: 'SET revokedAt = :at, #ttl = :ttl',
          ConditionExpression: 'attribute_exists(PK) AND attribute_not_exists(revokedAt)',
          ExpressionAttributeNames: { '#ttl': 'ttl' },
          ExpressionAttributeValues: {
            ':at': at.toISOString(),
            ':ttl': keptUntil(at).toEpochSeconds(),
          },
        }),
      );
      return true;
    } catch (error) {
      if ((error as { name?: string })?.name === 'ConditionalCheckFailedException') return false;
      throw error;
    }
  }

  async recordRefusal(connection: Connection, at: Instant, path: string): Promise<void> {
    const hour = hourOf(at);
    await this.db.send(
      new UpdateCommand({
        TableName: this.tableName,
        Key: {
          PK: this.pk,
          SK: `${connectionKey(connection.userId, connection.connectionId)}#REFUSED#${hour.toISOString()}`,
        },
        UpdateExpression:
          'ADD #count :one SET entity = :entity, connectionId = :id, clientId = :clientId, ' +
          'clientName = :clientName, #hour = :hour, lastAt = :at, lastPath = :path, #ttl = :ttl',
        ExpressionAttributeNames: { '#count': 'count', '#hour': 'hour', '#ttl': 'ttl' },
        ExpressionAttributeValues: {
          ':one': 1,
          ':entity': 'CONNECTION_REFUSALS',
          ':id': connection.connectionId,
          ':clientId': connection.agent.clientId,
          ':clientName': connection.agent.clientName,
          ':hour': hour.toISOString(),
          ':at': at.toISOString(),
          ':path': path.slice(0, 200),
          ':ttl': keptUntil(hour).toEpochSeconds(),
        },
      }),
    );
  }

  async refusalsOf(
    userId: string,
    from: Instant | null,
    to: Instant | null,
  ): Promise<ConnectionRefusals[]> {
    return (await this.under(`CONNECTION#${userId}#`))
      .filter((item) => item['entity'] === 'CONNECTION_REFUSALS')
      .map((item): ConnectionRefusals => ({
        connectionId: String(item['connectionId']),
        agent: need(AgentIdentity.create(String(item['clientId']), String(item['clientName']))),
        hour: need(Instant.fromISO(String(item['hour']))),
        count: Number(item['count'] ?? 0),
        lastAt: need(Instant.fromISO(String(item['lastAt']))),
        lastPath: String(item['lastPath'] ?? ''),
      }))
      .filter(
        (refusals) =>
          (!from || !refusals.lastAt.isBefore(from)) && (!to || refusals.lastAt.isAtOrBefore(to)),
      );
  }

  private async under(prefix: string): Promise<Item[]> {
    const items: Item[] = [];
    let start: Record<string, unknown> | undefined;
    do {
      const page = await this.db.send(
        new QueryCommand({
          TableName: this.tableName,
          KeyConditionExpression: 'PK = :pk AND begins_with(SK, :prefix)',
          ExpressionAttributeValues: { ':pk': this.pk, ':prefix': prefix },
          ExclusiveStartKey: start,
        }),
      );
      items.push(...((page.Items ?? []) as Item[]));
      start = page.LastEvaluatedKey;
    } while (start);
    return items;
  }

  private connectionItem(connection: Connection): Item {
    return {
      PK: this.pk,
      SK: connectionKey(connection.userId, connection.connectionId),
      entity: 'CONNECTION',
      connectionId: connection.connectionId,
      userId: connection.userId,
      clientId: connection.agent.clientId,
      clientName: connection.agent.clientName,
      connectedAt: connection.connectedAt.toISOString(),
      lastUsedAt: connection.lastUsedAt.toISOString(),
      ...(connection.revokedAt ? { revokedAt: connection.revokedAt.toISOString() } : {}),
      ...(connection.unexpectedAddresses
        ? {
            unexpectedPublishedAt: connection.unexpectedAddresses.publishedAt,
            unexpectedSentTo: connection.unexpectedAddresses.sentTo,
          }
        : {}),
      ttl: (connection.revokedAt
        ? keptUntil(connection.revokedAt)
        : liveUntil(connection.lastUsedAt, this.refreshTokenDays)
      ).toEpochSeconds(),
    };
  }

  private item(
    sk: string,
    agent: AgentIdentity,
    expiresAt: Instant,
    connectionId: string | null,
  ): Item {
    return {
      PK: this.pk,
      SK: sk,
      entity: 'CONNECTOR_BINDING',
      clientId: agent.clientId,
      clientName: agent.clientName,
      ...(connectionId ? { connectionId } : {}),
      expiresAt: expiresAt.toISOString(),
      ttl: expiresAt.toEpochSeconds(),
    };
  }

  private async read(sk: string, now: Instant): Promise<ConnectorBinding | null> {
    const response = await this.db.send(
      new GetCommand({ TableName: this.tableName, Key: { PK: this.pk, SK: sk } }),
    );
    const item = response.Item as Item | undefined;
    if (!item) return null;
    if (need(Instant.fromISO(String(item['expiresAt']))).isAtOrBefore(now)) return null;
    return {
      agent: need(AgentIdentity.create(String(item['clientId']), String(item['clientName']))),
      connectionId: typeof item['connectionId'] === 'string' ? item['connectionId'] : null,
    };
  }
}

/** The key of a person's connection, under the subscription of its tokens (INV-01). */
function connectionKey(userId: string, connectionId: string): string {
  return `CONNECTION#${userId}#${connectionId}`;
}

/** A live connection is kept as long as the refresh token it renewed last. */
function liveUntil(lastUsedAt: Instant, days: number): Instant {
  return lastUsedAt.plusDays(days);
}

/** A revoked connection, and its refusals, are kept for the Audit page (RN-AUD-018). */
function keptUntil(at: Instant): Instant {
  return at.plusDays(ACCESS_LIMITS.connectionTrailDays);
}

function connectionOf(item: Item): Connection {
  return {
    connectionId: String(item['connectionId']),
    userId: String(item['userId']),
    agent: need(AgentIdentity.create(String(item['clientId']), String(item['clientName']))),
    connectedAt: need(Instant.fromISO(String(item['connectedAt']))),
    lastUsedAt: need(Instant.fromISO(String(item['lastUsedAt']))),
    revokedAt:
      typeof item['revokedAt'] === 'string' ? need(Instant.fromISO(item['revokedAt'])) : null,
    unexpectedAddresses:
      typeof item['unexpectedPublishedAt'] === 'string' &&
      typeof item['unexpectedSentTo'] === 'string'
        ? { publishedAt: item['unexpectedPublishedAt'], sentTo: item['unexpectedSentTo'] }
        : null,
  };
}

/**
 * The face of one person INSIDE this subscription (RN-ACC-022).
 *
 * Keyed under the subscription like everything else, so INV-01 holds
 * and no third exception of it is opened: a picture is data of the
 * membership. The bytes live on the item, not in the object store, because an
 * avatar is bounded rather than budgeted — the interface draws it down to
 * `avatarSide` pixels before sending it and the use case refuses anything over
 * `avatarMaxBytes`. At that size, replacing a picture OVERWRITES the old one,
 * and there is nothing left behind for a purge to find.
 */
export class DynamoAvatarRepository implements AvatarRepository {
  constructor(
    private readonly sub: SubscriptionContext,
    private readonly db: DynamoDBDocumentClient,
    private readonly tableName: string,
  ) {}

  private key(user: UserId): Item {
    return { PK: `S#${this.sub.subscriptionId.value}`, SK: `AVATAR#${user.value}` };
  }

  async find(user: UserId): Promise<MemberAvatar | null> {
    const found = await this.db.send(
      new GetCommand({ TableName: this.tableName, Key: this.key(user) }),
    );
    const item = found.Item as Item | undefined;
    if (!item) return null;
    const source = AvatarSource.create(String(item['source'] ?? ''));
    const picture = item['picture'] as Uint8Array | undefined;
    return {
      source: source.ok ? source.value : AvatarSource.DEFAULT,
      picture: picture ? new Uint8Array(picture) : null,
      mime: item['mime'] ? String(item['mime']) : null,
    };
  }

  async save(user: UserId, avatar: MemberAvatar): Promise<void> {
    await this.db.send(
      new PutCommand({
        TableName: this.tableName,
        Item: {
          ...this.key(user),
          entity: 'AVATAR',
          userId: user.value,
          source: avatar.source.name,
          // Written only when there is one: an item carrying an empty binary
          // is an item that says a picture exists.
          ...(avatar.picture && avatar.mime ? { picture: avatar.picture, mime: avatar.mime } : {}),
        },
      }),
    );
  }
}

/** The prefix of the shares of one notebook, under the owner's subscription. */
const sharePrefix = (notebookId: NotebookId | null): string =>
  notebookId ? `SHARE#${notebookId.value}#USER#` : 'SHARE#';

function ownerKey(share: Share): Item {
  return {
    PK: `S#${share.ownerSubscriptionId.value}`,
    SK: `${sharePrefix(share.notebookId)}${share.granteeUserId.value}`,
  };
}

function granteeKey(grantee: UserId, notebookId: NotebookId): Item {
  return { PK: `USER#${grantee.value}`, SK: `SHARED#${notebookId.value}` };
}

/** The one fact both items of a share carry, keyed for the side it is written on. */
function shareItem(share: Share, key: Item, entity: 'SHARE' | 'SHARED'): Item {
  return {
    ...key,
    entity,
    notebookId: share.notebookId.value,
    ownerSubscriptionId: share.ownerSubscriptionId.value,
    ownerUserId: share.ownerUserId.value,
    ownerEmail: share.ownerEmail.value,
    granteeUserId: share.granteeUserId.value,
    granteeEmail: share.granteeEmail.value,
    profile: share.profile,
    pendingProfile: share.pendingProfile,
    pendingSince: share.pendingSince?.toISOString() ?? null,
    state: share.state,
    sharedAt: share.sharedAt.toISOString(),
    answeredAt: share.answeredAt?.toISOString() ?? null,
    notifyOwner: share.notifyOwner,
    ownerSeenAt: share.ownerSeenAt?.toISOString() ?? null,
  };
}

function profileOf(value: unknown): ShareProfile | null {
  return SHARE_PROFILES.includes(value as ShareProfile) ? (value as ShareProfile) : null;
}

function parseShare(item: Item): Share {
  return Share.rehydrate(
    {
      notebookId: need(NotebookId.create(String(item['notebookId']))),
      ownerSubscriptionId: need(SubscriptionId.fromClaim(String(item['ownerSubscriptionId']))),
      ownerUserId: need(UserId.create(String(item['ownerUserId']))),
      ownerEmail: need(Email.create(String(item['ownerEmail']))),
      granteeUserId: need(UserId.create(String(item['granteeUserId']))),
      granteeEmail: need(Email.create(String(item['granteeEmail']))),
      // A share written before the profiles (#347) carries `access: read`, and is a reader.
      profile: profileOf(item['profile']) ?? 'reader',
      pendingProfile: profileOf(item['pendingProfile']),
      pendingSince: item['pendingSince']
        ? need(Instant.fromISO(String(item['pendingSince'])))
        : null,
      state: String(item['state']) as ShareState,
      sharedAt: need(Instant.fromISO(String(item['sharedAt']))),
      answeredAt: item['answeredAt'] ? need(Instant.fromISO(String(item['answeredAt']))) : null,
      notifyOwner: Boolean(item['notifyOwner']),
      ownerSeenAt: item['ownerSeenAt'] ? need(Instant.fromISO(String(item['ownerSeenAt']))) : null,
    },
    item['entity'] === 'SHARED' ? 'grantee' : 'owner',
  );
}

type Condition = {
  ConditionExpression: string;
  ExpressionAttributeNames: Record<string, string>;
  ExpressionAttributeValues?: Record<string, unknown>;
};

/** The item still holds what the share was read as, read as `parseShare` reads it. */
function holdsCondition(reading: ShareReading): Condition {
  const names = {
    '#state': 'state',
    '#sharedAt': 'sharedAt',
    '#profile': 'profile',
    '#pendingProfile': 'pendingProfile',
  };
  const values: Record<string, unknown> = {
    ':state': reading.state,
    ':sharedAt': reading.sharedAt.toISOString(),
    ':profile': reading.profile,
  };
  // A share written before the profiles carries none, and is read as a reader.
  const profile =
    reading.profile === 'reader'
      ? '(#profile = :profile OR attribute_not_exists(#profile))'
      : '#profile = :profile';
  let pending: string;
  if (reading.pendingProfile) {
    values[':pendingProfile'] = reading.pendingProfile;
    pending = '#pendingProfile = :pendingProfile';
  } else {
    values[':null'] = 'NULL';
    pending = '(attribute_not_exists(#pendingProfile) OR attribute_type(#pendingProfile, :null))';
  }
  return {
    ConditionExpression: `#state = :state AND #sharedAt = :sharedAt AND ${profile} AND ${pending}`,
    ExpressionAttributeNames: names,
    ExpressionAttributeValues: values,
  };
}

/**
 * The condition of each of the two items of a share on a save (the contract of
 * `ShareRepository`): the item it was read from exists and still holds what it
 * was read as, and the other one is gone or holds the same; for a share just
 * offered, neither waits for an answer nor is accepted.
 */
function shareConditions(share: Share): { owner: Condition; grantee: Condition } {
  const { reading } = share;
  if (!reading) {
    const free: Condition = {
      ConditionExpression: 'attribute_not_exists(PK) OR NOT (#state IN (:pending, :accepted))',
      ExpressionAttributeNames: { '#state': 'state' },
      ExpressionAttributeValues: { ':pending': 'pending', ':accepted': 'accepted' },
    };
    return { owner: free, grantee: free };
  }
  const holds = holdsCondition(reading);
  const read: Condition = {
    ...holds,
    ConditionExpression: `attribute_exists(PK) AND ${holds.ConditionExpression}`,
  };
  const other: Condition = {
    ...holds,
    ConditionExpression: `attribute_not_exists(PK) OR (${holds.ConditionExpression})`,
  };
  return reading.side === 'owner'
    ? { owner: read, grantee: other }
    : { owner: other, grantee: read };
}

/**
 * Exception 1 widened (INV-01): a share is kept
 * under the owner's subscription and, in the same transaction, under the
 * grantee, beside their links to subscriptions.
 *
 *   S#{owner}      / SHARE#{notebookId}#USER#{grantee}   the owner's side
 *   USER#{grantee} / SHARED#{notebookId}                 the grantee's side
 *
 * The events of a transition ride in the same transaction, on the outbox of
 * the owner's subscription, because who could reach a notebook is part of its
 * life (RN-AUD-011).
 */
/**
 * Every read of a share is strongly consistent (#390): the owner shares and
 * the grantee accepts, the grantee accepts and leaves, one request after the
 * other, and an eventually consistent read a moment after the write found
 * nothing and answered that the notebook was not found. A share is one small
 * item, so the read costs one unit where it cost half.
 */
export class DynamoShareRepository implements ShareRepository {
  constructor(
    private readonly db: DynamoDBDocumentClient,
    private readonly tableName: string,
    private readonly outbox: OutboxSink,
  ) {}

  async save(share: Share): Promise<Result<void, ConcurrencyError>> {
    const when = shareConditions(share);
    return this.write(share, [
      {
        Put: {
          TableName: this.tableName,
          Item: shareItem(share, ownerKey(share), 'SHARE'),
          ...when.owner,
        },
      },
      {
        Put: {
          TableName: this.tableName,
          Item: shareItem(share, granteeKey(share.granteeUserId, share.notebookId), 'SHARED'),
          ...when.grantee,
        },
      },
    ]);
  }

  async saveRevoked(share: Share): Promise<Result<void, ConcurrencyError>> {
    const when = shareConditions(share);
    return this.write(share, [
      { Delete: { TableName: this.tableName, Key: ownerKey(share), ...when.owner } },
      {
        Put: {
          TableName: this.tableName,
          Item: shareItem(share, granteeKey(share.granteeUserId, share.notebookId), 'SHARED'),
          ...when.grantee,
        },
      },
    ]);
  }

  async saveClosedByGrantee(share: Share): Promise<Result<void, ConcurrencyError>> {
    const when = shareConditions(share);
    return this.write(share, [
      {
        Put: {
          TableName: this.tableName,
          Item: shareItem(share, ownerKey(share), 'SHARE'),
          ...when.owner,
        },
      },
      {
        Delete: {
          TableName: this.tableName,
          Key: granteeKey(share.granteeUserId, share.notebookId),
          ...when.grantee,
        },
      },
    ]);
  }

  async saveOwnerSide(share: Share): Promise<Result<void, ConcurrencyError>> {
    const when = shareConditions(share);
    try {
      await this.db.send(
        new PutCommand({
          TableName: this.tableName,
          Item: shareItem(share, ownerKey(share), 'SHARE'),
          ...when.owner,
        }),
      );
    } catch (error) {
      if ((error as { name?: string })?.name === 'ConditionalCheckFailedException') {
        return { ok: false, error: new ConcurrencyError() };
      }
      throw error;
    }
    return ok();
  }

  async removeOutgoing(share: Share): Promise<void> {
    await this.db.send(new DeleteCommand({ TableName: this.tableName, Key: ownerKey(share) }));
  }

  async findOutgoing(
    owner: SubscriptionContext,
    notebookId: NotebookId,
    grantee: UserId,
  ): Promise<Share | null> {
    const response = await this.db.send(
      new GetCommand({
        TableName: this.tableName,
        Key: {
          PK: `S#${owner.subscriptionId.value}`,
          SK: `${sharePrefix(notebookId)}${grantee.value}`,
        },
        ConsistentRead: true,
      }),
    );
    return response.Item ? parseShare(response.Item as Item) : null;
  }

  async listOutgoing(owner: SubscriptionContext, notebookId: NotebookId | null): Promise<Share[]> {
    return (await this.query(`S#${owner.subscriptionId.value}`, sharePrefix(notebookId))).map(
      parseShare,
    );
  }

  async findIncoming(grantee: UserId, notebookId: NotebookId): Promise<Share | null> {
    const response = await this.db.send(
      new GetCommand({
        TableName: this.tableName,
        Key: granteeKey(grantee, notebookId),
        ConsistentRead: true,
      }),
    );
    return response.Item ? parseShare(response.Item as Item) : null;
  }

  async listIncoming(grantee: UserId): Promise<Share[]> {
    return (await this.query(`USER#${grantee.value}`, 'SHARED#')).map(parseShare);
  }

  async dismissIncoming(grantee: UserId, notebookId: NotebookId): Promise<void> {
    await this.db.send(
      new DeleteCommand({ TableName: this.tableName, Key: granteeKey(grantee, notebookId) }),
    );
  }

  async removeAllOf(owner: SubscriptionContext, notebookId: NotebookId): Promise<void> {
    for (const share of await this.listOutgoing(owner, notebookId)) {
      await this.db.send(
        new TransactWriteCommand({
          TransactItems: [
            { Delete: { TableName: this.tableName, Key: ownerKey(share) } },
            {
              Delete: {
                TableName: this.tableName,
                Key: granteeKey(share.granteeUserId, share.notebookId),
              },
            },
          ],
        }),
      );
    }
  }

  private async query(partition: string, prefix: string): Promise<Item[]> {
    const items: Item[] = [];
    let start: Record<string, unknown> | undefined;
    do {
      const response = await this.db.send(
        new QueryCommand({
          TableName: this.tableName,
          KeyConditionExpression: 'PK = :pk AND begins_with(SK, :prefix)',
          ExpressionAttributeValues: { ':pk': partition, ':prefix': prefix },
          ExclusiveStartKey: start,
          ConsistentRead: true,
        }),
      );
      items.push(...((response.Items ?? []) as Item[]));
      start = response.LastEvaluatedKey as Record<string, unknown> | undefined;
    } while (start);
    return items;
  }

  private async write(
    share: Share,
    writes: NonNullable<TransactItems>,
  ): Promise<Result<void, ConcurrencyError>> {
    const events = share.pullEvents();
    const partition = `S#${share.ownerSubscriptionId.value}`;
    try {
      await this.db.send(
        new TransactWriteCommand({
          TransactItems: [
            ...writes,
            ...events.map((event) => ({
              Put: { TableName: this.tableName, Item: outboxItemFor(event, partition) },
            })),
          ],
        }),
      );
    } catch (error) {
      // A condition of the share's items failed: nothing was written, its events included.
      if (isConditionRefusal(error)) return { ok: false, error: new ConcurrencyError() };
      throw error;
    }
    await this.outbox.published(events);
    return ok();
  }
}

type TransactItems = ConstructorParameters<typeof TransactWriteCommand>[0]['TransactItems'];

/** A transaction cancelled because a condition of one of its items failed, and only for that. */
function isConditionRefusal(error: unknown): boolean {
  const { name, CancellationReasons } = (error ?? {}) as {
    name?: string;
    CancellationReasons?: Array<{ Code?: string }>;
  };
  if (name !== 'TransactionCanceledException') return false;
  // Without the reasons, the only conditions of the transaction are the share's.
  if (!CancellationReasons) return true;
  return CancellationReasons.some((reason) => reason.Code === 'ConditionalCheckFailed');
}
