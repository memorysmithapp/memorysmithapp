/**
 * The invitations of the people of an open installation against the real
 * DynamoDB of a deployed environment (#741), under subscriptions and addresses
 * made for the test, so nothing they write meets anything the environment
 * holds.
 *
 * What only the real table can say: that its conditions hold the daily number,
 * the one message a day and the one open invitation of an address, that the
 * history finds its records through the index, and that a sign-in turns an
 * invitation into a subscription with the notebook waiting.
 */

import { randomUUID } from 'node:crypto';
import { afterAll, describe, expect, it } from 'vitest';
import { DynamoDBClient } from '@aws-sdk/client-dynamodb';
import { DeleteCommand, DynamoDBDocumentClient, GetCommand } from '@aws-sdk/lib-dynamodb';
import { FREE_SUBSCRIPTION_ID } from '@memorysmithapp/contracts';
import {
  Authorship,
  Instant,
  NotebookId,
  SubscriptionContext,
  SubscriptionId,
  UserId,
  type Result,
} from '@memorysmithapp/kernel';
import {
  DynamoOnboarding,
  DynamoPlatformAdmin,
  DynamoShareRepository,
  DynamoUserLinkRepository,
} from '../../src/adapters/outbound/dynamodb/DynamoAccess.js';
import { DynamoMemberInvitations } from '../../src/adapters/outbound/dynamodb/DynamoMemberInvitations.js';
import { NULL_OUTBOX_SINK } from '../../src/adapters/outbound/dynamodb/items.js';
import { AcceptMemberInvitation, inviteeKey } from '../../src/application/member-invitations.js';
import type { InvitationOffer } from '../../src/domain/ports/index.js';
import { Email } from '../../src/domain/values.js';

const TABLE_NAME = process.env['ACCESS_TABLE'] ?? '';
if (!TABLE_NAME)
  throw new Error('The adapter tests run against a deployed environment: set ACCESS_TABLE.');

const db = DynamoDBDocumentClient.from(new DynamoDBClient({}), {
  marshallOptions: { removeUndefinedValues: true },
});
const store = new DynamoMemberInvitations(db, TABLE_NAME);

function unwrap<T>(result: Result<T, { message: string }>): T {
  if (!result.ok) throw new Error(result.error.message);
  return result.value;
}

const userOf = (name: string) => unwrap(UserId.create(`${name}-${randomUUID()}`));
const addressOf = () => unwrap(Email.create(`adapter-${randomUUID()}@example.com`));
const ownerOf = () =>
  unwrap(
    SubscriptionContext.fromClaims({
      sub: `owner-${randomUUID()}`,
      subscription_id: SubscriptionId.generate().value,
      subscription_status: 'active',
    }),
  );

const touched = new Set<string>();
afterAll(async () => {
  // The items under the platform's partition: an address left open there would
  // wait for its TTL.
  for (const key of touched) {
    for (const kind of ['INVITEE', 'REFUSED']) {
      await db.send(
        new DeleteCommand({
          TableName: TABLE_NAME,
          Key: { PK: `S#${FREE_SUBSCRIPTION_ID}`, SK: `${kind}#${key}` },
        }),
      );
    }
  }
});

function offerOf(owner: SubscriptionContext, email: Email): InvitationOffer {
  const at = Instant.now();
  touched.add(inviteeKey(email));
  return {
    key: inviteeKey(email),
    email: email.value,
    notebookId: NotebookId.generate(),
    ownerSubscriptionId: owner.subscriptionId,
    ownerUserId: owner.userId,
    ownerEmail: 'owner@example.com',
    profile: 'reader',
    invitedAt: at,
    expiresAt: at.plusDays(7),
  };
}

const offered = (offer: InvitationOffer, joins: string | null = null) =>
  store.invite({
    offer,
    notebookName: 'Adega',
    joins,
    replaces: null,
    forgetAddressAt: offer.expiresAt.plusDays(30),
  });

describe('DynamoMemberInvitations', () => {
  it('holds the e-mails of a day and the one message of each, by the condition of the write', async () => {
    const user = userOf('asker');
    const day = new Date().toISOString().slice(0, 10);
    expect(await store.ask(user, 'a', day, 2)).toBe(true);
    expect(await store.ask(user, 'b', day, 2)).toBe(true);
    expect(await store.ask(user, 'c', day, 2)).toBe(false);
    expect(await store.ask(user, 'a', day, 2)).toBe(true);

    expect(await store.claimMessage(user, 'a', day)).toBe(true);
    expect(await store.claimMessage(user, 'a', day)).toBe(false);
    expect(await store.sentMessage(user, 'a', day)).toBe(true);
    await store.releaseMessage(user, 'a', day);
    expect(await store.claimMessage(user, 'a', day)).toBe(true);
  });

  it('keeps one open invitation an address, which other notebooks join', async () => {
    const email = addressOf();
    const [ana, bia] = [ownerOf(), ownerOf()];
    const first = offerOf(ana, email);
    expect((await offered(first)).ok).toBe(true);
    expect((await offered(offerOf(bia, email))).ok).toBe(false);

    const open = await store.open(first.key);
    const second = offerOf(bia, email);
    expect((await offered(second, open?.invitationId ?? null)).ok).toBe(true);
    expect((await store.open(first.key))?.offers).toHaveLength(2);
    expect(await store.offersOf(bia, second.notebookId)).toHaveLength(1);
    expect(await store.ofInviter(ana)).toMatchObject([{ email: email.value, joinedAt: null }]);
    expect(await store.ofInviter(bia)).toEqual([]);

    // The last notebook taken back cancels it; the one before does not.
    const by = Authorship.byHuman(ana.userId, Instant.now());
    expect(await store.withdraw(ana, first.notebookId, first.key, by)).toMatchObject({
      value: true,
    });
    expect((await store.ofInviter(ana))[0]?.canceledAt).toBeNull();
    expect(await store.withdraw(bia, second.notebookId, second.key, by)).toMatchObject({
      value: true,
    });
    expect((await store.ofInviter(ana))[0]?.canceledAt).not.toBeNull();
    expect(await store.open(first.key)).toBeNull();
  });

  it('refuses an address by the token of its message, and by no other', async () => {
    const key = inviteeKey(addressOf());
    touched.add(key);
    const token = randomUUID();
    await store.keepRefusal(token, key, Instant.now().plusDays(1));
    await store.refuse(randomUUID(), Instant.now());
    expect(await store.refuses(key)).toBe(false);
    await store.refuse(token, Instant.now());
    expect(await store.refuses(key)).toBe(true);
  });

  it('turns the sign-in of the invited person into a subscription, with the notebook waiting', async () => {
    const email = addressOf();
    const owner = ownerOf();
    const offer = offerOf(owner, email);
    await offered(offer);
    const guest = userOf('guest');
    const accept = new AcceptMemberInvitation({
      store,
      onboarding: new DynamoOnboarding(db, TABLE_NAME, NULL_OUTBOX_SINK),
      platform: new DynamoPlatformAdmin(db, TABLE_NAME, NULL_OUTBOX_SINK),
      links: new DynamoUserLinkRepository(db, TABLE_NAME),
      shares: new DynamoShareRepository(db, TABLE_NAME, NULL_OUTBOX_SINK),
    });
    const links = await accept.execute({ user: guest, email, links: [] });
    expect(links).toMatchObject([{ isOwner: true, isDefault: true, status: 'active' }]);

    const stored = await db.send(
      new GetCommand({
        TableName: TABLE_NAME,
        Key: { PK: `S#${links[0]?.subscriptionId ?? ''}`, SK: 'META' },
        ConsistentRead: true,
      }),
    );
    expect(stored.Item).toMatchObject({ quota: '50MB', status: 'active' });
    expect(
      await new DynamoShareRepository(db, TABLE_NAME, NULL_OUTBOX_SINK).listIncoming(guest),
    ).toMatchObject([{ profile: 'reader' }]);
    expect(await store.open(offer.key)).toBeNull();
    expect(await store.offersOf(owner, offer.notebookId)).toEqual([]);
    expect(await store.ofInviter(owner)).toMatchObject([
      { email: email.value, joinedUserId: guest.value },
    ]);
    // Again finds nothing to give.
    expect(await accept.execute({ user: guest, email, links })).toEqual(links);
  });
});
