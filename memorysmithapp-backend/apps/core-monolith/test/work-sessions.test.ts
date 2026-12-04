/**
 * The Work sessions of the connector (#577), through the real app of the
 * core: the plan, the gate, the session a write names and records in the
 * audit trail, and the sessions a notebook lists (RN-KNW-100 to RN-KNW-104).
 */

import { beforeEach, describe, expect, it } from 'vitest';
import {
  type AgentProfileDto,
  WORK_PROFILE_HEADER,
  WORK_SESSION_HEADER,
  type WorkSessionDto,
} from '@memorysmithapp/contracts';
import { buildTestApp, CONNECTOR_CLIENT_ID, SIGNED_WITH_IAM } from './wiring.js';

type App = ReturnType<typeof buildTestApp>;
let harness: App;
let subscriptionId: string;

const OWNER = 'token-owner';
const CLAUDE = {
  clientId: 'https://claude.ai/oauth/mcp-oauth-client-metadata',
  clientName: 'Claude',
};
const EXPIRES = Math.floor(Date.now() / 1000) + 3600;
let AGENT = '';

async function call(
  path: string,
  init: {
    method?: string;
    body?: unknown;
    token?: string;
    session?: string;
    profile?: string;
  } = {},
): Promise<Response> {
  return harness.app.request(path, {
    method: init.method ?? 'GET',
    headers: {
      authorization: `Bearer ${init.token ?? AGENT}`,
      'content-type': 'application/json',
      ...(init.session ? { [WORK_SESSION_HEADER]: init.session } : {}),
      ...(init.profile ? { [WORK_PROFILE_HEADER]: init.profile } : {}),
    },
    ...(init.body === undefined ? {} : { body: JSON.stringify(init.body) }),
  });
}

/** A token of the connector proxy, bound to Claude as the proxy binds one. */
async function connectorToken(token: string, sub: string, email: string): Promise<string> {
  const issued = harness.verifier.issue(token, {
    sub,
    email,
    subscription_id: subscriptionId,
    subscription_status: 'active',
    client_id: CONNECTOR_CLIENT_ID,
    token_use: 'access',
    jti: `jti-${token}`,
    exp: EXPIRES,
  });
  const bound = await harness.app.request('/access/connector-bindings', {
    method: 'POST',
    headers: { 'content-type': 'application/json', [SIGNED_WITH_IAM]: 'true' },
    body: JSON.stringify({
      grant: 'authorization_code',
      accessToken: issued,
      connector: CLAUDE,
      refreshTokenHash: null,
    }),
  });
  expect(bound.status).toBe(204);
  return issued;
}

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

async function json<T>(response: Promise<Response>): Promise<T> {
  return (await (await response).json()) as T;
}

/** A notebook and a folder, made by the person through the interface. */
async function place(): Promise<{ notebookId: string; folderId: string }> {
  const notebook = await json<{ notebookId: string }>(
    call('/knowledge/notebooks', {
      method: 'POST',
      token: OWNER,
      body: { name: 'Achados', description: 'Achados de auditoria' },
    }),
  );
  const folder = await json<{ folderId: string }>(
    call(`/knowledge/notebooks/${notebook.notebookId}/folders`, {
      method: 'POST',
      token: OWNER,
      body: { name: '2026', description: 'Os achados deste exercicio.' },
    }),
  );
  return { notebookId: notebook.notebookId, folderId: folder.folderId };
}

function begin(kind: string, notebooks: string[], token = AGENT): Promise<Response> {
  return call('/knowledge/work-sessions', {
    method: 'POST',
    token,
    body: { kind, description: 'What the person asked', notebooks },
  });
}

function record(sessionId: string, body: Record<string, unknown>): Promise<Response> {
  return call(`/knowledge/work-sessions/${sessionId}/calls`, { method: 'POST', body });
}

beforeEach(async () => {
  harness = buildTestApp();
  harness.verifier.issue(OWNER, { sub: 'user-owner', email: 'owner@example.com' });
  const created = await call('/access/subscriptions', {
    method: 'POST',
    body: {},
    token: OWNER,
  });
  subscriptionId = ((await created.json()) as { subscriptionId: string }).subscriptionId;
  harness.verifier.issue('platform-token', {
    sub: 'platform-admin',
    email: 'admin@memorysmith.app',
    groups: ['platform-admin'],
  });
  await call(`/access/platform/subscriptions/${subscriptionId}/approve`, {
    method: 'POST',
    body: { status: 'active' },
    token: 'platform-token',
  });
  harness.verifier.issue(OWNER, {
    sub: 'user-owner',
    email: 'owner@example.com',
    subscription_id: subscriptionId,
    subscription_status: 'active',
    client_id: 'memorysmith-web',
    token_use: 'access',
    jti: 'web-jti',
    exp: EXPIRES,
  });
  AGENT = await connectorToken('proxy-owner', 'user-owner', 'owner@example.com');
});

describe('a Work session opens with a plan (RN-KNW-100)', () => {
  it('through the connector, and only there', async () => {
    const where = await place();
    const begun = await begin('write-notes', [where.notebookId]);
    expect(begun.status).toBe(201);
    const session = (await begun.json()) as WorkSessionDto;
    expect(session).toMatchObject({
      status: 'open',
      userId: 'user-owner',
      agent: CLAUDE,
      intents: [{ kind: 'write-notes', notebooks: [where.notebookId] }],
    });
    expect(session.intents[0]?.steps.map((step) => step.id)).toEqual(['read-context', 'write']);

    // The person, through the interface, opens none.
    expect((await begin('write-notes', [where.notebookId], OWNER)).status).toBe(400);
  });

  it('three open at most for one person', async () => {
    const where = await place();
    for (let index = 0; index < 3; index++) {
      expect((await begin('write-notes', [where.notebookId])).status).toBe(201);
    }
    const fourth = await begin('write-notes', [where.notebookId]);
    expect(fourth.status).toBe(413);
    expect(((await fourth.json()) as { message: string }).message).toContain('finish_work');
  });
});

describe('the gate (RN-KNW-101)', () => {
  it('refuses outside the plan, then before the reads, and lets the write through after them', async () => {
    const where = await place();
    const { sessionId } = await json<WorkSessionDto>(begin('write-notes', [where.notebookId]));

    const outside = await record(sessionId, {
      phase: 'check',
      tool: 'create_table',
      notebook: where.notebookId,
    });
    expect(outside.status).toBe(412);
    expect(await outside.json()).toMatchObject({ details: { reason: 'outside-plan' } });

    const early = await record(sessionId, {
      phase: 'check',
      tool: 'create_note',
      notebook: where.notebookId,
      folder: where.folderId,
    });
    expect(early.status).toBe(412);
    expect(await early.json()).toMatchObject({
      details: { reason: 'reads-missing', missing: [`context:${where.notebookId}`] },
    });

    expect(
      (
        await record(sessionId, {
          phase: 'read',
          tool: 'get_notebook_context',
          notebook: where.notebookId,
        })
      ).status,
    ).toBe(200);
    const through = await record(sessionId, {
      phase: 'check',
      tool: 'create_note',
      notebook: where.notebookId,
      folder: where.folderId,
    });
    expect(through.status).toBe(200);
    expect(await through.json()).toEqual({ sessionId, intent: 0, profile: null });
  });

  it('asks for the Template of the folder a note lands in, when the folder has one', async () => {
    const where = await place();
    expect(
      (
        await call(`/knowledge/notebooks/${where.notebookId}/folders/${where.folderId}/template`, {
          method: 'PUT',
          token: OWNER,
          body: { content: '---\nname: \n---\n\n## Fundamento\n' },
        })
      ).status,
    ).toBeLessThan(300);
    const { sessionId } = await json<WorkSessionDto>(begin('write-notes', [where.notebookId]));
    await record(sessionId, {
      phase: 'read',
      tool: 'get_notebook_context',
      notebook: where.notebookId,
    });
    const check = {
      phase: 'check',
      tool: 'create_note',
      notebook: where.notebookId,
      folder: where.folderId,
    };
    expect(await (await record(sessionId, check)).json()).toMatchObject({
      details: { missing: [`template:${where.notebookId}/${where.folderId}`] },
    });
    await record(sessionId, {
      phase: 'read',
      tool: 'get_template',
      notebook: where.notebookId,
      folder: where.folderId,
    });
    expect((await record(sessionId, check)).status).toBe(200);
  });

  it("answers another person's session as missing", async () => {
    const where = await place();
    const { sessionId } = await json<WorkSessionDto>(begin('write-notes', [where.notebookId]));
    const stranger = await connectorToken('proxy-other', 'user-other', 'other@example.com');
    expect((await call(`/knowledge/work-sessions/${sessionId}`, { token: stranger })).status).toBe(
      404,
    );
  });
});

describe('a write names its session, and the trail keeps it (RN-KNW-104)', () => {
  it('records the session in the authorship of the write', async () => {
    const where = await place();
    const { sessionId } = await json<WorkSessionDto>(begin('write-notes', [where.notebookId]));
    const created = await call(`/knowledge/notebooks/${where.notebookId}/notes`, {
      method: 'POST',
      session: sessionId,
      body: { folderId: where.folderId, content: '---\nname: Achado 12\n---\n\nFundamento.' },
    });
    expect(created.status).toBe(201);
    await drainAudit();
    const activity = await json<{
      entries: Array<{ type: string; authorship: { agent: unknown; workSession?: string } }>;
    }>(call(`/audit/notebooks/${where.notebookId}/activity`));
    expect(
      activity.entries.find((entry) => entry.type === 'NoteCreated')?.authorship,
    ).toMatchObject({ agent: CLAUDE, workSession: sessionId });
  });

  it('refuses a write that names a session closed, or nobody’s', async () => {
    const where = await place();
    const { sessionId } = await json<WorkSessionDto>(begin('write-notes', [where.notebookId]));
    await call(`/knowledge/work-sessions/${sessionId}/finish`, {
      method: 'POST',
      body: { summary: 'Nothing done' },
    });
    const body = { folderId: where.folderId, content: '---\nname: Achado\n---\n\nTexto.' };
    for (const session of [sessionId, '01JZZZZZZZZZZZZZZZZZZZZZZZ']) {
      const refused = await call(`/knowledge/notebooks/${where.notebookId}/notes`, {
        method: 'POST',
        session,
        body,
      });
      expect(refused.status).toBe(404);
    }
  });
});

describe('closing a Work session (RN-KNW-102)', () => {
  it('records partial with the steps still pending, and a notebook lists it (RN-KNW-103)', async () => {
    const where = await place();
    const { sessionId } = await json<WorkSessionDto>(begin('write-notes', [where.notebookId]));
    await record(sessionId, {
      phase: 'read',
      tool: 'get_notebook_context',
      notebook: where.notebookId,
    });
    const finished = await json<WorkSessionDto>(
      call(`/knowledge/work-sessions/${sessionId}/finish`, {
        method: 'POST',
        body: { result: 'done', summary: 'Read it, wrote nothing' },
      }),
    );
    expect(finished).toMatchObject({
      status: 'closed',
      result: 'partial',
      pending: [{ intent: 0, kind: 'write-notes', steps: [{ id: 'write', done: false }] }],
    });

    const listed = await json<{ sessions: WorkSessionDto[] }>(
      call(`/knowledge/notebooks/${where.notebookId}/work-sessions`, { token: OWNER }),
    );
    expect(listed.sessions.map((each) => each.sessionId)).toEqual([sessionId]);
  });
});

describe('the agent profiles of a notebook (#586)', () => {
  const SMITH = [
    '## Role',
    '',
    'A financial auditor.',
    '',
    '## Knowledge context',
    '',
    'The entries of the year.',
    '',
    '## Behavioural constraints',
    '',
    'Never changes an entry.',
    '',
    '## Limits',
    '',
    'Stops and asks before deleting.',
  ].join('\n');

  function declare(notebookId: string, name: string, token = OWNER, baseRevision = null) {
    return call(`/knowledge/notebooks/${notebookId}/agent-profiles/${name}`, {
      method: 'PUT',
      token,
      body: { description: `${name}, a role of this notebook`, content: SMITH, baseRevision },
    });
  }

  it('declares, lists, reads, rewrites and deletes a profile (RN-KNW-105)', async () => {
    const where = await place();
    const declared = await declare(where.notebookId, 'Smith');
    expect(declared.status).toBe(200);
    const { revision } = (await declared.json()) as { revision: string };

    const listed = await json<{ profiles: Array<{ name: string; description: string }> }>(
      call(`/knowledge/notebooks/${where.notebookId}/agent-profiles`, { token: OWNER }),
    );
    expect(listed.profiles).toEqual([
      expect.objectContaining({ name: 'Smith', description: 'Smith, a role of this notebook' }),
    ]);
    const read = await json<AgentProfileDto>(
      call(`/knowledge/notebooks/${where.notebookId}/agent-profiles/smith`, { token: OWNER }),
    );
    expect(read).toMatchObject({ name: 'Smith', content: SMITH, revision });

    // A write that states no revision of a profile that exists is refused.
    expect((await declare(where.notebookId, 'SMITH')).status).toBe(409);
    const rewritten = await call(`/knowledge/notebooks/${where.notebookId}/agent-profiles/smith`, {
      method: 'PUT',
      token: OWNER,
      body: { description: 'An auditor', content: `${SMITH}\n`, baseRevision: revision },
    });
    expect(rewritten.status).toBe(200);
    // The name it keeps is the one it was declared with.
    expect(await rewritten.json()).toMatchObject({ name: 'Smith', description: 'An auditor' });

    const context = await (
      await call(`/knowledge/notebooks/${where.notebookId}/context`, { token: OWNER })
    ).text();
    expect(context).toContain('## Agent profiles');
    expect(context).toContain('- **Smith**: An auditor');

    const deleted = await call(`/knowledge/notebooks/${where.notebookId}/agent-profiles/Smith`, {
      method: 'DELETE',
      token: OWNER,
    });
    expect(deleted.status).toBe(204);
    expect(
      (
        await call(`/knowledge/notebooks/${where.notebookId}/agent-profiles/smith`, {
          token: OWNER,
        })
      ).status,
    ).toBe(404);
  });

  it('refuses a name of two words', async () => {
    const where = await place();
    expect((await declare(where.notebookId, 'Agent%20Smith')).status).toBe(400);
  });

  it('takes the only profile by default, and the intent reads it before writing (RN-KNW-106)', async () => {
    const where = await place();
    await declare(where.notebookId, 'Smith');
    const session = await json<WorkSessionDto>(begin('write-notes', [where.notebookId]));
    expect(session.intents[0]?.profile).toBe('Smith');
    expect(session.intents[0]?.steps[0]).toMatchObject({ id: 'read-profile', done: false });

    await record(session.sessionId, { phase: 'read', tool: 'get_skill', skill: 'write-notes' });
    await record(session.sessionId, {
      phase: 'read',
      tool: 'get_notebook_context',
      notebook: where.notebookId,
    });
    const check = { phase: 'check', tool: 'create_note', notebook: where.notebookId };
    expect(await (await record(session.sessionId, check)).json()).toMatchObject({
      details: { missing: [`profile:${where.notebookId}/smith`] },
    });
    await record(session.sessionId, {
      phase: 'read',
      tool: 'get_agent_profile',
      notebook: where.notebookId,
      profile: 'Smith',
    });
    expect(await (await record(session.sessionId, check)).json()).toMatchObject({
      intent: 0,
      profile: 'Smith',
    });
  });

  it('requires a choice when the notebook declares several, and lists them', async () => {
    const where = await place();
    await declare(where.notebookId, 'Smith');
    await declare(where.notebookId, 'Alfred');
    const refused = await begin('write-notes', [where.notebookId]);
    expect(refused.status).toBe(400);
    expect(await refused.json()).toMatchObject({
      details: { reason: 'profile-required', profiles: ['Alfred', 'Smith'] },
    });

    const unknown = await call('/knowledge/work-sessions', {
      method: 'POST',
      body: {
        kind: 'write-notes',
        description: 'Audit',
        notebooks: [where.notebookId],
        profile: 'Blue',
      },
    });
    expect(await unknown.json()).toMatchObject({ details: { reason: 'profile-unknown' } });

    const chosen = await json<WorkSessionDto>(
      call('/knowledge/work-sessions', {
        method: 'POST',
        body: {
          kind: 'write-notes',
          description: 'Audit',
          notebooks: [where.notebookId],
          profile: 'alfred',
        },
      }),
    );
    expect(chosen.intents[0]?.profile).toBe('Alfred');
  });

  it('records the profile beside the person and the client, and never without its session', async () => {
    const where = await place();
    await declare(where.notebookId, 'Smith');
    const { sessionId } = await json<WorkSessionDto>(begin('write-notes', [where.notebookId]));
    for (const name of ['Smith', 'Blue']) {
      const created = await call(`/knowledge/notebooks/${where.notebookId}/notes`, {
        method: 'POST',
        session: sessionId,
        profile: name,
        body: { folderId: where.folderId, content: `---\nname: Achado ${name}\n---\n\nTexto.` },
      });
      expect(created.status).toBe(201);
    }
    await drainAudit();
    const activity = await json<{
      entries: Array<{ type: string; authorship: Record<string, unknown> }>;
    }>(call(`/audit/notebooks/${where.notebookId}/activity`));
    const writes = activity.entries.filter((entry) => entry.type === 'NoteCreated');
    expect(writes.map((entry) => entry.authorship['agentProfile'] ?? null).sort()).toEqual([
      'Smith',
      null,
    ]);
    for (const entry of writes) {
      expect(entry.authorship).toMatchObject({ userId: 'user-owner', agent: CLAUDE });
    }
  });

  it('is declared only by whoever administers the notebook', async () => {
    const where = await place();
    // The connector of the owner administers too, through the person.
    expect((await declare(where.notebookId, 'Smith', AGENT)).status).toBe(200);
    const stranger = await connectorToken('proxy-other', 'user-other', 'other@example.com');
    expect((await declare(where.notebookId, 'Alfred', stranger)).status).toBe(404);
  });
});
