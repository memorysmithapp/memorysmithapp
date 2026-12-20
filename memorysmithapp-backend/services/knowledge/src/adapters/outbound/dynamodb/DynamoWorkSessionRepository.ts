/**
 * The Work sessions of a subscription (#577), in `S#{s}#WORK`: one item per
 * session, written whole only over the version it was loaded at, and one
 * pointer per notebook it touches, written once, so the notebook lists its
 * sessions newest first with a single Query.
 *
 * What an agent does many of at once, a read, the step of a write and the
 * call the gate let through, is an update of the item as it stands instead
 * (#712): DynamoDB applies the updates of one item one after another, so none
 * of them is lost and none is refused for another having landed first. A read
 * and a step raise the version, so a whole write loaded before them is
 * refused and done again over them, never writing them away.
 */

import {
  AgentIdentity,
  ConcurrencyError,
  type DomainError,
  Instant,
  type Result,
  type SubscriptionContext,
  UserId,
} from '@memorysmithapp/kernel';
import type { DynamoDBDocumentClient, TransactWriteCommandInput } from '@aws-sdk/lib-dynamodb';
import {
  BatchGetCommand,
  GetCommand,
  QueryCommand,
  TransactWriteCommand,
  UpdateCommand,
} from '@aws-sdk/lib-dynamodb';
import {
  WorkSession,
  type WorkIntent,
  type WorkSessionResult,
} from '../../../domain/work/WorkSession.js';
import type { WorkSessionRepository } from '../../../domain/ports/index.js';
import { KnowledgeKeys } from './keys.js';
import { isTransactionCanceled } from './DynamoNotebookRepository.js';
import { unwrapOrThrow, type Item } from './items.js';

type TransactItem = NonNullable<TransactWriteCommandInput['TransactItems']>[number];

interface StoredIntent {
  kind: string;
  description: string;
  notebooks: string[];
  /** The agent profile it works as (#586), absent when none. */
  profile?: { notebook: string; name: string };
  created: string[];
  ran: string[];
  addedAt: string;
}

export class DynamoWorkSessionRepository implements WorkSessionRepository {
  private readonly keys: KnowledgeKeys;

  constructor(
    context: SubscriptionContext,
    private readonly db: DynamoDBDocumentClient,
    private readonly tableName: string,
  ) {
    this.keys = new KnowledgeKeys(context.subscriptionId);
  }

  async find(sessionId: string): Promise<WorkSession | null> {
    const found = await this.db.send(
      new GetCommand({
        TableName: this.tableName,
        Key: { PK: this.keys.work(), SK: this.keys.workSession(sessionId) },
        ConsistentRead: true,
      }),
    );
    return found.Item ? parse(found.Item as Item) : null;
  }

  async save(session: WorkSession): Promise<Result<void, DomainError | ConcurrencyError>> {
    const snapshot = session.snapshot();
    const before =
      snapshot.version > 0
        ? await this.db.send(
            new GetCommand({
              TableName: this.tableName,
              Key: { PK: this.keys.work(), SK: this.keys.workSession(snapshot.sessionId) },
              ConsistentRead: true,
              ProjectionExpression: 'pointed',
            }),
          )
        : null;
    const pointed = new Set(
      Array.isArray(before?.Item?.['pointed']) ? (before.Item['pointed'] as string[]) : [],
    );
    const fresh = session.notebooks.filter((notebook) => !pointed.has(notebook));
    const writes: TransactItem[] = [
      {
        Put: {
          TableName: this.tableName,
          Item: {
            ...itemOf(session),
            PK: this.keys.work(),
            SK: this.keys.workSession(snapshot.sessionId),
            pointed: [...pointed, ...fresh],
            version: snapshot.version + 1,
          },
          ...(snapshot.version === 0
            ? { ConditionExpression: 'attribute_not_exists(PK)' }
            : {
                ConditionExpression: 'version = :v',
                ExpressionAttributeValues: { ':v': snapshot.version },
              }),
        },
      },
      ...fresh.map((notebook): TransactItem => ({
        Put: {
          TableName: this.tableName,
          Item: {
            PK: this.keys.work(),
            SK: this.keys.workPointer(notebook, snapshot.sessionId),
            entity: 'WORK_SESSION_POINTER',
            sessionId: snapshot.sessionId,
            notebookId: notebook,
          },
        },
      })),
    ];
    try {
      await this.db.send(new TransactWriteCommand({ TransactItems: writes }));
      return { ok: true, value: undefined };
    } catch (error) {
      if (isTransactionCanceled(error)) return { ok: false, error: new ConcurrencyError() };
      throw error;
    }
  }

  async addRead(session: WorkSession, read: string, at: Instant): Promise<void> {
    await this.update({
      TableName: this.tableName,
      Key: { PK: this.keys.work(), SK: this.keys.workSession(session.sessionId) },
      UpdateExpression:
        'SET #reads = list_append(if_not_exists(#reads, :none), :read), lastCallAt = :at ADD version :one',
      // Already read, or closed meanwhile: nothing to add.
      ConditionExpression:
        'attribute_exists(PK) AND attribute_not_exists(finishedAt) AND NOT contains(#reads, :key)',
      ExpressionAttributeNames: { '#reads': 'reads' },
      ExpressionAttributeValues: {
        ':none': [],
        ':read': [read],
        ':key': read,
        ':at': at.toISOString(),
        ':one': 1,
      },
    });
  }

  async addRan(session: WorkSession, intents: readonly number[], tool: string): Promise<void> {
    // One update per intent: each says on its own whether it already ran the tool.
    for (const index of intents) {
      if (!Number.isInteger(index) || index < 0 || index >= session.intents.length) continue;
      const ran = `#intents[${index}].#ran`;
      await this.update({
        TableName: this.tableName,
        Key: { PK: this.keys.work(), SK: this.keys.workSession(session.sessionId) },
        UpdateExpression: `SET ${ran} = list_append(if_not_exists(${ran}, :none), :tool) ADD version :one`,
        ConditionExpression: `attribute_exists(PK) AND NOT contains(${ran}, :name)`,
        ExpressionAttributeNames: { '#intents': 'intents', '#ran': 'ran' },
        ExpressionAttributeValues: { ':none': [], ':tool': [tool], ':name': tool, ':one': 1 },
      });
    }
  }

  async touch(session: WorkSession, at: Instant): Promise<void> {
    await this.update({
      TableName: this.tableName,
      Key: { PK: this.keys.work(), SK: this.keys.workSession(session.sessionId) },
      UpdateExpression: 'SET lastCallAt = :at',
      // An instant in ISO form sorts as it runs: a later call already said more.
      ConditionExpression:
        'attribute_exists(PK) AND attribute_not_exists(finishedAt) AND lastCallAt < :at',
      ExpressionAttributeValues: { ':at': at.toISOString() },
    });
  }

  /** An update whose condition says there is nothing to change, which then changes nothing. */
  private async update(input: ConstructorParameters<typeof UpdateCommand>[0]): Promise<void> {
    try {
      await this.db.send(new UpdateCommand(input));
    } catch (error) {
      if ((error as { name?: string })?.name !== 'ConditionalCheckFailedException') throw error;
    }
  }

  async unclosedOf(userId: string): Promise<WorkSession[]> {
    const items: Item[] = [];
    let startKey: Record<string, unknown> | undefined;
    do {
      const response = await this.db.send(
        new QueryCommand({
          TableName: this.tableName,
          KeyConditionExpression: 'PK = :pk AND begins_with(SK, :prefix)',
          FilterExpression: 'userId = :user AND attribute_not_exists(finishedAt)',
          ExpressionAttributeValues: {
            ':pk': this.keys.work(),
            ':prefix': 'SESSION#',
            ':user': userId,
          },
          ...(startKey ? { ExclusiveStartKey: startKey } : {}),
        }),
      );
      items.push(...((response.Items ?? []) as Item[]));
      startKey = response.LastEvaluatedKey;
    } while (startKey);
    return items.map(parse);
  }

  async ofNotebook(notebookId: string, limit: number): Promise<WorkSession[]> {
    const pointers = await this.db.send(
      new QueryCommand({
        TableName: this.tableName,
        KeyConditionExpression: 'PK = :pk AND begins_with(SK, :prefix)',
        ExpressionAttributeValues: {
          ':pk': this.keys.work(),
          ':prefix': `NOTEBOOK#${notebookId}#SESSION#`,
        },
        // A session is named by a ULID, so the newest sorts last.
        ScanIndexForward: false,
        Limit: limit,
      }),
    );
    const ids = (pointers.Items ?? []).map((item) => String(item['sessionId']));
    const sessions: WorkSession[] = [];
    for (let at = 0; at < ids.length; at += 100) {
      const chunk = ids.slice(at, at + 100);
      let keys: Array<Record<string, unknown>> = chunk.map((id) => ({
        PK: this.keys.work(),
        SK: this.keys.workSession(id),
      }));
      while (keys.length > 0) {
        const read = await this.db.send(
          new BatchGetCommand({ RequestItems: { [this.tableName]: { Keys: keys } } }),
        );
        sessions.push(...((read.Responses?.[this.tableName] ?? []) as Item[]).map(parse));
        keys = (read.UnprocessedKeys?.[this.tableName]?.Keys ?? []) as Array<
          Record<string, unknown>
        >;
      }
    }
    return sessions.sort((a, b) => b.sessionId.localeCompare(a.sessionId));
  }
}

function itemOf(session: WorkSession): Item {
  const snapshot = session.snapshot();
  return {
    entity: 'WORK_SESSION',
    sessionId: snapshot.sessionId,
    userId: snapshot.userId.value,
    agent: snapshot.agent.toJSON(),
    intents: snapshot.intents.map((intent): StoredIntent => ({
      kind: intent.kind,
      description: intent.description,
      notebooks: [...intent.notebooks],
      ...(intent.profile ? { profile: { ...intent.profile } } : {}),
      created: [...intent.created],
      ran: [...intent.ran],
      addedAt: intent.addedAt.toISOString(),
    })),
    reads: [...snapshot.reads],
    startedAt: snapshot.startedAt.toISOString(),
    lastCallAt: snapshot.lastCallAt.toISOString(),
    // Absent while it is open: what `unclosedOf` filters on.
    ...(snapshot.finishedAt ? { finishedAt: snapshot.finishedAt.toISOString() } : {}),
    result: snapshot.result,
    summary: snapshot.summary,
  };
}

function parse(item: Item): WorkSession {
  const agent = item['agent'] as { clientId: string; clientName: string };
  const instant = (value: unknown) => unwrapOrThrow(Instant.fromISO(String(value)));
  return WorkSession.restore({
    sessionId: String(item['sessionId']),
    userId: unwrapOrThrow(UserId.create(String(item['userId']))),
    agent: unwrapOrThrow(AgentIdentity.create(agent.clientId, agent.clientName)),
    intents: ((item['intents'] ?? []) as StoredIntent[]).map((intent): WorkIntent => ({
      kind: intent.kind,
      description: intent.description,
      notebooks: intent.notebooks ?? [],
      profile: intent.profile ?? null,
      created: intent.created ?? [],
      ran: intent.ran ?? [],
      addedAt: instant(intent.addedAt),
    })),
    reads: (item['reads'] ?? []) as string[],
    startedAt: instant(item['startedAt']),
    lastCallAt: instant(item['lastCallAt']),
    finishedAt: item['finishedAt'] ? instant(item['finishedAt']) : null,
    result: (item['result'] ?? null) as WorkSessionResult | null,
    summary: typeof item['summary'] === 'string' ? item['summary'] : null,
    version: Number(item['version'] ?? 0),
  });
}
