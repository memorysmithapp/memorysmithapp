/**
 * Tags of a notebook (#601): its own, set by whoever administers it and seen
 * by everybody who reaches it, and a person's, seen by that person alone,
 * kept in their subscription whatever subscription the notebook is of.
 */

import { beforeEach, describe, expect, it } from 'vitest';
import { UserId } from '@memorysmithapp/kernel';
import { Email } from '@memorysmithapp/svc-access/domain/values';
import { buildTestApp } from './wiring.js';

type App = ReturnType<typeof buildTestApp>;

let harness: App;
let notebookId: string;
let otherId: string;

const OWNER = { token: 'token-owner', sub: 'user-owner', email: 'owner@example.com' };
const GRANTEE = { token: 'token-grantee', sub: 'user-grantee', email: 'grantee@example.com' };

async function call(
  token: string,
  path: string,
  init: { method?: string; body?: unknown } = {},
): Promise<Response> {
  return harness.app.request(path, {
    method: init.method ?? 'GET',
    headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
    ...(init.body === undefined ? {} : { body: JSON.stringify(init.body) }),
  });
}

async function json<T>(response: Response): Promise<T> {
  return (await response.json()) as T;
}

async function onboard(input: { token: string; sub: string; email: string }): Promise<string> {
  harness.verifier.issue(input.token, { sub: input.sub, email: input.email });
  const created = await call(input.token, '/access/subscriptions', { method: 'POST', body: {} });
  expect(created.status).toBe(201);
  const { subscriptionId } = await json<{ subscriptionId: string }>(created);
  harness.verifier.issue('platform-token', {
    sub: 'platform-admin',
    email: 'admin@memorysmith.app',
    groups: ['platform-admin'],
  });
  const approved = await call(
    'platform-token',
    `/access/platform/subscriptions/${subscriptionId}/approve`,
    {
      method: 'POST',
      body: { status: 'active' },
    },
  );
  expect(approved.status).toBe(204);
  harness.verifier.issue(input.token, {
    sub: input.sub,
    email: input.email,
    subscription_id: subscriptionId,
    subscription_status: 'active',
  });
  // Identity lives in the identity provider, which is where a share looks an e-mail up.
  const email = Email.create(input.email);
  const user = UserId.create(input.sub);
  if (email.ok && user.ok) harness.accounts.register(email.value, user.value);
  return subscriptionId;
}

async function accept(): Promise<void> {
  expect(
    (
      await call(OWNER.token, `/access/notebooks/${notebookId}/shares`, {
        method: 'POST',
        body: { email: GRANTEE.email, profile: 'reader' },
      })
    ).status,
  ).toBe(204);
  expect(
    (await call(GRANTEE.token, `/access/shared/${notebookId}/accept`, { method: 'POST' })).status,
  ).toBe(204);
}

async function create(token: string, name: string): Promise<string> {
  return (
    await json<{ notebookId: string }>(
      await call(token, '/knowledge/notebooks', {
        method: 'POST',
        body: { name, description: '' },
      }),
    )
  ).notebookId;
}

async function tagsOf(token: string): Promise<Record<string, string[]>> {
  const listed = await json<Array<{ notebookId: string; tags: string[] }>>(
    await call(token, '/knowledge/notebooks'),
  );
  return Object.fromEntries(listed.map((notebook) => [notebook.notebookId, notebook.tags]));
}

beforeEach(async () => {
  harness = buildTestApp();
  await onboard(OWNER);
  await onboard(GRANTEE);
  notebookId = await create(OWNER.token, 'Normas');
  otherId = await create(OWNER.token, 'Rascunhos');
});

describe("a notebook's own tags (#601, RN-KNW-111)", () => {
  it('are set whole by whoever administers it, kept as written and once whatever their case', async () => {
    const set = await call(OWNER.token, `/knowledge/notebooks/${notebookId}/tags`, {
      method: 'PUT',
      body: { tags: [' Environment : Production ', 'environment:production', 'school'] },
    });
    expect(set.status).toBe(200);
    expect(await json(set)).toEqual({ tags: ['Environment:Production', 'school'] });
    expect(await tagsOf(OWNER.token)).toEqual({
      [notebookId]: ['Environment:Production', 'school'],
      [otherId]: [],
    });
    // Audited, as every change of the notebook; setting them again records nothing.
    const tagged = () =>
      harness.events.published.filter((event) => event.type === 'NotebookTagged');
    expect(tagged()).toHaveLength(1);
    await call(OWNER.token, `/knowledge/notebooks/${notebookId}/tags`, {
      method: 'PUT',
      body: { tags: ['Environment:Production', 'school'] },
    });
    expect(tagged()).toHaveLength(1);
  });

  it('refuse what is no tag, and more than the limit', async () => {
    for (const tags of [['a:b:c'], ['a,b'], Array.from({ length: 21 }, (_, n) => `t${n}`)]) {
      const refused = await call(OWNER.token, `/knowledge/notebooks/${notebookId}/tags`, {
        method: 'PUT',
        body: { tags },
      });
      expect(refused.status).toBe(400);
    }
  });

  it('are seen by a reader of a shared notebook, who may not set them', async () => {
    await call(OWNER.token, `/knowledge/notebooks/${notebookId}/tags`, {
      method: 'PUT',
      body: { tags: ['environment:production'] },
    });
    await accept();
    const incoming = await json<Array<{ notebookId: string; tags: string[] }>>(
      await call(GRANTEE.token, '/access/shared'),
    );
    expect(incoming).toEqual([
      expect.objectContaining({ notebookId, tags: ['environment:production'] }),
    ]);
    const refused = await call(GRANTEE.token, `/knowledge/notebooks/${notebookId}/tags`, {
      method: 'PUT',
      body: { tags: ['mine'] },
    });
    expect([403, 404]).toContain(refused.status);
  });
});

describe('personal tags (#601, RN-KNW-112)', () => {
  it("are a person's own, on a notebook shared with them, and nobody else sees them", async () => {
    await accept();
    const set = await call(GRANTEE.token, `/knowledge/personal-tags/${notebookId}`, {
      method: 'PUT',
      body: { tags: ['college'] },
    });
    expect(set.status).toBe(200);
    expect(await json(await call(GRANTEE.token, '/knowledge/personal-tags'))).toEqual([
      { notebookId, tags: ['college'] },
    ]);
    // The owner holds none of them, and the notebook's tags are untouched.
    expect(await json(await call(OWNER.token, '/knowledge/personal-tags'))).toEqual([]);
    expect((await tagsOf(OWNER.token))[notebookId]).toEqual([]);
    // None forgets the notebook.
    await call(GRANTEE.token, `/knowledge/personal-tags/${notebookId}`, {
      method: 'PUT',
      body: { tags: [] },
    });
    expect(await json(await call(GRANTEE.token, '/knowledge/personal-tags'))).toEqual([]);
  });

  it('are refused on a notebook out of reach, as if it were not there', async () => {
    const refused = await call(GRANTEE.token, `/knowledge/personal-tags/${notebookId}`, {
      method: 'PUT',
      body: { tags: ['college'] },
    });
    expect(refused.status).toBe(404);
  });
});
