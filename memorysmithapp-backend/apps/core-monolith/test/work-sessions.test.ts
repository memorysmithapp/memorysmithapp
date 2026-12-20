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
async function place(name = 'Achados'): Promise<{ notebookId: string; folderId: string }> {
  const notebook = await json<{ notebookId: string }>(
    call('/knowledge/notebooks', {
      method: 'POST',
      token: OWNER,
      body: { name, description: 'Achados de auditoria' },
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

function record(
  sessionId: string,
  body: Record<string, unknown>,
  token = AGENT,
): Promise<Response> {
  return call(`/knowledge/work-sessions/${sessionId}/calls`, { method: 'POST', body, token });
}

/** A session that designs a notebook, its skill and the notebook's context read. */
async function designing(notebookId: string, token = AGENT): Promise<string> {
  const { sessionId } = await json<WorkSessionDto>(begin('design-notebook', [notebookId], token));
  await record(sessionId, { phase: 'read', tool: 'get_skill', skill: 'design-notebook' }, token);
  await record(
    sessionId,
    { phase: 'read', tool: 'get_notebook_context', notebook: notebookId },
    token,
  );
  return sessionId;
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
    expect(session.intents[0]?.steps.map((step) => step.id)).toEqual([
      'read-skill',
      'read-context',
      'write',
    ]);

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
      details: {
        reason: 'reads-missing',
        missing: ['skill:write-notes', `context:${where.notebookId}`],
      },
    });

    // The notation a note is written in waits to be read, as the context does (#659).
    expect(
      (await record(sessionId, { phase: 'read', tool: 'get_skill', skill: 'write-notes' })).status,
    ).toBe(200);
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
    await record(sessionId, { phase: 'read', tool: 'get_skill', skill: 'write-notes' });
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

  it('refuses a folder sent as anything but a string, which the gate would not read (#696)', async () => {
    const where = await place('Pastas em lista');
    const created = await call(`/knowledge/notebooks/${where.notebookId}/notes`, {
      method: 'POST',
      token: OWNER,
      body: { folderId: [where.folderId], content: '---\nname: Lista\n---\n\nCorpo.\n' },
    });
    expect(created.status).toBe(400);
    const note = await json<{ noteId: string }>(
      call(`/knowledge/notebooks/${where.notebookId}/notes`, {
        method: 'POST',
        token: OWNER,
        body: { folderId: where.folderId, content: '---\nname: Texto\n---\n\nCorpo.\n' },
      }),
    );
    const moved = await call(`/knowledge/notebooks/${where.notebookId}/notes/${note.noteId}/move`, {
      method: 'POST',
      token: OWNER,
      body: { toFolderId: [where.folderId] },
    });
    expect(moved.status).toBe(400);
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
    await record(sessionId, { phase: 'read', tool: 'get_skill', skill: 'write-notes' });
    await record(sessionId, {
      phase: 'read',
      tool: 'get_notebook_context',
      notebook: where.notebookId,
    });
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
    await record(sessionId, { phase: 'read', tool: 'get_skill', skill: 'write-notes' });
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

describe('the sessions a notebook lists show only that notebook (RN-KNW-103)', () => {
  it('leaves out the intents, the reads and the summary of the other notebooks', async () => {
    const mine = await place('Achados');
    const other = await place('Outro');
    const { sessionId } = await json<WorkSessionDto>(begin('write-notes', [mine.notebookId]));
    for (const [description, notebooks] of [
      ['Across both', [mine.notebookId, other.notebookId]],
      ['Only the other one', [other.notebookId]],
    ] as const) {
      const added = await call(`/knowledge/work-sessions/${sessionId}/intents`, {
        method: 'POST',
        body: { kind: 'write-notes', description, notebooks },
      });
      expect(added.status).toBe(200);
    }
    await record(sessionId, { phase: 'read', tool: 'get_skill', skill: 'write-notes' });
    for (const notebook of [mine.notebookId, other.notebookId]) {
      await record(sessionId, { phase: 'read', tool: 'get_notebook_context', notebook });
    }
    await call(`/knowledge/work-sessions/${sessionId}/finish`, {
      method: 'POST',
      body: { result: 'done', summary: 'Wrote in the other one too' },
    });

    const listed = await json<{ sessions: WorkSessionDto[] }>(
      call(`/knowledge/notebooks/${mine.notebookId}/work-sessions`, { token: OWNER }),
    );
    const [session] = listed.sessions;
    expect(session?.intents.map((intent) => [intent.description, intent.notebooks])).toEqual([
      ['What the person asked', [mine.notebookId]],
      ['Across both', [mine.notebookId]],
    ]);
    expect(session?.reads).toEqual(['skill:write-notes', `context:${mine.notebookId}`]);
    expect(session?.summary).toBeNull();
    expect(JSON.stringify(session)).not.toContain(other.notebookId);

    // A session that worked in this notebook alone keeps its summary.
    const alone = await designing(mine.notebookId);
    await call(`/knowledge/work-sessions/${alone}/finish`, {
      method: 'POST',
      body: { result: 'done', summary: 'Designed it' },
    });
    const again = await json<{ sessions: WorkSessionDto[] }>(
      call(`/knowledge/notebooks/${mine.notebookId}/work-sessions`, { token: OWNER }),
    );
    expect(again.sessions.find((each) => each.sessionId === alone)?.summary).toBe('Designed it');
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
    '## Behavioral constraints',
    '',
    'Never changes an entry.',
    '',
    '## Limits',
    '',
    'Stops and asks before deleting.',
  ].join('\n');

  function declare(
    notebookId: string,
    name: string,
    token = OWNER,
    baseRevision = null,
    session?: string,
  ) {
    return call(`/knowledge/notebooks/${notebookId}/agent-profiles/${name}`, {
      method: 'PUT',
      token,
      ...(session ? { session } : {}),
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
    await record(sessionId, { phase: 'read', tool: 'get_skill', skill: 'write-notes' });
    await record(sessionId, {
      phase: 'read',
      tool: 'get_notebook_context',
      notebook: where.notebookId,
    });
    await record(sessionId, {
      phase: 'read',
      tool: 'get_agent_profile',
      notebook: where.notebookId,
      profile: 'Smith',
    });
    const created = await call(`/knowledge/notebooks/${where.notebookId}/notes`, {
      method: 'POST',
      session: sessionId,
      profile: 'Smith',
      body: { folderId: where.folderId, content: '---\nname: Achado Smith\n---\n\nTexto.' },
    });
    expect(created.status).toBe(201);
    // A write made as a profile no intent works as is refused, never recorded as another (#710).
    const stranger = await call(`/knowledge/notebooks/${where.notebookId}/notes`, {
      method: 'POST',
      session: sessionId,
      profile: 'Blue',
      body: { folderId: where.folderId, content: '---\nname: Achado Blue\n---\n\nTexto.' },
    });
    expect(stranger.status).toBe(412);
    expect(await stranger.json()).toMatchObject({
      details: { reason: 'outside-plan', profile: 'Blue' },
    });
    // With none named, it is made as the profile of the only intent that releases it.
    const unnamed = await call(`/knowledge/notebooks/${where.notebookId}/notes`, {
      method: 'POST',
      session: sessionId,
      body: { folderId: where.folderId, content: '---\nname: Achado sem perfil\n---\n\nTexto.' },
    });
    expect(unnamed.status).toBe(201);
    await drainAudit();
    const activity = await json<{
      entries: Array<{ type: string; authorship: Record<string, unknown> }>;
    }>(call(`/audit/notebooks/${where.notebookId}/activity`));
    const writes = activity.entries.filter((entry) => entry.type === 'NoteCreated');
    // The header names the profile; a client that sends none records none (RN-KNW-107).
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
    // The connector of the owner administers too, through the person, in a
    // session that designs the notebook.
    const owners = await designing(where.notebookId, AGENT);
    expect((await declare(where.notebookId, 'Smith', AGENT, null, owners)).status).toBe(200);
    // A stranger whose own session lets the write through still finds no notebook.
    const stranger = await connectorToken('proxy-other', 'user-other', 'other@example.com');
    const theirs = await designing(where.notebookId, stranger);
    expect((await declare(where.notebookId, 'Alfred', stranger, null, theirs)).status).toBe(404);
  });
});

/** A table the gate is asked about, written or not. */
const TABLE = {
  name: 'Gastos',
  schema: { type: 'object', properties: { valor: { type: 'number' } } },
};

describe('the core gates every write of a connector, whatever client sent it (#623, RN-KNW-101)', () => {
  const note = (folderId: string, name = 'Achado') => ({
    folderId,
    content: `---\nname: ${name}\n---\n\nFundamento.`,
  });

  async function notesOf(notebookId: string): Promise<unknown[]> {
    return json<unknown[]>(call(`/knowledge/notebooks/${notebookId}/notes`, { token: OWNER }));
  }

  it('refuses a write that names no session, and writes nothing', async () => {
    const where = await place();
    const refused = await call(`/knowledge/notebooks/${where.notebookId}/notes`, {
      method: 'POST',
      body: note(where.folderId),
    });
    expect(refused.status).toBe(412);
    const body = (await refused.json()) as { message: string; details: unknown };
    expect(body.details).toEqual({
      reason: 'session-required',
      tools: ['create_note'],
      kinds: ['write-notes', 'keep-files'],
    });
    expect(body.message).toContain('begin_work');
    expect(await notesOf(where.notebookId)).toEqual([]);
  });

  it('refuses a write its plan does not release, as the check of the connector does', async () => {
    const where = await place();
    const { sessionId } = await json<WorkSessionDto>(begin('write-notes', [where.notebookId]));
    await record(sessionId, { phase: 'read', tool: 'get_skill', skill: 'write-notes' });
    await record(sessionId, {
      phase: 'read',
      tool: 'get_notebook_context',
      notebook: where.notebookId,
    });

    const table = await call(`/knowledge/notebooks/${where.notebookId}/tables`, {
      method: 'POST',
      session: sessionId,
      body: TABLE,
    });
    expect(table.status).toBe(412);
    const checked = await record(sessionId, {
      phase: 'check',
      tool: 'create_table',
      notebook: where.notebookId,
    });
    // The same refusal, word for word, as the connector is answered.
    expect(await table.json()).toEqual(await checked.json());

    const deleted = await call(`/knowledge/notebooks/${where.notebookId}`, {
      method: 'DELETE',
      session: sessionId,
    });
    expect(deleted.status).toBe(412);
    expect(await deleted.json()).toMatchObject({
      details: { reason: 'outside-plan', tool: 'delete_notebook', notebook: where.notebookId },
    });
    expect((await call(`/knowledge/notebooks/${where.notebookId}`, { token: OWNER })).status).toBe(
      200,
    );

    // A note moved to a notebook the plan does not name lands outside it.
    const other = await place('Outros achados');
    const created = await json<{ noteId: string }>(
      call(`/knowledge/notebooks/${where.notebookId}/notes`, {
        method: 'POST',
        session: sessionId,
        body: note(where.folderId),
      }),
    );
    const moved = await call(
      `/knowledge/notebooks/${where.notebookId}/notes/${created.noteId}/move`,
      {
        method: 'POST',
        session: sessionId,
        body: { toNotebookId: other.notebookId, toFolderId: other.folderId },
      },
    );
    expect(moved.status).toBe(412);
    expect(await moved.json()).toMatchObject({
      details: { reason: 'outside-plan', tool: 'move_note', notebook: other.notebookId },
    });
  });

  it('refuses a write its plan releases before the reads it waits on, the Template included', async () => {
    const where = await place();
    await call(`/knowledge/notebooks/${where.notebookId}/folders/${where.folderId}/template`, {
      method: 'PUT',
      token: OWNER,
      body: { content: '---\nname: \n---\n\n## Fundamento\n' },
    });
    const { sessionId } = await json<WorkSessionDto>(begin('write-notes', [where.notebookId]));

    const early = await call(`/knowledge/notebooks/${where.notebookId}/notes`, {
      method: 'POST',
      session: sessionId,
      body: note(where.folderId),
    });
    expect(early.status).toBe(412);
    expect(await early.json()).toMatchObject({
      details: {
        reason: 'reads-missing',
        tool: 'create_note',
        missing: [
          'skill:write-notes',
          `context:${where.notebookId}`,
          `template:${where.notebookId}/${where.folderId}`,
        ],
      },
    });

    await record(sessionId, { phase: 'read', tool: 'get_skill', skill: 'write-notes' });
    await record(sessionId, {
      phase: 'read',
      tool: 'get_notebook_context',
      notebook: where.notebookId,
    });
    const withoutTemplate = await call(`/knowledge/notebooks/${where.notebookId}/notes`, {
      method: 'POST',
      session: sessionId,
      body: note(where.folderId),
    });
    const checked = await record(sessionId, {
      phase: 'check',
      tool: 'create_note',
      notebook: where.notebookId,
      folder: where.folderId,
    });
    expect(withoutTemplate.status).toBe(412);
    expect(await withoutTemplate.json()).toEqual(await checked.json());
    expect(await notesOf(where.notebookId)).toEqual([]);
  });

  it('lets through the write its plan releases once the reads are made, and records no step of it', async () => {
    const where = await place();
    const { sessionId } = await json<WorkSessionDto>(begin('write-notes', [where.notebookId]));
    await record(sessionId, { phase: 'read', tool: 'get_skill', skill: 'write-notes' });
    await record(sessionId, {
      phase: 'read',
      tool: 'get_notebook_context',
      notebook: where.notebookId,
    });
    const created = await call(`/knowledge/notebooks/${where.notebookId}/notes`, {
      method: 'POST',
      session: sessionId,
      body: note(where.folderId),
    });
    expect(created.status).toBe(201);
    const { noteId } = (await created.json()) as { noteId: string };
    const reordered = await call(
      `/knowledge/notebooks/${where.notebookId}/notes/${noteId}/reorder`,
      { method: 'POST', session: sessionId, body: { afterNoteId: null } },
    );
    expect(reordered.status).toBe(200);

    // The step is the connector's to record, once the write succeeded: the
    // gate of the core checked, and wrote nothing in the session.
    const session = await json<WorkSessionDto>(call(`/knowledge/work-sessions/${sessionId}`));
    expect(session.intents[0]?.ran).toEqual([]);
    expect(session.intents[0]?.steps.find((step) => step.id === 'write')?.done).toBe(false);
  });

  it('refuses a connector a write no kind of work releases, which the person makes', async () => {
    const where = await place();
    const sessionId = await designing(where.notebookId);
    const refused = await call(`/knowledge/personal-tags/${where.notebookId}`, {
      method: 'PUT',
      session: sessionId,
      body: { tags: ['auditoria'] },
    });
    expect(refused.status).toBe(412);
    expect(await refused.json()).toMatchObject({ details: { reason: 'outside-plan', tool: null } });
    const byPerson = await call(`/knowledge/personal-tags/${where.notebookId}`, {
      method: 'PUT',
      token: OWNER,
      body: { tags: ['auditoria'] },
    });
    expect(byPerson.status).toBeLessThan(300);
  });

  it('never gates a write of the interface, nor a read a connector posts', async () => {
    const where = await place();
    const table = await call(`/knowledge/notebooks/${where.notebookId}/tables`, {
      method: 'POST',
      token: OWNER,
      body: TABLE,
    });
    expect(table.status).toBe(201);
    const created = await call(`/knowledge/notebooks/${where.notebookId}/notes`, {
      method: 'POST',
      token: OWNER,
      body: note(where.folderId),
    });
    expect(created.status).toBe(201);
    const search = await call(`/discovery/notebooks/${where.notebookId}/search`, {
      method: 'POST',
      body: { query: 'Fundamento' },
    });
    expect(search.status).toBe(200);
  });
});

describe('reads made at once in one session (#712, RN-AGT-075)', () => {
  it('records every read of get_template made in parallel, so none of the writes waits again', async () => {
    const where = await place();
    const { sessionId } = await json<WorkSessionDto>(begin('write-notes', [where.notebookId]));
    const folders = Array.from(
      { length: 8 },
      (_, at) => `01JFOLDER${String(at).padStart(17, '0')}`,
    );
    const answers = await Promise.all(
      folders.map((folder) =>
        record(sessionId, {
          phase: 'read',
          tool: 'get_template',
          notebook: where.notebookId,
          folder,
        }),
      ),
    );
    expect(answers.map((answer) => answer.status)).toEqual(folders.map(() => 200));
    const session = await json<WorkSessionDto>(call(`/knowledge/work-sessions/${sessionId}`));
    expect([...session.reads].sort()).toEqual(
      folders.map((folder) => `template:${where.notebookId}/${folder}`).sort(),
    );
  });

  it('records the steps of writes made in parallel, and lets every one of them through', async () => {
    const where = await place();
    const { sessionId } = await json<WorkSessionDto>(begin('write-notes', [where.notebookId]));
    await record(sessionId, { phase: 'read', tool: 'get_skill', skill: 'write-notes' });
    await record(sessionId, {
      phase: 'read',
      tool: 'get_notebook_context',
      notebook: where.notebookId,
    });
    const write = { tool: 'create_note', notebook: where.notebookId, folder: where.folderId };
    const checks = await Promise.all(
      Array.from({ length: 8 }, () => record(sessionId, { phase: 'check', ...write })),
    );
    expect(checks.map((answer) => answer.status)).toEqual(checks.map(() => 200));
    const steps = await Promise.all(
      ['create_note', 'update_note', 'create_note', 'move_note', 'reorder_note', 'delete_note'].map(
        (tool) => record(sessionId, { phase: 'done', tool, notebook: where.notebookId, intent: 0 }),
      ),
    );
    expect(steps.map((answer) => answer.status)).toEqual(steps.map(() => 200));
    const session = await json<WorkSessionDto>(call(`/knowledge/work-sessions/${sessionId}`));
    expect([...(session.intents[0]?.ran ?? [])].sort()).toEqual(
      ['create_note', 'delete_note', 'move_note', 'reorder_note', 'update_note'].sort(),
    );
  });
});

describe('two intents that work as different agent profiles in one session (#710, RN-KNW-107)', () => {
  const BODY =
    '## Role\n\nA role.\n\n## Knowledge context\n\nThe cellar.\n\n## Behavioral constraints\n\nNone.\n\n## Limits\n\nNone.';

  async function twoProfiles(): Promise<{
    where: { notebookId: string; folderId: string };
    sessionId: string;
  }> {
    const where = await place('Adega');
    for (const name of ['Enologo', 'Sommelier']) {
      await call(`/knowledge/notebooks/${where.notebookId}/agent-profiles/${name}`, {
        method: 'PUT',
        token: OWNER,
        body: { description: `${name}, a role`, content: BODY, baseRevision: null },
      });
    }
    const intent = (profile: string) => ({
      kind: 'write-notes',
      description: `Write as ${profile}`,
      notebooks: [where.notebookId],
      profile,
    });
    const { sessionId } = await json<WorkSessionDto>(
      call('/knowledge/work-sessions', { method: 'POST', body: intent('Enologo') }),
    );
    await call(`/knowledge/work-sessions/${sessionId}/intents`, {
      method: 'POST',
      body: intent('Sommelier'),
    });
    await record(sessionId, { phase: 'read', tool: 'get_skill', skill: 'write-notes' });
    await record(sessionId, {
      phase: 'read',
      tool: 'get_notebook_context',
      notebook: where.notebookId,
    });
    for (const profile of ['Enologo', 'Sommelier']) {
      await record(sessionId, {
        phase: 'read',
        tool: 'get_agent_profile',
        notebook: where.notebookId,
        profile,
      });
    }
    return { where, sessionId };
  }

  it('lets a write through by the intent of the profile it names, and refuses one that names none', async () => {
    const { where, sessionId } = await twoProfiles();
    const write = { phase: 'check', tool: 'create_note', notebook: where.notebookId };

    const unnamed = await record(sessionId, write);
    expect(unnamed.status).toBe(412);
    const refused = (await unnamed.json()) as { message: string; details: unknown };
    expect(refused.details).toMatchObject({
      reason: 'profile-required',
      tool: 'create_note',
      profiles: ['Enologo', 'Sommelier'],
    });
    expect(refused.message).toContain('profile');

    expect(await json(record(sessionId, { ...write, profile: 'sommelier' }))).toEqual({
      sessionId,
      intent: 1,
      profile: 'Sommelier',
    });
    expect(await json(record(sessionId, { ...write, profile: 'Enologo' }))).toEqual({
      sessionId,
      intent: 0,
      profile: 'Enologo',
    });

    const stranger = await record(sessionId, { ...write, profile: 'Blue' });
    expect(stranger.status).toBe(412);
    expect(await stranger.json()).toMatchObject({
      details: { reason: 'outside-plan', tool: 'create_note', profile: 'Blue' },
    });
  });

  it('credits the step to the intent that ran it, and closes done once each ran its work', async () => {
    const { where, sessionId } = await twoProfiles();
    const done = (intent: number) =>
      record(sessionId, { phase: 'done', tool: 'create_note', notebook: where.notebookId, intent });

    await done(1);
    let session = await json<WorkSessionDto>(call(`/knowledge/work-sessions/${sessionId}`));
    expect(session.intents.map((intent) => intent.ran)).toEqual([[], ['create_note']]);

    await done(0);
    const finished = await json<WorkSessionDto>(
      call(`/knowledge/work-sessions/${sessionId}/finish`, {
        method: 'POST',
        body: { result: 'done', summary: 'Both wrote their notes' },
      }),
    );
    expect(finished.result).toBe('done');
    session = finished;
    expect(session.intents.map((intent) => intent.ran)).toEqual([['create_note'], ['create_note']]);
  });

  it('records a write in the core as the profile it names, and refuses one that names none', async () => {
    const { where, sessionId } = await twoProfiles();
    const body = {
      folderId: where.folderId,
      content: '---\nname: Analise sensorial\n---\n\nTexto.',
    };
    const unnamed = await call(`/knowledge/notebooks/${where.notebookId}/notes`, {
      method: 'POST',
      session: sessionId,
      body,
    });
    expect(unnamed.status).toBe(412);
    expect(await unnamed.json()).toMatchObject({ details: { reason: 'profile-required' } });

    const created = await call(`/knowledge/notebooks/${where.notebookId}/notes`, {
      method: 'POST',
      session: sessionId,
      profile: 'Sommelier',
      body,
    });
    expect(created.status).toBe(201);
    await drainAudit();
    const activity = await json<{
      entries: Array<{ type: string; authorship: Record<string, unknown> }>;
    }>(call(`/audit/notebooks/${where.notebookId}/activity`));
    const writes = activity.entries.filter((entry) => entry.type === 'NoteCreated');
    expect(writes.map((entry) => entry.authorship['agentProfile'])).toEqual(['Sommelier']);
  });

  it('credits a note to keeping a file and to writing notes alike, when neither works as a profile', async () => {
    const where = await place();
    const { sessionId } = await json<WorkSessionDto>(begin('keep-files', [where.notebookId]));
    await call(`/knowledge/work-sessions/${sessionId}/intents`, {
      method: 'POST',
      body: { kind: 'write-notes', description: 'The notes', notebooks: [where.notebookId] },
    });
    for (const skill of ['keep-files', 'write-notes']) {
      await record(sessionId, { phase: 'read', tool: 'get_skill', skill });
    }
    await record(sessionId, {
      phase: 'read',
      tool: 'get_notebook_context',
      notebook: where.notebookId,
    });
    const checked = await json<{ intent: number }>(
      record(sessionId, { phase: 'check', tool: 'create_note', notebook: where.notebookId }),
    );
    await record(sessionId, {
      phase: 'done',
      tool: 'create_note',
      notebook: where.notebookId,
      intent: checked.intent,
    });
    const session = await json<WorkSessionDto>(call(`/knowledge/work-sessions/${sessionId}`));
    expect(session.intents.map((intent) => intent.ran)).toEqual([['create_note'], ['create_note']]);
  });
});

describe('a Work session is one assistant’s work (#711)', () => {
  it('names the open sessions when the limit refuses another, and how to close one', async () => {
    const where = await place();
    const open: string[] = [];
    for (let index = 0; index < 3; index++) {
      open.push((await json<WorkSessionDto>(begin('write-notes', [where.notebookId]))).sessionId);
    }
    const fourth = await begin('write-notes', [where.notebookId]);
    expect(fourth.status).toBe(413);
    const refused = (await fourth.json()) as {
      message: string;
      details: { open: Array<{ sessionId: string; agent: string; intents: string[] }> };
    };
    for (const sessionId of open) expect(refused.message).toContain(sessionId);
    expect(refused.message).toContain('finish_work');
    expect(refused.message).not.toContain('add_intent(');
    expect(refused.message).toContain('never add an intent to a session you did not open');
    expect(refused.details.open.map((each) => each.sessionId)).toEqual(open);
    expect(refused.details.open[0]).toMatchObject({
      agent: 'Claude',
      intents: ['write-notes: What the person asked'],
    });
  });
});
