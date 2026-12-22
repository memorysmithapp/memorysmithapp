/**
 * Sharing a notebook with somebody who has no subscription invites them, in
 * the open edition (#741, RN-SUB-037 to RN-SUB-041), held against the whole
 * core: the owner asks, the message leaves, the person signs in with that
 * address, and the notebook waits for their answer.
 */

import { beforeEach, describe, expect, it } from 'vitest';
import { FREE_SUBSCRIPTION_ID, INVITATION_REFUSALS_ROUTE } from '@memorysmithapp/contracts';
import { Instant, NotebookId, SubscriptionContext, UserId } from '@memorysmithapp/kernel';
import type { SignInLink } from '@memorysmithapp/svc-access/application/free';
import {
  AcceptMemberInvitation,
  inviteeKey,
  quotable,
} from '@memorysmithapp/svc-access/application/member-invitations';
import { Email } from '@memorysmithapp/svc-access/domain/values';
import { buildTestApp } from './wiring.js';

type App = ReturnType<typeof buildTestApp>;
let harness: App;
let notebookId: string;

const ADMIN = 'token-platform';
const OWNER = { token: 'token-owner', sub: 'user-owner', email: 'owner@example.com' };
const OTHER = { token: 'token-other', sub: 'user-other', email: 'other@example.com' };
const GUEST = { token: 'token-guest', sub: 'user-guest', email: 'guest@example.com' };

function must<T>(result: { ok: true; value: T } | { ok: false; error: { message: string } }): T {
  if (!result.ok) throw new Error(result.error.message);
  return result.value;
}
const email = (raw: string) => must(Email.create(raw));
const user = (raw: string) => must(UserId.create(raw));

async function call(token: string | null, path: string, method = 'GET', body?: unknown) {
  return harness.app.request(path, {
    method,
    headers: {
      ...(token ? { authorization: `Bearer ${token}` } : {}),
      'content-type': 'application/json',
    },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
}

async function json<T>(answer: Response | Promise<Response>): Promise<T> {
  return (await (await answer).json()) as T;
}

async function onboard(person: typeof OWNER, status: 'active' | null = 'active'): Promise<string> {
  harness.verifier.issue(person.token, { sub: person.sub, email: person.email });
  const { subscriptionId } = await json<{ subscriptionId: string }>(
    call(person.token, '/access/subscriptions', 'POST', {}),
  );
  if (status) {
    await call(ADMIN, `/access/platform/subscriptions/${subscriptionId}/approve`, 'POST', {
      status,
    });
    session(person, subscriptionId);
  }
  harness.accounts.register(email(person.email), user(person.sub));
  return subscriptionId;
}

function session(person: typeof OWNER, subscriptionId: string): void {
  harness.verifier.issue(person.token, {
    sub: person.sub,
    email: person.email,
    subscription_id: subscriptionId,
    subscription_status: 'active',
  });
}

async function notebookOf(token: string, name: string): Promise<string> {
  const made = await json<{ notebookId: string }>(
    call(token, '/knowledge/notebooks', 'POST', { name, description: '' }),
  );
  return made.notebookId;
}

const share = (body: object, token = OWNER.token, notebook = notebookId) =>
  call(token, `/access/notebooks/${notebook}/shares`, 'POST', { profile: 'reader', ...body });

const invite = (to = GUEST.email, token = OWNER.token, notebook = notebookId) =>
  share({ email: to, invite: true, locale: 'en_US' }, token, notebook);

const reasonOf = async (answer: Response) =>
  (await json<{ details?: { reason?: string } }>(answer)).details?.reason;

/** The person signs in, and their next token names the subscription they own. */
async function signIn(person = GUEST, links: SignInLink[] = []): Promise<SignInLink[]> {
  const after = await harness.acceptInvitation(user(person.sub), email(person.email), links);
  const own = after.find((link) => link.isOwner);
  if (own) session(person, own.subscriptionId);
  return after;
}

const own = (token = OWNER.token) =>
  json<Array<{ email: string | null; outcome: string; notebookName: string }>>(
    call(token, '/access/invitations'),
  );
const listed = (notebook = notebookId, token = OWNER.token) =>
  json<Array<{ invitee: string; email: string; expired: boolean }>>(
    call(token, `/access/notebooks/${notebook}/invitations`),
  );

beforeEach(async () => {
  harness = buildTestApp(undefined, { edition: 'open' });
  harness.verifier.issue(ADMIN, {
    sub: 'platform-admin',
    email: 'admin@memorysmith.app',
    groups: ['platform-admin'],
  });
  await onboard(OWNER);
  notebookId = await notebookOf(OWNER.token, 'Adega');
});

describe('sharing with an e-mail that has no subscription', () => {
  it('says so, keeping and sending nothing, until the owner invites it', async () => {
    const asked = await share({ email: GUEST.email });
    expect(asked.status).toBe(409);
    expect(await reasonOf(asked)).toBe('NO_SUBSCRIPTION');
    expect(harness.notices.sent).toEqual([]);
    expect(await own()).toEqual([]);

    expect((await invite()).status).toBe(204);
    expect(harness.notices.memberInvitations.get(GUEST.email)).toMatchObject({
      inviterEmail: OWNER.email,
      notebookName: 'Adega',
    });
    expect(await listed()).toMatchObject([{ email: GUEST.email, expired: false }]);
    expect(await own()).toMatchObject([
      { email: GUEST.email, outcome: 'waiting', notebookName: 'Adega' },
    ]);
  });

  it('shares as always with an e-mail that has one', async () => {
    await onboard(GUEST);
    expect((await share({ email: GUEST.email })).status).toBe(204);
    expect(await json(call(GUEST.token, '/access/shared'))).toMatchObject([
      { notebookId, state: 'pending' },
    ]);
  });

  it('refuses a subscription the platform closed, and the administrator, with no word of why', async () => {
    const id = await onboard(GUEST);
    await call(ADMIN, `/access/platform/subscriptions/${id}/suspend`, 'POST', {});
    for (const each of [GUEST.email, 'admin@memorysmith.app']) {
      const refused = await invite(each);
      expect(refused.status, each).toBe(409);
      expect(await reasonOf(refused)).toBe('NOT_INVITABLE');
    }
    expect(harness.notices.sent).toEqual([]);
  });

  it('answers nothing about an e-mail past the daily number, and still about one already asked', async () => {
    expect(
      (await call(OWNER.token, '/access/platform/member-invitations', 'PUT', { dailyEmails: 9 }))
        .status,
    ).toBe(404);
    expect(
      (await call(ADMIN, '/access/platform/member-invitations', 'PUT', { dailyEmails: 2 })).status,
    ).toBe(204);
    await share({ email: 'a@example.com' });
    await share({ email: 'b@example.com' });
    const past = await share({ email: 'c@example.com' });
    expect(past.status).toBe(413);
    expect(await reasonOf(past)).toBe('DAILY_EMAILS');
    expect(await reasonOf(await share({ email: 'a@example.com' }))).toBe('NO_SUBSCRIPTION');
  });

  it('sends one address one message a day from one person', async () => {
    await invite();
    const second = await notebookOf(OWNER.token, 'Viagens');
    expect((await invite(GUEST.email, OWNER.token, second)).status).toBe(204);
    const [line] = await listed();
    const again = await call(
      OWNER.token,
      `/access/notebooks/${notebookId}/invitations/${line?.invitee}/message`,
      'POST',
      {},
    );
    expect(await reasonOf(again)).toBe('SENT_TODAY');
    expect(harness.notices.sent).toHaveLength(1);
  });

  it('never invites an address that asked for no other invitation', async () => {
    await invite();
    const token = harness.notices.memberInvitations.get(GUEST.email)?.refusalToken;
    for (const each of ['nonsense', token]) {
      expect((await call(null, INVITATION_REFUSALS_ROUTE, 'POST', { token: each })).status).toBe(
        204,
      );
    }
    await onboard(OTHER);
    const refused = await invite(
      GUEST.email,
      OTHER.token,
      await notebookOf(OTHER.token, 'Receitas'),
    );
    expect(await reasonOf(refused)).toBe('NOT_INVITABLE');
  });
});

describe('the sign-in of an invited person', () => {
  it('starts a subscription of 50 MB, with the notebook waiting for their answer', async () => {
    await invite();
    const links = await signIn();
    expect(links).toMatchObject([{ isOwner: true, isDefault: true, status: 'active' }]);
    const found = await json<{ subscriptions: Array<{ quota: string; quotaBytes: number }> }>(
      call(GUEST.token, '/access/session'),
    );
    expect(found.subscriptions).toMatchObject([{ quota: '50MB', quotaBytes: 50 * 1024 * 1024 }]);
    expect(await json(call(GUEST.token, '/access/shared'))).toMatchObject([
      { notebookId, ownerEmail: OWNER.email, state: 'pending', profile: 'reader' },
    ]);
    expect((await call(GUEST.token, `/access/shared/${notebookId}/accept`, 'POST')).status).toBe(
      204,
    );
    expect((await call(GUEST.token, `/knowledge/notebooks/${notebookId}`)).status).toBe(200);
    expect(await listed()).toEqual([]);
    expect(await own()).toMatchObject([{ email: GUEST.email, outcome: 'joined' }]);
    // A second sign-in finds nothing to accept.
    expect(await signIn(GUEST, links)).toEqual(links);
    expect(harness.accessDb.subscriptions.size).toBe(2);
  });

  it('gives nothing to another address', async () => {
    await invite();
    expect(await signIn(OTHER)).toEqual([]);
    expect(await own()).toMatchObject([{ outcome: 'waiting' }]);
  });

  it('is reached from the free subscription, whose link stays for its settling', async () => {
    harness.accounts.register(email(GUEST.email), user(GUEST.sub));
    await invite();
    const free = {
      subscriptionId: FREE_SUBSCRIPTION_ID,
      isOwner: false,
      isDefault: true,
      status: 'active',
    };
    expect(await signIn(GUEST, [free])).toMatchObject([
      { subscriptionId: FREE_SUBSCRIPTION_ID, isDefault: false },
      { isOwner: true, isDefault: true, status: 'active' },
    ]);
  });

  it('approves the subscription they had asked for, with the quota of an invitation', async () => {
    const id = await onboard(GUEST, null);
    expect((await invite()).status).toBe(204);
    const links = await signIn(GUEST, [
      { subscriptionId: id, isOwner: true, isDefault: true, status: 'pending_approval' },
    ]);
    expect(links).toMatchObject([{ subscriptionId: id, status: 'active' }]);
    const stored = harness.accessDb.subscriptions.get(`S#${id}`)?.subscription;
    expect([stored?.status.name, stored?.quota.name]).toEqual(['active', '50MB']);
  });

  it('brings every notebook offered, and the history names who invited first', async () => {
    await invite();
    await onboard(OTHER);
    const theirs = await notebookOf(OTHER.token, 'Receitas');
    await invite(GUEST.email, OTHER.token, theirs);
    await signIn();
    const shared = await json<Array<{ notebookId: string }>>(call(GUEST.token, '/access/shared'));
    expect(shared.map((each) => each.notebookId).sort()).toEqual([notebookId, theirs].sort());
    expect(await own(OTHER.token)).toEqual([]);
    expect(await json(call(ADMIN, '/access/platform/member-invitations'))).toMatchObject({
      dailyEmails: 100,
      invitations: [
        {
          inviterEmail: OWNER.email,
          email: GUEST.email,
          outcome: 'joined',
          joinedUserId: GUEST.sub,
        },
      ],
    });
  });

  it('gives nothing once the invitation expired', async () => {
    await invite();
    const later = Instant.now().plusDays(8);
    const refused = await new AcceptMemberInvitation({
      store: harness.invitationStore,
      onboarding: null as never,
      platform: null as never,
      links: null as never,
      shares: null as never,
      clock: () => later,
    }).execute({ user: user(GUEST.sub), email: email(GUEST.email), links: [] });
    expect(refused).toEqual([]);
  });
});

describe('taking an invitation back', () => {
  it('cancels it, and the sign-in finds none', async () => {
    await invite();
    const [line] = await listed();
    const path = `/access/notebooks/${notebookId}/invitations/${line?.invitee}`;
    expect((await call(OWNER.token, path, 'DELETE')).status).toBe(204);
    expect((await call(OWNER.token, path, 'DELETE')).status).toBe(404);
    expect(await signIn()).toEqual([]);
    expect(await own()).toMatchObject([{ outcome: 'canceled' }]);
  });

  it('leaves the invitation when only its notebook was deleted', async () => {
    await invite();
    expect((await call(OWNER.token, `/knowledge/notebooks/${notebookId}`, 'DELETE')).status).toBe(
      204,
    );
    expect(await signIn()).toHaveLength(1);
    expect(await json(call(GUEST.token, '/access/shared'))).toEqual([]);
    expect(await own()).toMatchObject([{ outcome: 'joined', notebookName: 'Adega' }]);
  });
});

it('nobody asks for the quota an invitation gives', async () => {
  harness.verifier.issue(GUEST.token, { sub: GUEST.sub, email: GUEST.email });
  const asked = await call(GUEST.token, '/access/subscriptions', 'POST', { quota: '50MB' });
  expect(asked.status).toBe(400);
});

it('exists only in the open edition, where sharing answers the same for every e-mail', async () => {
  harness = buildTestApp();
  harness.verifier.issue(ADMIN, {
    sub: 'platform-admin',
    email: 'admin@memorysmith.app',
    groups: ['platform-admin'],
  });
  await onboard(OWNER);
  const notebook = await notebookOf(OWNER.token, 'Adega');
  expect((await invite(GUEST.email, OWNER.token, notebook)).status).toBe(204);
  expect((await call(OWNER.token, '/access/invitations')).status).toBe(404);
  expect((await call(ADMIN, '/access/platform/member-invitations')).status).toBe(404);
  const context = must(
    SubscriptionContext.fromClaims({
      sub: OWNER.sub,
      subscription_id: '01J8X2K9QZ3M4N5P6R7S8T9V0A',
      subscription_status: 'active',
    }),
  );
  expect(
    await harness.invitationStore.offersOf(context, must(NotebookId.create(notebook))),
  ).toEqual([]);
  expect(await harness.invitationStore.open(inviteeKey(email(GUEST.email)))).toBeNull();
});

it('quotes only words a mail client would not turn into a link', () => {
  expect(quotable('  Adega\nde  casa ')).toBe('Adega de casa');
  expect(quotable('x'.repeat(100))).toHaveLength(80);
  for (const text of ['', 'see https://evil.test', 'www.evil', 'evil.com now', 'a@b']) {
    expect(quotable(text), text).toBeNull();
  }
});
