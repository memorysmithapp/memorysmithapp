/**
 * The Audit page (#602), through the real app of the core: one timeline of
 * the trail, the Work sessions and the reads of the agents across the
 * notebooks a person reaches, newest first, filtered and paged
 * (RN-AUD-016 to RN-AUD-019).
 */

import { beforeEach, describe, expect, it } from 'vitest';
import type { TimelinePageDto } from '@memorysmithapp/contracts';
import { UserId } from '@memorysmithapp/kernel';
import { Email } from '@memorysmithapp/svc-access/domain/values';
import { buildTestApp, CONNECTOR_CLIENT_ID, SIGNED_WITH_IAM } from './wiring.js';

type App = ReturnType<typeof buildTestApp>;
let harness: App;

const OWNER = { token: 'token-owner', sub: 'user-owner', email: 'owner@example.com' };
const GRANTEE = { token: 'token-grantee', sub: 'user-grantee', email: 'grantee@example.com' };
const EXPIRES = Math.floor(Date.now() / 1000) + 3600;
let AGENT = '';
let ownerSubscription = '';
let normas = '';
let rascunhos = '';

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

async function json<T>(response: Promise<Response> | Response): Promise<T> {
  return (await (await response).json()) as T;
}

async function onboard(input: { token: string; sub: string; email: string }): Promise<string> {
  harness.verifier.issue(input.token, { sub: input.sub, email: input.email });
  const { subscriptionId } = await json<{ subscriptionId: string }>(
    call(input.token, '/access/subscriptions', { method: 'POST', body: {} }),
  );
  harness.verifier.issue('platform-token', {
    sub: 'platform-admin',
    email: 'admin@memorysmith.app',
    groups: ['platform-admin'],
  });
  await call('platform-token', `/access/platform/subscriptions/${subscriptionId}/approve`, {
    method: 'POST',
    body: { status: 'active' },
  });
  harness.verifier.issue(input.token, {
    sub: input.sub,
    email: input.email,
    subscription_id: subscriptionId,
    subscription_status: 'active',
  });
  const email = Email.create(input.email);
  const user = UserId.create(input.sub);
  if (email.ok && user.ok) harness.accounts.register(email.value, user.value);
  return subscriptionId;
}

/** A token of the connector proxy, bound to Claude as the proxy binds one. */
async function connectorToken(): Promise<string> {
  const issued = harness.verifier.issue('proxy-owner', {
    sub: OWNER.sub,
    email: OWNER.email,
    subscription_id: ownerSubscription,
    subscription_status: 'active',
    client_id: CONNECTOR_CLIENT_ID,
    token_use: 'access',
    jti: 'jti-proxy-owner',
    exp: EXPIRES,
  });
  const bound = await harness.app.request('/access/connector-bindings', {
    method: 'POST',
    headers: { 'content-type': 'application/json', [SIGNED_WITH_IAM]: 'true' },
    body: JSON.stringify({
      grant: 'authorization_code',
      accessToken: issued,
      connector: {
        clientId: 'https://claude.ai/oauth/mcp-oauth-client-metadata',
        clientName: 'Claude',
      },
      refreshTokenHash: null,
    }),
  });
  expect(bound.status).toBe(204);
  return issued;
}

/** Feeds the audit trail with what the writes published, as the bus would. */
async function drainAudit(): Promise<void> {
  await harness.auditConsumer.consume(
    harness.events.published.map((event) => ({
      eventId: event.eventId,
      type: event.type,
      occurredAt: event.occurredAt.toISOString(),
      subscriptionId: event.subscriptionId.value,
      subject: event.subject,
      subjectId: event.subjectId,
      authorship: event.authorship.toJSON(),
      contentRef: event.contentRef ? event.contentRef.toJSON() : null,
      payload: event.payload,
    })),
  );
  harness.events.published.length = 0;
}

async function create(name: string): Promise<string> {
  return (
    await json<{ notebookId: string }>(
      call(OWNER.token, '/knowledge/notebooks', {
        method: 'POST',
        body: { name, description: '' },
      }),
    )
  ).notebookId;
}

function timeline(token: string, query = ''): Promise<TimelinePageDto> {
  return json<TimelinePageDto>(call(token, `/audit/timeline${query}`));
}

beforeEach(async () => {
  harness = buildTestApp();
  ownerSubscription = await onboard(OWNER);
  await onboard(GRANTEE);
  AGENT = await connectorToken();
  normas = await create('Normas');
  rascunhos = await create('Rascunhos');
  await call(OWNER.token, `/knowledge/notebooks/${normas}`, {
    method: 'PATCH',
    body: { name: 'Normas internas' },
  });
  await drainAudit();
});

describe('the timeline of the Audit page (#602)', () => {
  it('lists what a person did across the notebooks, newest first, said by who', async () => {
    const page = await timeline(OWNER.token);
    expect(page.lines.map((line) => line.kind)).toEqual([
      'NotebookRenamed',
      'NotebookCreated',
      'NotebookCreated',
    ]);
    expect(page.lines[0]).toMatchObject({
      notebookId: normas,
      you: true,
      agent: null,
      detail: expect.objectContaining({ name: 'Normas internas' }),
    });
    expect(page.notebooks.map((notebook) => notebook.name)).toEqual([
      'Normas internas',
      'Rascunhos',
    ]);
    expect(page.next).toBeNull();
  });

  it("lists an agent's search and its Work session, each said by its connector (RN-AUD-017, RN-AUD-018)", async () => {
    const begun = await call(AGENT, '/knowledge/work-sessions', {
      method: 'POST',
      body: { kind: 'write-notes', description: 'Escrever a norma', notebooks: [normas] },
    });
    expect(begun.status).toBe(201);
    const { sessionId } = await json<{ sessionId: string }>(begun);
    expect(
      (
        await call(AGENT, `/discovery/notebooks/${normas}/activity`, {
          method: 'POST',
          body: { kind: 'read', tool: 'search_notes', query: 'férias', person: 'Pedro' },
        })
      ).status,
    ).toBe(204);
    // A write is the graph's alone: the trail already has it.
    await call(AGENT, `/discovery/notebooks/${normas}/activity`, {
      method: 'POST',
      body: { kind: 'write', tool: 'create_note', person: 'Pedro' },
    });

    const page = await timeline(OWNER.token);
    const search = page.lines.find((line) => line.kind === 'AgentSearch');
    expect(search).toMatchObject({
      notebookId: normas,
      agent: 'Claude',
      you: true,
      detail: { tool: 'search_notes', query: 'férias' },
    });
    expect(page.lines.filter((line) => line.kind === 'AgentRead')).toEqual([]);
    expect(page.lines.find((line) => line.kind === 'WorkSessionStarted')).toMatchObject({
      session: sessionId,
      agent: 'Claude',
    });
    expect(page.lines.find((line) => line.kind === 'WorkIntentAdded')).toMatchObject({
      session: sessionId,
      detail: { intent: 'write-notes', description: 'Escrever a norma' },
    });

    // Each filter lists exactly what answers it.
    const searches = await timeline(OWNER.token, '?kind=AgentSearch');
    expect(searches.lines.map((line) => line.kind)).toEqual(['AgentSearch']);
    const byClaude = await timeline(OWNER.token, '?who=agent:Claude');
    expect(new Set(byClaude.lines.map((line) => line.agent))).toEqual(new Set(['Claude']));
    const bySession = await timeline(OWNER.token, `?session=${sessionId.toLowerCase()}`);
    expect(bySession.lines.map((line) => line.kind).sort()).toEqual([
      'WorkIntentAdded',
      'WorkSessionStarted',
    ]);
    const byPerson = await timeline(OWNER.token, `?who=person:${OWNER.sub}&kind=NotebookRenamed`);
    expect(byPerson.lines).toHaveLength(1);
  });

  it('narrows by notebook and period, and pages with a cursor', async () => {
    const one = await timeline(OWNER.token, `?notebook=${rascunhos}`);
    expect(one.lines.map((line) => line.notebookId)).toEqual([rascunhos]);
    // A notebook out of reach narrows to nothing (INV-09).
    expect((await timeline(OWNER.token, '?notebook=01J0000000000000000000000Z')).lines).toEqual([]);
    const tomorrow = new Date(Date.now() + 86_400_000).toISOString().slice(0, 10);
    expect((await timeline(OWNER.token, `?from=${tomorrow}`)).lines).toEqual([]);

    const first = await timeline(OWNER.token, '?limit=2');
    expect(first.lines).toHaveLength(2);
    expect(first.next).not.toBeNull();
    const second = await timeline(
      OWNER.token,
      `?limit=2&before=${encodeURIComponent(first.next ?? '')}`,
    );
    expect(second.lines).toHaveLength(1);
    expect(second.next).toBeNull();
    const ids = [...first.lines, ...second.lines].map((line) => line.id);
    expect(new Set(ids).size).toBe(3);
  });

  it("keeps a deleted notebook's life for the owner (RN-AUD-011)", async () => {
    expect(
      (await call(OWNER.token, `/knowledge/notebooks/${rascunhos}`, { method: 'DELETE' })).status,
    ).toBeLessThan(300);
    await drainAudit();
    const page = await timeline(OWNER.token, `?notebook=${rascunhos}`);
    expect(page.lines.map((line) => line.kind)).toContain('NotebookDeleted');
    expect(page.notebooks.find((notebook) => notebook.notebookId === rascunhos)).toMatchObject({
      name: 'Rascunhos',
      deleted: true,
    });
  });

  it('shows a reader of a shared notebook its lines, and nothing else of the subscription (RN-AUD-019)', async () => {
    expect(
      (
        await call(OWNER.token, `/access/notebooks/${normas}/shares`, {
          method: 'POST',
          body: { email: GRANTEE.email, profile: 'reader' },
        })
      ).status,
    ).toBe(204);
    expect(
      (await call(GRANTEE.token, `/access/shared/${normas}/accept`, { method: 'POST' })).status,
    ).toBe(204);
    await drainAudit();
    const page = await timeline(GRANTEE.token);
    expect(page.notebooks).toEqual([
      { notebookId: normas, name: 'Normas internas', deleted: false, shared: true },
    ]);
    expect(page.lines.length).toBeGreaterThan(0);
    expect(new Set(page.lines.map((line) => line.notebookId))).toEqual(new Set([normas]));
    expect(page.lines.find((line) => line.kind === 'NotebookRenamed')?.you).toBe(false);
  });
});
