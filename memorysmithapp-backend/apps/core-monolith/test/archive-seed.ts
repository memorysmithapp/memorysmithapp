/**
 * A notebook that holds one of every part an archive carries (#728): its
 * Guidance and tags, folders nested and ordered, a Template, notes whose order
 * is not the order they were written in, an edit the history carries, a file,
 * a table with its rows and a dashboard drawn from it.
 *
 * It is what `fixtures/notebook-v0.30.notebook` was exported from, by the
 * export of v0.30.0, before the document was written as a stream: importing
 * that file is what says an archive written before reads after.
 */

import { buildTestApp } from './wiring.js';

export type Harness = ReturnType<typeof buildTestApp>;

export interface Session {
  readonly harness: Harness;
  call(path: string, init?: { method?: string; body?: unknown; token?: string }): Promise<Response>;
  drainEvents(): Promise<void>;
}

const TOKEN = 'token-owner';

/** A harness with an active subscription of one owner, as the integration cases open one. */
export async function openSession(): Promise<Session> {
  const harness = buildTestApp();
  const call: Session['call'] = async (path, init = {}) =>
    harness.app.request(path, {
      method: init.method ?? 'GET',
      headers: {
        authorization: `Bearer ${init.token ?? TOKEN}`,
        'content-type': 'application/json',
      },
      ...(init.body === undefined ? {} : { body: JSON.stringify(init.body) }),
    });

  const drainEvents = async (): Promise<void> => {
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
    harness.events.published.length = 0;
  };

  harness.verifier.issue(TOKEN, { sub: 'user-owner', email: 'owner@example.com' });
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
  harness.verifier.issue(TOKEN, {
    sub: 'user-owner',
    email: 'owner@example.com',
    subscription_id: subscriptionId,
    subscription_status: 'active',
  });
  return { harness, call, drainEvents };
}

async function json<T>(response: Promise<Response>): Promise<T> {
  const answered = await response;
  if (answered.status >= 300) {
    throw new Error(`${answered.status}: ${await answered.text()}`);
  }
  return (await answered.json()) as T;
}

/** What the rich notebook holds, as a case compares a notebook against it. */
export const RICH = {
  name: 'Arquivo de referencia',
  description: 'Um caderno com uma parte de cada coisa que um arquivo leva.',
  guidance: '# Como escrever aqui\n\nUma norma por nota, e um achado por nota.',
  tags: ['referencia', 'arquivo'],
  template: '---\nname: \n---\n\n# \n\nArt. ',
  folders: ['Normas', 'Achados', '2026'],
  /** The bodies, in the order a person reads them in each folder. */
  normas: [
    '---\nname: Lei 8.666\n---\n\n# Lei 8.666\n\nRevogada.',
    '---\nname: Lei 14.133\n---\n\n# Lei 14.133\n\nArt. 75, com a redacao nova.',
  ],
  achados: [
    '---\nname: Achado 12\n---\n\n# Achado 12\n\nFundamento: [[Lei 14.133]] e ![[capa.png]].',
  ],
  /** The body of Lei 14.133 before its edit, which the history carries. */
  before: '---\nname: Lei 14.133\n---\n\n# Lei 14.133\n\nArt. 75.',
  file: {
    name: 'capa.png',
    bytes: Buffer.from([
      0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d, 0x49, 0x48, 0x44,
      0x52,
    ]),
  },
  rows: [
    { data: '2026-09-30', categoria: 'casa', valor: 2000 },
    { data: '2026-10-01', categoria: 'mercado', valor: 120.5 },
    { data: '2026-10-15', categoria: 'saude', valor: 30 },
  ],
} as const;

/** Writes the rich notebook through the API, and answers its identifier. */
export async function seedRich(session: Session): Promise<string> {
  const { call, drainEvents } = session;
  const { notebookId } = await json<{ notebookId: string }>(
    call('/knowledge/notebooks', {
      method: 'POST',
      body: { name: RICH.name, description: RICH.description },
    }),
  );
  const at = `/knowledge/notebooks/${notebookId}`;
  await json(
    call(`${at}/guidance`, { method: 'PUT', body: { content: RICH.guidance, baseRevision: null } }),
  );
  await json(call(`${at}/tags`, { method: 'PUT', body: { tags: RICH.tags } }));

  const normas = await json<{ folderId: string }>(
    call(`${at}/folders`, {
      method: 'POST',
      body: { name: 'Normas', description: 'Texto normativo. Uma norma por nota.' },
    }),
  );
  const achados = await json<{ folderId: string }>(
    call(`${at}/folders`, {
      method: 'POST',
      body: { name: 'Achados', description: 'Achados de auditoria.' },
    }),
  );
  await json(
    call(`${at}/folders`, {
      method: 'POST',
      body: {
        name: '2026',
        description: 'Emitidos neste exercicio.',
        parentFolderId: achados.folderId,
      },
    }),
  );
  await json(
    call(`${at}/folders/${normas.folderId}/template`, {
      method: 'PUT',
      body: { content: RICH.template, baseRevision: null },
    }),
  );

  // Lei 14.133 is written first and read second: the order of the folder is
  // not the order the notes were written in.
  const lei = await json<{ noteId: string; revision: { versionId: string } }>(
    call(`${at}/notes`, {
      method: 'POST',
      body: { folderId: normas.folderId, content: RICH.before },
    }),
  );
  const revogada = await json<{ noteId: string }>(
    call(`${at}/notes`, {
      method: 'POST',
      body: { folderId: normas.folderId, content: RICH.normas[0] },
    }),
  );
  await json(
    call(`${at}/notes/${revogada.noteId}/reorder`, { method: 'POST', body: { afterNoteId: null } }),
  );
  await new Promise((resolve) => setTimeout(resolve, 5));
  const current = await json<{ revision: { versionId: string } }>(
    call(`${at}/notes/${lei.noteId}`),
  );
  await json(
    call(`${at}/notes/${lei.noteId}`, {
      method: 'PUT',
      body: { content: RICH.normas[1], baseRevision: current.revision.versionId },
    }),
  );
  await json(
    call(`${at}/notes`, {
      method: 'POST',
      body: { folderId: achados.folderId, content: RICH.achados[0] },
    }),
  );

  await json(
    call(`${at}/files`, {
      method: 'POST',
      body: {
        name: RICH.file.name,
        description: 'A capa.',
        mimeType: 'image/png',
        tags: ['capa'],
        path: '/imagens',
        contentBase64: RICH.file.bytes.toString('base64'),
      },
    }),
  );

  await json(
    call(`${at}/tables`, {
      method: 'POST',
      body: {
        name: 'gastos',
        schema: {
          type: 'object',
          properties: {
            data: { type: 'string', format: 'date' },
            categoria: { type: 'string' },
            valor: { type: 'number' },
          },
        },
      },
    }),
  );
  await json(call(`${at}/tables/gastos/rows`, { method: 'POST', body: { rows: RICH.rows } }));
  await json(
    call(`${at}/dashboards`, {
      method: 'POST',
      body: {
        name: 'Gastos do mes',
        definition: {
          layout: 'one-column',
          components: [
            {
              id: 'total',
              type: 'kpi',
              slot: 'main',
              title: 'Gasto',
              source: { table: 'gastos', measure: 'sum(valor)' },
            },
          ],
        },
      },
    }),
  );
  await drainEvents();
  return notebookId;
}

/** Exports a notebook whole and answers the archive the harness kept. */
export async function exported(session: Session, notebookId: string): Promise<Buffer> {
  const before = new Set(session.harness.archives.keys());
  const started = await json<{ transferId: string }>(
    session.call(`/portability/notebooks/${notebookId}/export`, { method: 'POST' }),
  );
  const transfer = await json<{ status: string; failure: string | null }>(
    session.call(`/portability/transfers/${started.transferId}`),
  );
  if (transfer.status !== 'ready')
    throw new Error(`the export ended ${transfer.status}: ${transfer.failure}`);
  const key = [...session.harness.archives.keys()].find((each) => !before.has(each));
  const archive = key ? session.harness.archives.get(key) : undefined;
  if (!archive) throw new Error('the export kept no archive');
  return archive;
}

/** Imports an archive as a new notebook, and answers the transfer it ended as. */
export async function imported(
  session: Session,
  archive: Buffer,
  name: string,
): Promise<{ status: string; failure: string | null; notebookId: string | null }> {
  const prepared = await json<{ uploadKey: string }>(
    session.call('/portability/imports', { method: 'POST' }),
  );
  session.harness.uploads.set(prepared.uploadKey, archive);
  const started = await json<{ transferId: string }>(
    session.call('/portability/imports/apply', {
      method: 'POST',
      body: { uploadKey: prepared.uploadKey, name },
    }),
  );
  return json(session.call(`/portability/transfers/${started.transferId}`));
}

/** What a notebook holds, read back through the API, with nothing an import mints in it. */
export interface Contents {
  readonly name: string;
  readonly guidance: string | null;
  readonly folders: ReadonlyArray<{ name: string; description: string; parent: string | null }>;
  /** The bodies of each folder, by its name, in the order the folder keeps them. */
  readonly notes: Readonly<Record<string, readonly string[]>>;
  readonly files: readonly string[];
  readonly rows: readonly unknown[];
  readonly dashboards: readonly string[];
}

export async function contentsOf(session: Session, notebookId: string): Promise<Contents> {
  const at = `/knowledge/notebooks/${notebookId}`;
  const notebook = await json<{
    name: string;
    guidance: { content: string } | null;
    folders: Array<{
      folderId: string;
      name: string;
      description: string;
      parentFolderId: string | null;
    }>;
  }>(session.call(at));
  const nameOf = new Map(notebook.folders.map((folder) => [folder.folderId, folder.name]));
  const listed = await json<Array<{ noteId: string; folderId: string; position: string }>>(
    session.call(`${at}/notes`),
  );
  const notes: Record<string, string[]> = {};
  for (const note of [...listed].sort((a, b) => (a.position < b.position ? -1 : 1))) {
    const { content } = await json<{ content: string }>(session.call(`${at}/notes/${note.noteId}`));
    (notes[nameOf.get(note.folderId) ?? '?'] ??= []).push(content);
  }
  const files = await json<Array<{ name: string }> | { files: Array<{ name: string }> }>(
    session.call(`${at}/files`),
  );
  const rows = await json<{ rows: Array<{ values: Record<string, unknown> }> }>(
    session.call(`${at}/tables/gastos/query`, { method: 'POST', body: {} }),
  ).catch(() => ({ rows: [] }));
  const dashboards = await json<Array<{ name: string }> | { dashboards: Array<{ name: string }> }>(
    session.call(`${at}/dashboards`),
  );
  return {
    name: notebook.name,
    guidance: notebook.guidance?.content ?? null,
    folders: notebook.folders.map((folder) => ({
      name: folder.name,
      description: folder.description,
      parent: folder.parentFolderId ? (nameOf.get(folder.parentFolderId) ?? '?') : null,
    })),
    notes,
    files: (Array.isArray(files) ? files : files.files).map((file) => file.name),
    rows: rows.rows.map((row) => {
      const { data, categoria, valor } = row.values;
      return { data, categoria, valor };
    }),
    dashboards: (Array.isArray(dashboards) ? dashboards : dashboards.dashboards).map(
      (dashboard) => dashboard.name,
    ),
  };
}
