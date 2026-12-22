/**
 * A share is written only while it holds what it was read as (RN-ACC-028):
 * an acceptance read before a revocation landed finds the grantee's item
 * revoked, and the table refuses it, writing nothing.
 */

import { describe, expect, it } from 'vitest';
import {
  Authorship,
  ConcurrencyError,
  type DomainEvent,
  Instant,
  NotebookId,
  SubscriptionId,
  UserId,
} from '@memorysmithapp/kernel';
import { DynamoShareRepository } from '../src/adapters/outbound/dynamodb/DynamoAccess.js';
import { Share, type ShareProps } from '../src/domain/share/Share.js';
import { Email } from '../src/domain/values.js';

function value<T>(result: { ok: true; value: T } | { ok: false }): T {
  if (!result.ok) throw new Error('A value of the test was refused');
  return result.value;
}

const GRANTEE = value(UserId.create('user-grantee'));
const OWNER = value(UserId.create('user-owner'));

const PROPS: ShareProps = {
  notebookId: value(NotebookId.create('01JBQ2X0000000000000000001')),
  ownerSubscriptionId: value(SubscriptionId.fromClaim('01JBQ2X0000000000000000002')),
  ownerUserId: OWNER,
  ownerEmail: value(Email.create('owner@example.com')),
  granteeUserId: GRANTEE,
  granteeEmail: value(Email.create('grantee@example.com')),
  profile: 'reader',
  pendingProfile: null,
  pendingSince: null,
  state: 'pending',
  sharedAt: value(Instant.fromISO('2026-12-01T10:00:00.000Z')),
  answeredAt: null,
  notifyOwner: false,
  ownerSeenAt: null,
};

interface TransactItem {
  Put?: { Item: Record<string, unknown>; ConditionExpression?: string };
  Delete?: { Key: Record<string, unknown>; ConditionExpression?: string };
}

/** A table that records each transaction, and refuses them when told to. */
function table(refuse = false) {
  const transactions: TransactItem[][] = [];
  const published: DomainEvent[][] = [];
  const db = {
    send: async (command: { input: { TransactItems?: TransactItem[] } }) => {
      transactions.push(command.input.TransactItems ?? []);
      if (refuse) {
        throw Object.assign(new Error('Transaction cancelled'), {
          name: 'TransactionCanceledException',
          CancellationReasons: [{ Code: 'None' }, { Code: 'ConditionalCheckFailed' }],
        });
      }
      return {};
    },
  };
  const shares = new DynamoShareRepository(db as never, 'mv-access', {
    published: async (events) => {
      published.push(events);
    },
  });
  return { shares, transactions, published };
}

const conditionOf = (item: TransactItem | undefined): string | undefined =>
  item?.Put?.ConditionExpression ?? item?.Delete?.ConditionExpression;

describe('the writes of a share', () => {
  it('hold the item it was read from to what it held, and the other to the same or nothing', async () => {
    const { shares, transactions } = table();
    const share = Share.rehydrate(PROPS, 'grantee');
    value(share.accept(Authorship.byHuman(GRANTEE)));

    expect((await shares.save(share)).ok).toBe(true);

    const [owner, grantee] = transactions[0] ?? [];
    expect(conditionOf(grantee)).toMatch(/^attribute_exists\(PK\) AND #state = :state/);
    expect(conditionOf(owner)).toMatch(/^attribute_not_exists\(PK\) OR \(#state = :state/);
    expect(owner?.Put?.Item['state']).toBe('accepted');
  });

  it('refuse an acceptance the table finds changed, writing and publishing nothing', async () => {
    const { shares, published } = table(true);
    const share = Share.rehydrate(PROPS, 'grantee');
    value(share.accept(Authorship.byHuman(GRANTEE)));

    const saved = await shares.save(share);

    expect(saved.ok).toBe(false);
    if (!saved.ok) expect(saved.error).toBeInstanceOf(ConcurrencyError);
    expect(published).toEqual([]);
  });

  it('hold a revocation to the share the owner read', async () => {
    const { shares, transactions } = table();
    const share = Share.rehydrate(PROPS, 'owner');
    value(share.revoke(Authorship.byHuman(OWNER)));

    expect((await shares.saveRevoked(share)).ok).toBe(true);

    const [owner, grantee] = transactions[0] ?? [];
    expect(owner?.Delete).toBeDefined();
    expect(conditionOf(owner)).toMatch(/^attribute_exists\(PK\) AND #state = :state/);
    expect(conditionOf(grantee)).toMatch(/^attribute_not_exists\(PK\) OR \(/);
  });

  it('offer a share only where none waits for an answer or is accepted', async () => {
    const { shares, transactions } = table();
    const share = value(
      Share.offer(
        {
          notebookId: PROPS.notebookId,
          ownerSubscriptionId: PROPS.ownerSubscriptionId,
          ownerUserId: OWNER,
          ownerEmail: PROPS.ownerEmail,
          granteeUserId: GRANTEE,
          granteeEmail: PROPS.granteeEmail,
          profile: 'reader',
        },
        Authorship.byHuman(OWNER),
      ),
    );

    expect((await shares.save(share)).ok).toBe(true);

    for (const item of (transactions[0] ?? []).slice(0, 2)) {
      expect(conditionOf(item)).toBe(
        'attribute_not_exists(PK) OR NOT (#state IN (:pending, :accepted))',
      );
    }
  });
});
