/**
 * Archiving a note, end to end over HTTP (#740): a person weighs three plans,
 * keeps one and sets two aside, and no door gives an agent what is in them,
 * while the person reads, finds, edits and brings them back.
 */

import { beforeEach, describe, expect, it } from 'vitest';
import { WORK_SESSION_HEADER } from '@memorysmithapp/contracts';
import { ProjectFiles } from '@memorysmithapp/svc-discovery/application/projections';
import { dispatch } from '@memorysmithapp/svc-discovery/adapters/dispatch';
import { readZip } from '@memorysmithapp/svc-portability/adapters/zip';
import { buildTestApp, CONNECTOR_CLIENT_ID, SIGNED_WITH_IAM } from './wiring.js';

type App = ReturnType<typeof buildTestApp>;
let harness: App;
let notebookId = '';
let folderId = '';
let session = '';
/** The plans, by name, and a note that links to and embeds the second. */
const notes: Record<string, string> = {};

const OWNER = 'token-owner';
const AGENT = 'token-agent';
const EXPIRES = Math.floor(Date.now() / 1000) + 3600;
/** What only an archived plan says, which nothing may give an agent. */
const SECRET = 'xpto-hipotese-descartada';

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

const as = (token: string) => (token === AGENT ? { token, session } : { token });
const noteAt = (name: string, more = '') =>
  `/knowledge/notebooks/${notebookId}/notes/${notes[name]}${more}`;

/** What the writes published, into the trail and the projections, as the bus would. */
async function project(): Promise<void> {
  const projectors = {
    note: harness.projectNote,
    structure: harness.projectStructure,
    files: new ProjectFiles(harness.discovery.graph),
  };
  const envelopes = harness.events.published.map((event) => ({
    eventId: event.eventId,
    type: event.type,
    occurredAt: event.occurredAt.toISOString(),
    subscriptionId: event.subscriptionId.value,
    subject: event.subject,
    subjectId: event.subjectId,
    authorship: event.authorship.toJSON(),
    contentRef: event.contentRef ? event.contentRef.toJSON() : null,
    payload: event.payload,
  }));
  await harness.auditConsumer.consume(envelopes);
  for (const envelope of envelopes) {
    await dispatch(projectors, envelope as Parameters<typeof dispatch>[1]);
  }
  harness.events.published.length = 0;
}

async function write(name: string, body: string): Promise<void> {
  const created = await call(`/knowledge/notebooks/${notebookId}/notes`, {
    method: 'POST',
    body: { folderId, content: `---\nname: ${name}\nstatus: draft\n---\n\n${body}\n` },
  });
  expect(created.status).toBe(201);
  notes[name] = ((await created.json()) as { noteId: string }).noteId;
}

async function setArchived(name: string, archived: boolean, token = OWNER): Promise<Response> {
  return call(noteAt(name, archived ? '/archive' : '/unarchive'), {
    method: 'POST',
    ...as(token),
  });
}

beforeEach(async () => {
  harness = buildTestApp();
  harness.verifier.issue(OWNER, { sub: 'user-owner', email: 'owner@example.com' });
  const created = await call('/access/subscriptions', { method: 'POST', body: {} });
  const { subscriptionId } = (await created.json()) as { subscriptionId: string };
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
  const claims = {
    sub: 'user-owner',
    email: 'owner@example.com',
    subscription_id: subscriptionId,
    subscription_status: 'active',
    token_use: 'access',
    exp: EXPIRES,
  };
  harness.verifier.issue(OWNER, { ...claims, client_id: 'memorysmith-web', jti: 'web' });
  const token = harness.verifier.issue(AGENT, {
    ...claims,
    client_id: CONNECTOR_CLIENT_ID,
    jti: 'agent',
  });
  const bound = await harness.app.request('/access/connector-bindings', {
    method: 'POST',
    headers: { 'content-type': 'application/json', [SIGNED_WITH_IAM]: 'true' },
    body: JSON.stringify({
      grant: 'authorization_code',
      accessToken: token,
      refreshTokenHash: 'e'.repeat(64),
      connector: { clientId: 'https://claude.ai/mcp', clientName: 'Claude' },
    }),
  });
  expect(bound.status).toBeLessThan(300);

  const notebook = await call('/knowledge/notebooks', {
    method: 'POST',
    body: { name: 'Financeiro', description: 'O planejamento do ano' },
  });
  notebookId = ((await notebook.json()) as { notebookId: string }).notebookId;
  const folder = await call(`/knowledge/notebooks/${notebookId}/folders`, {
    method: 'POST',
    body: { name: 'Hipóteses', description: 'As hipóteses do ano.' },
  });
  folderId = ((await folder.json()) as { folderId: string }).folderId;
  await write('Plano A', 'O escolhido.');
  await write('Plano B', `Descartado: ${SECRET}. Ver [[Quem falta]].`);
  await write('Plano C', `Também: ${SECRET}.`);
  await write('Resumo', 'Ver [[Plano A]], [[Plano B]] e ![[Plano C]].');

  const begun = await call('/knowledge/work-sessions', {
    method: 'POST',
    token: AGENT,
    body: { kind: 'write-notes', description: 'Organizar', notebooks: [notebookId] },
  });
  expect(begun.status).toBe(201);
  session = ((await begun.json()) as { sessionId: string }).sessionId;
  for (const read of [
    { phase: 'read', tool: 'get_skill', skill: 'write-notes' },
    { phase: 'read', tool: 'get_notebook_context', notebook: notebookId },
  ]) {
    const recorded = await call(`/knowledge/work-sessions/${session}/calls`, {
      method: 'POST',
      token: AGENT,
      body: read,
    });
    expect(recorded.status).toBe(200);
  }
  await project();
});

describe('the two plans set aside', () => {
  const PLANS = ['Plano B', 'Plano C'];

  async function firstRevision(name: string): Promise<string> {
    const read = (await (await call(noteAt(name))).json()) as { revision: { versionId: string } };
    return read.revision.versionId;
  }

  it('are archived by an agent in its session, and brought back by it', async () => {
    for (const name of PLANS) {
      const answer = await setArchived(name, true, AGENT);
      expect(answer.status).toBe(200);
      expect(await answer.json()).toMatchObject({ archived: { by: { userId: 'user-owner' } } });
    }
    expect((await call(noteAt('Plano B'), as(AGENT))).status).not.toBe(200);
    expect((await setArchived('Plano B', false, AGENT)).status).toBe(200);
    const read = await call(noteAt('Plano B'), as(AGENT));
    expect(read.status).toBe(200);
    expect(JSON.stringify(await read.json())).toContain(SECRET);
  });

  it('are given to no agent, by any door that carries content', async () => {
    // RN-KNW-121.
    const revision = await firstRevision('Plano B');
    for (const name of PLANS) await setArchived(name, true);
    await project();

    const at = encodeURIComponent(new Date().toISOString());
    const B = notes['Plano B'];
    const doors: Array<[string, { method?: string; body?: unknown }]> = [
      [noteAt('Plano B'), {}],
      [`/audit/notebooks/${notebookId}/notes/${B}/revisions/${revision}`, {}],
      [`/audit/notebooks/${notebookId}/notes/${B}/revisions?asOf=${at}`, {}],
      [`/portability/notebooks/${notebookId}/previews`, { method: 'POST', body: { noteId: B } }],
      [`/portability/notebooks/${notebookId}/notes/${B}/pdf`, { method: 'POST', body: {} }],
    ];
    for (const [path, init] of doors) {
      const answer = await call(path, { ...init, ...as(AGENT) });
      expect(answer.ok, path).toBe(false);
      const said = await answer.text();
      expect(said, path).toContain('is archived since');
      expect(said, path).not.toContain(SECRET);
    }

    // The refusal says what it is, since when, and who brings it back.
    const refused = await call(noteAt('Plano B'), as(AGENT));
    const said = (await refused.json()) as { message?: string; error?: unknown; details?: unknown };
    expect(JSON.stringify(said)).toContain('ARCHIVED');
    expect(JSON.stringify(said)).toContain('archived');

    // Nor does it write in one, whatever revision it names.
    const update = await call(noteAt('Plano B'), {
      method: 'PUT',
      body: { content: '---\nname: Plano B\n---\n\nNovo.\n', baseRevision: revision },
      ...as(AGENT),
    });
    expect(update.ok).toBe(false);
    expect(JSON.stringify(await update.json())).toContain('ARCHIVED');
  });

  it('are named and marked where an agent lists notes and follows links', async () => {
    for (const name of PLANS) await setArchived(name, true);
    await project();

    const listed = (await (
      await call(`/knowledge/notebooks/${notebookId}/notes`, as(AGENT))
    ).json()) as Array<{ name: string; archived?: unknown }>;
    expect(listed.filter((note) => note.archived).map((note) => note.name)).toEqual(PLANS);
    expect(JSON.stringify(listed)).not.toContain(SECRET);

    const links = await call(
      `/discovery/notebooks/${notebookId}/notes/${notes['Resumo']}/links`,
      as(AGENT),
    );
    const followed = await links.text();
    expect(followed).toContain('Plano B');
    expect(followed).toContain('"archived":true');
    expect(followed).not.toContain(SECRET);

    // The context says how many there are of each folder (RN-AGT-091).
    const rows = await call(`/knowledge/notebooks/${notebookId}/tables/system-notes/query`, {
      method: 'POST',
      body: {},
      ...as(AGENT),
    });
    expect(rows.status).toBe(200);
    const table = await rows.text();
    expect(table).toContain('Plano A');
    expect(table).not.toContain('Plano B');
  });

  it('stay with the person: read, edited and still archived, with who archived in the history', async () => {
    await setArchived('Plano B', true);
    const before = await firstRevision('Plano B');
    const read = await call(noteAt('Plano B'));
    expect(read.status).toBe(200);
    expect(await read.json()).toMatchObject({ archived: { by: { userId: 'user-owner' } } });

    const saved = await call(noteAt('Plano B'), {
      method: 'PUT',
      body: { content: '---\nname: Plano B\n---\n\nOutro texto.\n', baseRevision: before },
    });
    expect(saved.status).toBe(200);
    expect(await saved.json()).toHaveProperty('archived');
    // Archiving wrote no revision: the edit above was on the one before it.
    await setArchived('Plano B', false);
    await project();
    const history = (await (
      await call(`/audit/notebooks/${notebookId}/notes/${notes['Plano B']}/history`)
    ).json()) as { entries: Array<{ type: string }> };
    expect(history.entries.map((entry) => entry.type).sort()).toEqual([
      'NoteArchived',
      'NoteCreated',
      'NoteUnarchived',
      'NoteUpdated',
    ]);
  });

  it('are left out of the model the notebook is, and of a notebook made from it', async () => {
    // RN-PRT-102.
    for (const name of PLANS) await setArchived(name, true);
    const declared = await call(`/portability/models/${notebookId}`, {
      method: 'PUT',
      body: { objective: 'Planejar o ano', parameters: [] },
    });
    expect(declared.status).toBe(200);
    const contents = await (await call(`/portability/models/${notebookId}/contents`)).text();
    expect(contents).toContain('O escolhido.');
    expect(contents).not.toContain(SECRET);

    const made = await call(`/portability/models/${notebookId}/notebooks`, {
      method: 'POST',
      body: { name: 'Financeiro 2028', description: 'O ano seguinte', parameters: {} },
    });
    expect(made.ok).toBe(true);
    const { transferId } = (await made.json()) as { transferId: string };
    const done = (await (await call(`/portability/transfers/${transferId}`)).json()) as {
      notebookId: string;
      status: string;
    };
    expect(done.status).toBe('ready');
    const written = (await (
      await call(`/knowledge/notebooks/${done.notebookId}/notes`)
    ).json()) as Array<{ name: string }>;
    expect(written.map((note) => note.name).sort()).toEqual(['Plano A', 'Resumo']);
  });

  it('come back archived from an export', async () => {
    // RN-PRT-101.
    for (const name of PLANS) await setArchived(name, true);
    await call(`/portability/notebooks/${notebookId}/export`, { method: 'POST' });
    const [key] = [...harness.archives.keys()];
    const archive = harness.archives.get(key ?? '') as Buffer;
    const document = JSON.parse(readZip(archive)['notebook.json'] ?? '{}') as {
      notes: Array<{ noteId: string; archived?: boolean }>;
    };
    expect(
      document.notes
        .filter((note) => note.archived)
        .map((note) => note.noteId)
        .sort(),
    ).toEqual(PLANS.map((name) => notes[name]).sort());

    const upload = (await (
      await call('/portability/imports', { method: 'POST', body: {} })
    ).json()) as { uploadKey: string };
    harness.uploads.set(upload.uploadKey, archive);
    const started = await call('/portability/imports/apply', {
      method: 'POST',
      body: { uploadKey: upload.uploadKey, name: 'Financeiro, de volta' },
    });
    const { transferId } = (await started.json()) as { transferId: string };
    const done = (await (await call(`/portability/transfers/${transferId}`)).json()) as {
      notebookId: string;
      status: string;
    };
    expect(done.status).toBe('ready');
    const back = (await (
      await call(`/knowledge/notebooks/${done.notebookId}/notes`)
    ).json()) as Array<{ name: string; archived?: unknown }>;
    expect(back.filter((note) => note.archived).map((note) => note.name)).toEqual(PLANS);
    expect(back).toHaveLength(4);
  });
});
