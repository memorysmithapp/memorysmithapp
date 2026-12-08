/**
 * The reads of the agents, kept for the Audit page (#602, RN-AUD-018): a copy
 * of each read apart from the entry the graph shows for two minutes, kept
 * ninety days and never in the trail (INV-06).
 */

import { describe, expect, it } from 'vitest';
import type { DynamoDBDocumentClient } from '@aws-sdk/lib-dynamodb';
import { SubscriptionId } from '@memorysmithapp/kernel';
import { DynamoActivityLog } from '../src/adapters/aws.js';
import { InMemoryActivityLog } from '../src/adapters/memory.js';
import { READ_KEPT_DAYS } from '../src/domain/ports.js';
import { dynamoTable } from './dynamo-table.js';

const subscription = SubscriptionId.fromClaim('01J8X2K9QZ3M4N5P6R7S8T9V0A');
const NOTEBOOK = '01J8X2K9QZ3M4N5P6R7S8T9V0B';
const who = { userId: 'user-owner', client: 'Claude', person: 'Pedro', session: 'S1' };

describe('the reads kept for the Audit page', () => {
  it('keep a copy of each read, never of a write, newest first over a period', async () => {
    if (!subscription.ok) throw new Error('subscription');
    const table = dynamoTable();
    let now = Date.parse('2026-12-01T10:00:00.000Z');
    const log = new DynamoActivityLog(
      subscription.value,
      table.db as unknown as DynamoDBDocumentClient,
      'mv-discovery',
      () => now,
    );
    await log.record(NOTEBOOK, { kind: 'read', tool: 'read_note', noteId: 'N1', who });
    now += 60_000;
    await log.record(NOTEBOOK, { kind: 'write', tool: 'create_note', who });
    now += 60_000;
    await log.record(NOTEBOOK, { kind: 'read', tool: 'search_notes', query: 'férias', who });

    const all = await log.readsOf(NOTEBOOK, null, null);
    expect(all.map((entry) => entry.tool)).toEqual(['search_notes', 'read_note']);
    expect(all[0]?.who).toMatchObject({ session: 'S1' });
    const first = await log.readsOf(NOTEBOOK, null, '2026-12-01T10:00:30.000Z');
    expect(first.map((entry) => entry.tool)).toEqual(['read_note']);

    // Ninety days on, they are gone, whatever the table has yet expired.
    now += READ_KEPT_DAYS * 86_400_000;
    expect(await log.readsOf(NOTEBOOK, null, null)).toEqual([]);
  });

  it('are kept the same in memory', async () => {
    const log = new InMemoryActivityLog();
    await log.record(NOTEBOOK, { kind: 'read', tool: 'read_note', who });
    await log.record(NOTEBOOK, { kind: 'write', tool: 'update_note', who });
    expect((await log.readsOf(NOTEBOOK, null, null)).map((entry) => entry.tool)).toEqual([
      'read_note',
    ]);
  });
});
