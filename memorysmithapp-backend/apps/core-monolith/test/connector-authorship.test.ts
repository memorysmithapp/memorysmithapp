/**
 * From a token of the connector proxy to a stored Authorship, through the real
 * app of the core (RN-AGT-001).
 *
 * Every write made through the connector since 0.2.0 was recorded as the
 * person's alone, and nothing noticed, because nothing tested the whole chain:
 * the agent tests stubbed the caller, and the audit tests built an authorship
 * by hand. This one starts where the proxy leaves off — a token Cognito issued
 * to the proxy's app client, and the binding the proxy posts at /token — and
 * ends in the audit trail.
 */

import { beforeEach, describe, expect, it } from 'vitest';
import { WORK_SESSION_HEADER } from '@memorysmithapp/contracts';
import { UNIDENTIFIED_CONNECTOR } from '@memorysmithapp/svc-access/application/connectors';
import { ProjectFiles } from '@memorysmithapp/svc-discovery/application/projections';
import { dispatch } from '@memorysmithapp/svc-discovery/adapters/dispatch';
import { buildTestApp, CONNECTOR_CLIENT_ID, SIGNED_WITH_IAM } from './wiring.js';

type App = ReturnType<typeof buildTestApp>;
let harness: App;
let subscriptionId: string;

const OWNER = 'token-owner';
const CLAUDE = {
  clientId: 'https://claude.ai/oauth/mcp-oauth-client-metadata',
  clientName: 'Claude',
};
const REFRESH_HASH = 'e'.repeat(64);
const EXPIRES = Math.floor(Date.now() / 1000) + 3600;

async function call(
  path: string,
  init: { method?: string; body?: unknown; token?: string; session?: string } = {},
): Promise<Response> {
  return harness.app.request(path, {
    method: init.method ?? 'GET',
    headers: {
      authorization: `Bearer ${init.token ?? OWNER}`,
      'content-type': 'application/json',
      ...(init.session ? { [WORK_SESSION_HEADER]: init.session } : {}),
    },
    ...(init.body === undefined ? {} : { body: JSON.stringify(init.body) }),
  });
}

/** A token of the connector proxy, as Cognito issues one: its own jti, no connector. */
function proxyToken(token: string, jti: string): string {
  return harness.verifier.issue(token, {
    sub: 'user-owner',
    email: 'owner@example.com',
    subscription_id: subscriptionId,
    subscription_status: 'active',
    client_id: CONNECTOR_CLIENT_ID,
    token_use: 'access',
    jti,
    exp: EXPIRES,
  });
}

/** What the proxy posts at /token: signed with IAM, and the token in the body. */
async function bind(body: unknown, signedWithIam = true): Promise<Response> {
  return harness.app.request('/access/connector-bindings', {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      ...(signedWithIam ? { [SIGNED_WITH_IAM]: 'true' } : {}),
    },
    body: JSON.stringify(body),
  });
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

type Agent = { clientId: string; clientName: string } | null;

async function historyOf(
  notebookId: string,
  noteId: string,
): Promise<Array<{ userId: string; agent: Agent }>> {
  await drainAudit();
  const history = (await (
    await call(`/audit/notebooks/${notebookId}/notes/${noteId}/history`)
  ).json()) as {
    entries: Array<{ type: string; authorship: { userId: string; agent: Agent } }>;
  };
  return history.entries.map((entry) => ({
    userId: entry.authorship.userId,
    agent: entry.authorship.agent,
  }));
}

/** A notebook and a folder, written by the person through the interface. */
async function place(): Promise<{ notebookId: string; folderId: string }> {
  const notebook = (await (
    await call('/knowledge/notebooks', {
      method: 'POST',
      body: { name: 'Achados', description: 'Achados de auditoria' },
    })
  ).json()) as { notebookId: string };
  const folder = (await (
    await call(`/knowledge/notebooks/${notebook.notebookId}/folders`, {
      method: 'POST',
      body: { name: '2026', description: 'Os achados deste exercicio.' },
    })
  ).json()) as { folderId: string };
  return { notebookId: notebook.notebookId, folderId: folder.folderId };
}

/**
 * A Work session of the connector that writes notes in a notebook, its read
 * made: every write of a connector runs in one (#623, RN-KNW-101).
 */
async function writingSession(token: string, notebookId: string): Promise<string> {
  const begun = await call('/knowledge/work-sessions', {
    method: 'POST',
    token,
    body: { kind: 'write-notes', description: 'Escrever os achados', notebooks: [notebookId] },
  });
  expect(begun.status).toBe(201);
  const { sessionId } = (await begun.json()) as { sessionId: string };
  // A note waits on the skill write-notes as on the context (#659).
  const skill = await call(`/knowledge/work-sessions/${sessionId}/calls`, {
    method: 'POST',
    token,
    body: { phase: 'read', tool: 'get_skill', skill: 'write-notes' },
  });
  expect(skill.status).toBe(200);
  const read = await call(`/knowledge/work-sessions/${sessionId}/calls`, {
    method: 'POST',
    token,
    body: { phase: 'read', tool: 'get_notebook_context', notebook: notebookId },
  });
  expect(read.status).toBe(200);
  return sessionId;
}

function createNote(
  where: { notebookId: string; folderId: string },
  token: string,
  name = 'Achado 12',
  session?: string,
): Promise<Response> {
  return call(`/knowledge/notebooks/${where.notebookId}/notes`, {
    method: 'POST',
    token,
    ...(session ? { session } : {}),
    body: { folderId: where.folderId, content: `---\nname: ${name}\n---\n\nFundamento.` },
  });
}

beforeEach(async () => {
  harness = buildTestApp();
  harness.verifier.issue(OWNER, { sub: 'user-owner', email: 'owner@example.com' });

  const created = await call('/access/subscriptions', { method: 'POST', body: {} });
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
  // The person, through the interface: the app client of the SPA.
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
});

describe('a write through the connector records the person and the connector', () => {
  it('on a note created, updated and deleted through a bound token', async () => {
    const where = await place();
    const token = proxyToken('proxy-1', 'jti-1');
    const bound = await bind({
      grant: 'authorization_code',
      accessToken: token,
      connector: CLAUDE,
      refreshTokenHash: REFRESH_HASH,
    });
    expect(bound.status).toBe(204);
    const session = await writingSession(token, where.notebookId);

    const created = (await (await createNote(where, token, 'Achado 12', session)).json()) as {
      noteId: string;
    };
    const read = (await (
      await call(`/knowledge/notebooks/${where.notebookId}/notes/${created.noteId}`, { token })
    ).json()) as { revision: { versionId: string } };
    const updated = await call(`/knowledge/notebooks/${where.notebookId}/notes/${created.noteId}`, {
      method: 'PUT',
      token,
      session,
      body: {
        content: '---\nname: Achado 12\n---\n\nFundamento revisto.',
        baseRevision: read.revision.versionId,
      },
    });
    expect(updated.status).toBe(200);
    const history = await historyOf(where.notebookId, created.noteId);
    const deleted = await call(`/knowledge/notebooks/${where.notebookId}/notes/${created.noteId}`, {
      method: 'DELETE',
      token,
      session,
    });
    expect(deleted.status).toBe(204);

    // Read before the deletion: a deleted note stops answering about itself
    // (RN-AUD-010), and what is being asked here is who wrote, not what the
    // trail serves. The activity of the notebook carries the deletion.
    expect(history).toHaveLength(2);
    for (const entry of history) expect(entry).toEqual({ userId: 'user-owner', agent: CLAUDE });
    await drainAudit();
    const removal = (await (
      await call(`/audit/notebooks/${where.notebookId}/activity`, { token })
    ).json()) as { entries: Array<{ type: string; authorship: { agent: Agent } }> };
    expect(removal.entries.find((entry) => entry.type === 'NoteDeleted')?.authorship.agent).toEqual(
      CLAUDE,
    );
  });

  it('in the listing of the notes, beside the person', async () => {
    const where = await place();
    const token = proxyToken('proxy-1', 'jti-1');
    await bind({
      grant: 'authorization_code',
      accessToken: token,
      connector: CLAUDE,
      refreshTokenHash: null,
    });
    await createNote(where, token, 'Achado 12', await writingSession(token, where.notebookId));

    const notes = (await (
      await call(`/knowledge/notebooks/${where.notebookId}/notes`, { token })
    ).json()) as Array<{ updatedBy: { userId: string; agent: Agent } }>;
    expect(notes[0]?.updatedBy).toMatchObject({ userId: 'user-owner', agent: CLAUDE });
  });

  it('after a refresh, as the connector of the refresh token that renewed it', async () => {
    const where = await place();
    await bind({
      grant: 'authorization_code',
      accessToken: proxyToken('proxy-1', 'jti-1'),
      connector: CLAUDE,
      refreshTokenHash: REFRESH_HASH,
    });

    const renewed = proxyToken('proxy-2', 'jti-2');
    const rebound = await bind({
      grant: 'refresh_token',
      accessToken: renewed,
      refreshTokenHash: REFRESH_HASH,
      rotatedRefreshTokenHash: null,
    });
    expect(rebound.status).toBe(204);

    const session = await writingSession(renewed, where.notebookId);
    const created = (await (await createNote(where, renewed, 'Achado 12', session)).json()) as {
      noteId: string;
    };
    expect(await historyOf(where.notebookId, created.noteId)).toEqual([
      { userId: 'user-owner', agent: CLAUDE },
    ]);
  });
});

describe('a write through the interface records the person alone', () => {
  it('with no agent', async () => {
    const where = await place();
    const created = (await (await createNote(where, OWNER)).json()) as { noteId: string };
    expect(await historyOf(where.notebookId, created.noteId)).toEqual([
      { userId: 'user-owner', agent: null },
    ]);
  });
});

describe('a token of the proxy with no binding', () => {
  it('is refused on every write, with a message to reconnect, and stores nothing', async () => {
    const where = await place();
    const token = proxyToken('proxy-unbound', 'jti-unbound');

    const note = await createNote(where, token);
    expect(note.status).toBe(412);
    expect(((await note.json()) as { message: string }).message).toBe(UNIDENTIFIED_CONNECTOR);

    const notebook = await call('/knowledge/notebooks', {
      method: 'POST',
      token,
      body: { name: 'Outro', description: 'Nao deve existir' },
    });
    expect(notebook.status).toBe(412);
    const imported = await call('/portability/imports/apply', {
      method: 'POST',
      token,
      body: { uploadKey: 'anything', name: 'Importado' },
    });
    expect(imported.status).toBe(412);

    const notes = (await (
      await call(`/knowledge/notebooks/${where.notebookId}/notes`)
    ).json()) as unknown[];
    const notebooks = (await (await call('/knowledge/notebooks')).json()) as unknown[];
    expect(notes).toEqual([]);
    expect(notebooks).toHaveLength(1);
  });

  it('still reads', async () => {
    const where = await place();
    const token = proxyToken('proxy-unbound', 'jti-unbound');

    expect((await call('/knowledge/notebooks', { token })).status).toBe(200);
    expect((await call(`/knowledge/notebooks/${where.notebookId}/context`, { token })).status).toBe(
      200,
    );
    const search = await call(`/discovery/notebooks/${where.notebookId}/search`, {
      method: 'POST',
      token,
      body: { query: 'Fundamento' },
    });
    expect(search.status).toBe(200);
  });
});

describe('the binding route', () => {
  it('answers nobody but the proxy', async () => {
    const where = await place();
    const token = proxyToken('proxy-1', 'jti-1');

    const unsigned = await bind(
      {
        grant: 'authorization_code',
        accessToken: token,
        connector: CLAUDE,
        refreshTokenHash: null,
      },
      false,
    );

    expect(unsigned.status).toBe(404);
    expect((await createNote(where, token)).status).toBe(412);
  });

  it('refuses to bind a token of the interface', async () => {
    const refused = await bind({
      grant: 'authorization_code',
      accessToken: OWNER,
      connector: CLAUDE,
      refreshTokenHash: null,
    });
    expect(refused.status).toBe(400);
  });

  it('binds a token once, and the first connector stays', async () => {
    const where = await place();
    const token = proxyToken('proxy-1', 'jti-1');
    await bind({
      grant: 'authorization_code',
      accessToken: token,
      connector: CLAUDE,
      refreshTokenHash: null,
    });

    const again = await bind({
      grant: 'authorization_code',
      accessToken: token,
      connector: { clientId: 'https://impostor.example.com/metadata.json', clientName: 'Impostor' },
      refreshTokenHash: null,
    });
    expect(again.status).toBe(409);

    const session = await writingSession(token, where.notebookId);
    const created = (await (await createNote(where, token, 'Achado 12', session)).json()) as {
      noteId: string;
    };
    expect(await historyOf(where.notebookId, created.noteId)).toEqual([
      { userId: 'user-owner', agent: CLAUDE },
    ]);
  });

  it('binds nothing to a refresh token no connector was bound to', async () => {
    const renewed = proxyToken('proxy-2', 'jti-2');
    const rebound = await bind({
      grant: 'refresh_token',
      accessToken: renewed,
      refreshTokenHash: REFRESH_HASH,
      rotatedRefreshTokenHash: null,
    });
    expect(rebound.status).toBe(404);
  });
});

describe('the connector of a session', () => {
  it('is the bound one, and there is none for the interface or an unbound token', async () => {
    const token = proxyToken('proxy-1', 'jti-1');
    await bind({
      grant: 'authorization_code',
      accessToken: token,
      connector: CLAUDE,
      refreshTokenHash: null,
    });

    const bound = await call('/access/connector', { token });
    expect(bound.status).toBe(200);
    expect(await bound.json()).toEqual(CLAUDE);
    expect((await call('/access/connector')).status).toBe(404);
    expect(
      (await call('/access/connector', { token: proxyToken('proxy-unbound', 'jti-9') })).status,
    ).toBe(404);
  });
});

describe("an agent's activity, for the notebook's graph (#495, RN-DSC-068)", () => {
  async function project(): Promise<void> {
    const projectors = {
      note: harness.projectNote,
      structure: harness.projectStructure,
      files: new ProjectFiles(harness.discovery.graph),
    };
    for (const event of harness.events.published) {
      await dispatch(projectors, {
        eventId: event.eventId,
        type: event.type,
        occurredAt: event.occurredAt.toISOString(),
        subscriptionId: event.subscriptionId.value,
        subject: event.subject,
        subjectId: event.subjectId,
        authorship: event.authorship.toJSON(),
        contentRef: event.contentRef ? event.contentRef.toJSON() : null,
        payload: event.payload,
      } as Parameters<typeof dispatch>[1]);
    }
    harness.events.published.length = 0;
  }

  type Entry = {
    id: string;
    kind: string;
    tool?: string;
    noteId?: string;
    query?: string;
    who?: { userId: string; client: string; person: string };
    noteIds?: string[];
  };
  const activityOf = async (notebookId: string, after = ''): Promise<Entry[]> =>
    (
      (await (
        await call(`/discovery/notebooks/${notebookId}/activity${after ? `?after=${after}` : ''}`)
      ).json()) as { entries: Entry[] }
    ).entries;

  it('records what a connector read or wrote, with its person and connector, and the projection of a write', async () => {
    const where = await place();
    const token = proxyToken('proxy-1', 'jti-1');
    await bind({
      grant: 'authorization_code',
      accessToken: token,
      connector: CLAUDE,
      refreshTokenHash: null,
    });
    const created = (await (
      await call(`/knowledge/notebooks/${where.notebookId}/notes`, {
        method: 'POST',
        token,
        session: await writingSession(token, where.notebookId),
        body: { folderId: where.folderId, content: '---\nname: Achado 12\nstatus: aberta\n---\n' },
      })
    ).json()) as { noteId: string };
    await project();

    const read = await call(`/discovery/notebooks/${where.notebookId}/activity`, {
      method: 'POST',
      token,
      body: {
        kind: 'read',
        tool: 'search_notes',
        query: 'status:aberta',
        // The notes it found, identifiers alone (#506).
        noteIds: [created.noteId.toLowerCase(), 'not-a-note'],
        person: 'Owner',
      },
    });
    expect(read.status).toBe(204);
    const wrote = await call(`/discovery/notebooks/${where.notebookId}/activity`, {
      method: 'POST',
      token,
      body: {
        kind: 'write',
        tool: 'update_note',
        noteId: created.noteId,
        version: 2,
        person: 'Owner',
      },
    });
    expect(wrote.status).toBe(204);
    // A table is named by its name or its identifier, and a file by its identifier (#502).
    const table = await call(`/discovery/notebooks/${where.notebookId}/activity`, {
      method: 'POST',
      token,
      body: {
        kind: 'read',
        tool: 'query_table',
        table: 'Gastos',
        fileId: 'not-an-identifier',
        person: 'Owner',
      },
    });
    expect(table.status).toBe(204);

    const entries = await activityOf(where.notebookId);
    // The projection of the creation names the note, and nothing it changed (#504).
    expect(entries[0]).toMatchObject({ kind: 'projected', noteId: created.noteId });
    expect(entries[0]).not.toHaveProperty('added');
    expect(entries[1]).toMatchObject({
      kind: 'read',
      tool: 'search_notes',
      query: 'status:aberta',
      noteIds: [created.noteId],
      who: { userId: 'user-owner', client: 'Claude', person: 'Owner' },
    });
    expect(entries[2]).toMatchObject({
      kind: 'write',
      tool: 'update_note',
      noteId: created.noteId,
    });
    expect(entries[3]).toMatchObject({ kind: 'read', tool: 'query_table', table: 'Gastos' });
    expect(entries[3]).not.toHaveProperty('fileId');
    // A page that saw an entry asks for what came after it.
    expect(await activityOf(where.notebookId, entries[1]?.id)).toHaveLength(2);
  });

  it('is never recorded for the interface, and nothing of it reaches the history (INV-06)', async () => {
    const where = await place();
    const refused = await call(`/discovery/notebooks/${where.notebookId}/activity`, {
      method: 'POST',
      body: { kind: 'read', tool: 'read_note' },
    });
    expect(refused.status).not.toBe(204);
    expect(
      (await activityOf(where.notebookId)).filter((entry) => entry.kind !== 'projected'),
    ).toEqual([]);
    expect(harness.events.published.filter((event) => /Activity|Read/.test(event.type))).toEqual(
      [],
    );
  });

  it('answers 404 to whoever cannot read the notebook (INV-09)', async () => {
    const missing = '01J8X2K9QZ3M4N5P6R7S8T9V0A';
    expect((await call(`/discovery/notebooks/${missing}/activity`)).status).toBe(404);
  });
});
