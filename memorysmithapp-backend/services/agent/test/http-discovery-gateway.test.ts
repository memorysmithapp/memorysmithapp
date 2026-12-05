/**
 * The Discovery seam of the connector, fed answers built to the published
 * schemas. The tool tests fake these adapters with the shape the tools want, so
 * only a case like these proves the route and the tool meet: related_notes
 * printed "- undefined (undefined)" on staging while every other test passed.
 */

import {
  backlinksSchema,
  graphNodeSchema,
  modelHistorySchema,
  noteLinksSchema,
  notebookFileSchema,
  notebookHealthSchema,
  notebookNamesSchema,
  previewSchema,
  searchResultSchema,
  WORK_PROFILE_HEADER,
  WORK_SESSION_HEADER,
} from '@memorysmithapp/contracts';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  HttpDiscoveryGateway,
  HttpKnowledgeGateway,
  HttpWorkGateway,
} from '../src/adapters/http-gateways.js';
import type { AgentCaller } from '../src/mcp/gateway.js';

const caller = {
  userId: 'user-1',
  subscriptionId: '01JBQ2X0000000000000000000',
  bearerToken: 'access.jwt',
} as AgentCaller;

const FOLDER = '01JBQ2X000000000000000F001';
const FINDING = '01JBQ2X000000000000000N001';
const LAW = '01JBQ2X000000000000000N002';
const UNNAMED = '01JBQ2X000000000000000N003';

const ref = (noteId: string, name: string) => ({ noteId, name, aliases: [], folderId: FOLDER });

function apiAnswering(body: unknown) {
  vi.stubGlobal(
    'fetch',
    vi.fn(
      async () =>
        new Response(JSON.stringify(body), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        }),
    ),
  );
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('the connector reads Discovery as the contracts publish it', () => {
  it('names every note of the tree related_notes prints', async () => {
    apiAnswering(
      graphNodeSchema.parse({
        note: ref(FINDING, 'Achado 12'),
        depth: 0,
        children: [{ note: ref(LAW, 'Lei 14.133'), depth: 1, children: [] }],
      }),
    );

    const tree = await new HttpDiscoveryGateway('https://api.example.com').relatedNotes(caller, {
      notebookId: 'notebook',
      noteId: FINDING,
    });

    expect(tree).toEqual({
      noteId: FINDING,
      name: 'Achado 12',
      depth: 0,
      folderId: FOLDER,
      children: [{ noteId: LAW, name: 'Lei 14.133', folderId: FOLDER, depth: 1, children: [] }],
    });
  });

  it('names what points at a note, and says a note with no name has none', async () => {
    apiAnswering(
      backlinksSchema.parse({
        note: ref(LAW, 'Lei 14.133'),
        backlinks: [ref(FINDING, 'Achado 12'), ref(UNNAMED, '')],
      }),
    );

    const found = await new HttpDiscoveryGateway('https://api.example.com').backlinks(
      caller,
      'notebook',
      LAW,
    );

    expect(found).toEqual([
      { noteId: FINDING, name: 'Achado 12', folderId: FOLDER },
      { noteId: UNNAMED, name: null, folderId: FOLDER },
    ]);
  });

  it('names the note of every search hit', async () => {
    apiAnswering(
      searchResultSchema.parse({
        mode: 'lexical',
        hits: [{ note: ref(LAW, 'Lei 14.133'), section: 'Vigência', excerpt: 'Art. 75', score: 2 }],
        terms: ['art. 75'],
      }),
    );

    const hits = await new HttpKnowledgeGateway('https://api.example.com').searchNotes(
      caller,
      'notebook',
      'Art. 75',
    );

    expect(hits).toEqual([
      {
        noteId: LAW,
        name: 'Lei 14.133',
        folderId: FOLDER,
        section: 'Vigência',
        excerpt: 'Art. 75',
        score: 2,
      },
    ]);
  });

  it('reads a note with the trail of its folder and where each of its links goes', async () => {
    const OTHER = '01JBQ2X000000000000000F002';
    const TWIN = '01JBQ2X000000000000000N004';
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string) => {
        const body = url.endsWith('/links')
          ? noteLinksSchema.parse({
              links: [
                {
                  target: 'Lei 14.133',
                  kind: 'note',
                  by: 'name',
                  notes: [
                    { ...ref(LAW, 'Lei 14.133'), folderTrail: ['Normas', 'Federais'] },
                    { ...ref(TWIN, 'Lei 14.133'), folderId: OTHER, folderTrail: ['Rascunhos'] },
                  ],
                },
                { target: 'Portaria 9', kind: 'pending', by: null, notes: [] },
                // A file the notebook keeps: no edge, and not nothing (#166).
                { target: 'esquema de blocos', kind: 'attachment', by: null, notes: [] },
              ],
            })
          : {
              noteId: FINDING,
              name: 'Achado 12',
              folderId: FOLDER,
              folderTrail: ['Achados', '2026'],
              position: 'a0',
              content: 'Ver [[Lei 14.133]] e [[Portaria 9]].',
              revision: { versionId: 'v1' },
              updatedAt: '2026-09-16T00:00:00.000Z',
            };
        return new Response(JSON.stringify(body), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        });
      }),
    );

    const note = await new HttpKnowledgeGateway('https://api.example.com').readNote(
      caller,
      'notebook',
      FINDING,
    );

    expect(note.folder).toEqual(['Achados', '2026']);
    // The body is what was written, links and all (RN-AGT-015).
    expect(note.content).toBe('Ver [[Lei 14.133]] e [[Portaria 9]].');
    expect(note.links).toEqual([
      {
        target: 'Lei 14.133',
        resolvedBy: 'name',
        notes: [
          { noteId: LAW, name: 'Lei 14.133', folder: ['Normas', 'Federais'] },
          { noteId: TWIN, name: 'Lei 14.133', folder: ['Rascunhos'] },
        ],
      },
      { target: 'Portaria 9', resolvedBy: 'pending', notes: [] },
      { target: 'esquema de blocos', resolvedBy: 'attachment', notes: [] },
    ]);
  });
});

describe('a move reaches the route the core publishes, and reads the note back (#265)', () => {
  it('posts the destination and the anchor, and answers the note where it now is, without its body', async () => {
    const DESTINATION = '01JBQ2X000000000000000F002';
    const calls: Array<{ url: string; method: string; body: unknown }> = [];
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string, init?: RequestInit) => {
        calls.push({
          url,
          method: init?.method ?? 'GET',
          body: init?.body ? JSON.parse(String(init.body)) : null,
        });
        const body = url.endsWith('/move')
          ? {
              noteId: FINDING,
              name: 'Achado 12',
              folderId: DESTINATION,
              position: 'a1',
              updatedAt: '2026-09-16T00:00:00.000Z',
            }
          : {
              noteId: FINDING,
              name: 'Achado 12',
              folderId: DESTINATION,
              folderTrail: ['Publicados'],
              position: 'a1',
              content: 'O corpo, que o movimento não escreveu.',
              revision: { versionId: 'v7' },
              updatedAt: '2026-09-16T00:00:00.000Z',
            };
        return new Response(JSON.stringify(body), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        });
      }),
    );

    const moved = await new HttpKnowledgeGateway('https://api.example.com').moveNote(caller, {
      notebookId: 'notebook',
      noteId: FINDING,
      folderId: DESTINATION,
      afterNoteId: LAW,
    });

    expect(calls[0]).toEqual({
      url: `https://api.example.com/knowledge/notebooks/notebook/notes/${FINDING}/move`,
      method: 'POST',
      body: { toFolderId: DESTINATION, afterNoteId: LAW },
    });
    expect(moved).toEqual({
      noteId: FINDING,
      name: 'Achado 12',
      folderId: DESTINATION,
      folder: ['Publicados'],
      position: 'a1',
      revision: 'v7',
      updatedAt: '2026-09-16T00:00:00.000Z',
    });
  });
});

describe('a folder changes through the route the core publishes (#278)', () => {
  it('patches only what changes, a move landing last, and reads the folder back', async () => {
    const FOLDER = '01JBQ2X000000000000000F001';
    const PARENT = '01JBQ2X000000000000000F009';
    const calls: Array<{ url: string; method: string; body: unknown }> = [];
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string, init?: RequestInit) => {
        calls.push({
          url,
          method: init?.method ?? 'GET',
          body: init?.body ? JSON.parse(String(init.body)) : null,
        });
        if (init?.method === 'PATCH') return new Response(null, { status: 204 });
        const folder = {
          folderId: FOLDER,
          parentFolderId: PARENT,
          name: 'Publicados',
          slug: 'publicados',
          description: 'O que foi publicado.',
          position: 'a5',
          noteOrder: 'manual',
        };
        return new Response(JSON.stringify({ folders: [folder] }), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        });
      }),
    );

    const gateway = new HttpKnowledgeGateway('https://api.example.com');
    const changed = await gateway.updateFolder(caller, {
      notebookId: 'notebook',
      folderId: FOLDER,
      name: 'Publicados',
      parentFolderId: PARENT,
    });
    await gateway.updateFolder(caller, {
      notebookId: 'notebook',
      folderId: FOLDER,
      description: 'O que foi publicado.',
    });

    expect(calls.filter((call) => call.method === 'PATCH')).toEqual([
      {
        url: `https://api.example.com/knowledge/notebooks/notebook/folders/${FOLDER}`,
        method: 'PATCH',
        body: { name: 'Publicados', parentFolderId: PARENT, afterFolderId: null },
      },
      {
        url: `https://api.example.com/knowledge/notebooks/notebook/folders/${FOLDER}`,
        method: 'PATCH',
        body: { description: 'O que foi publicado.' },
      },
    ]);
    expect(changed).toMatchObject({ folderId: FOLDER, parentFolderId: PARENT, name: 'Publicados' });
  });
});

describe('the sweep of a notebook reads its pending links beside its names (#217)', () => {
  it('flags the pending link that almost reaches a note, and leaves the one on purpose', async () => {
    const SESSION = '01JBQ2X000000000000000N010';
    const ORION = '01JBQ2X000000000000000N011';
    const health = notebookHealthSchema.parse({
      orphans: [ref(ORION, 'M42 Orion Nebula')],
      pendingLinks: [
        { fromNote: ref(SESSION, 'Session 1'), targetName: 'M42' },
        { fromNote: ref(SESSION, 'Session 1'), targetName: 'M81 Bodes Galaxy' },
        // One target linked twice from one note is one note that links to it.
        { fromNote: ref(SESSION, 'Session 1'), targetName: 'M81 Bodes Galaxy' },
      ],
    });
    const names = notebookNamesSchema.parse({
      notes: [ref(SESSION, 'Session 1'), ref(ORION, 'M42 Orion Nebula')],
      attachments: [],
    });
    vi.stubGlobal(
      'fetch',
      vi.fn(
        async (url: string) =>
          new Response(JSON.stringify(String(url).endsWith('/health') ? health : names), {
            status: 200,
            headers: { 'content-type': 'application/json' },
          }),
      ),
    );

    const check = await new HttpDiscoveryGateway('https://api.example.com').checkNotebook(
      caller,
      'notebook',
    );

    expect(check.pending).toEqual([
      {
        target: 'M42',
        from: [{ noteId: SESSION, name: 'Session 1', folderId: FOLDER }],
        likelyMeant: { name: 'M42 Orion Nebula', kind: 'note', noteId: ORION },
      },
      {
        target: 'M81 Bodes Galaxy',
        from: [{ noteId: SESSION, name: 'Session 1', folderId: FOLDER }],
        likelyMeant: null,
      },
    ]);
    expect(check.orphans).toEqual([{ noteId: ORION, name: 'M42 Orion Nebula', folderId: FOLDER }]);
  });
});

describe('the connector reads a preview as the contracts publish it (#260)', () => {
  it('starts one on the notebook it draws in, and reads its image back', async () => {
    const ready = previewSchema.parse({
      previewId: '01JBQ2X000000000000000PV01',
      status: 'ready',
      image: {
        mimeType: 'image/png',
        base64: 'iVBORw0KGgo=',
        width: 760,
        height: 420,
        drawnHeight: 420,
        cut: false,
      },
    });
    apiAnswering({ previewId: ready.previewId, status: 'running' });
    const gateway = new HttpKnowledgeGateway('https://api.example.com');
    const started = await gateway.startPreview(caller, {
      notebookId: '01JBQ2X000000000000000V001',
      content: '# Draft',
      folderId: FOLDER,
    });
    expect(started.previewId).toBe(ready.previewId);
    const [address, init] = vi.mocked(fetch).mock.calls[0] ?? [];
    expect(address).toBe(
      'https://api.example.com/portability/notebooks/01JBQ2X000000000000000V001/previews',
    );
    expect(JSON.parse(String(init?.body))).toEqual({ content: '# Draft', folderId: FOLDER });

    apiAnswering(ready);
    expect(await gateway.getPreview(caller, ready.previewId)).toEqual(ready);
  });
});

describe('the connector reads a kept file as the contracts publish it', () => {
  it('answers keep_file with the size and the SHA-256 the core kept (RN-AGT-053, #329)', async () => {
    const sha256 = 'a'.repeat(64);
    apiAnswering(
      notebookFileSchema.parse({
        fileId: '01JBQ2X000000000000000A001',
        name: 'drawing.svg',
        description: '',
        mimeType: 'image/svg+xml',
        tags: [],
        path: '/',
        bytes: 669,
        sha256,
        updatedAt: '2026-10-18T10:00:00.000Z',
        authorship: { userId: 'user-1', agent: null, at: '2026-10-18T10:00:00.000Z' },
      }),
    );

    const kept = await new HttpKnowledgeGateway('https://api.example.com').keepFile(
      caller,
      'notebook',
      {
        name: 'drawing.svg',
        description: '',
        mimeType: 'image/svg+xml',
        tags: [],
        path: '/',
        contentBase64: '',
      },
    );

    expect(kept.bytes).toBe(669);
    expect(kept.sha256).toBe(sha256);
  });
});

describe('the bytes behind the link of a file (#394)', () => {
  afterEach(() => vi.unstubAllGlobals());
  const gateway = new HttpKnowledgeGateway('https://api.internal');

  it('reads them whole when they fit', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => new Response(new Uint8Array([1, 2, 3]), { status: 200 })),
    );
    expect([...(await gateway.downloadLinked('https://files.example/f', 10))]).toEqual([1, 2, 3]);
  });

  it('refuses what is larger than the ceiling, by its declared length, before reading it', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(
        async () =>
          new Response(new Uint8Array([1]), { status: 200, headers: { 'content-length': '99' } }),
      ),
    );
    await expect(gateway.downloadLinked('https://files.example/f', 10)).rejects.toThrow('above 10');
  });

  it('says so when the link answers no file', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => new Response('', { status: 403 })),
    );
    await expect(gateway.downloadLinked('https://files.example/f', 10)).rejects.toThrow('403');
  });
});

describe('the connector reads a model as its notebook stands (#431)', () => {
  const MODEL = '01JBQ2X000000000000000M001';
  const PUBLIC = '01JBQ2X000000000000000P001';

  it('reads the history of a model and of a published one on their own routes', async () => {
    const history = modelHistorySchema.parse({
      changes: [
        {
          occurredAt: '2026-11-09T10:00:00.000Z',
          since: '2026-11-09T09:40:00.000Z',
          saves: 3,
          type: 'EditSession',
          subject: 'note',
          subjectId: FINDING,
          name: 'Achado 12',
          agent: null,
          message: null,
        },
      ],
      truncated: false,
    });
    apiAnswering(history);
    const gateway = new HttpKnowledgeGateway('https://api.example.com');
    expect(await gateway.modelHistory(caller, MODEL)).toEqual(history);
    await gateway.modelContents(caller, MODEL);
    await gateway.communityHistory(caller, PUBLIC);
    await gateway.communityContents(caller, PUBLIC);
    expect(vi.mocked(fetch).mock.calls.map(([address]) => address)).toEqual([
      `https://api.example.com/portability/models/${MODEL}/history`,
      `https://api.example.com/portability/models/${MODEL}/contents`,
      `https://api.example.com/public/catalog/${PUBLIC}/history`,
      `https://api.example.com/public/catalog/${PUBLIC}/contents`,
    ]);
  });

  it('creates a notebook from a model and from a community one with no version', async () => {
    apiAnswering({ transferId: '01JBQ2X000000000000000T001', status: 'running' });
    const gateway = new HttpKnowledgeGateway('https://api.example.com');
    await gateway.createFromModel(caller, { notebookId: MODEL, name: '', values: { a: 'b' } });
    await gateway.createFromCommunity(caller, { publicId: PUBLIC, name: 'X', values: {} });
    const calls = vi.mocked(fetch).mock.calls;
    expect(calls.map(([address]) => address)).toEqual([
      `https://api.example.com/portability/models/${MODEL}/notebooks`,
      `https://api.example.com/portability/catalog/${PUBLIC}/notebooks`,
    ]);
    expect(calls.map(([, init]) => JSON.parse(String(init?.body)))).toEqual([
      { name: '', values: { a: 'b' } },
      { name: 'X', values: {} },
    ]);
  });
});

describe('the Work session a write runs in travels to the core (#577)', () => {
  it('as a header of every call the write makes, and of none outside it', async () => {
    apiAnswering({});
    const knowledge = new HttpKnowledgeGateway('https://api.internal');
    await knowledge.deleteNotebook({ ...caller, workSession: '01JBQ2X0000000000000000WS1' }, 'V1');
    await knowledge.deleteNotebook(caller, 'V1');
    const sent = vi
      .mocked(fetch)
      .mock.calls.map(
        ([, init]) => (init?.headers as Record<string, string>)[WORK_SESSION_HEADER] ?? null,
      );
    expect(sent).toEqual(['01JBQ2X0000000000000000WS1', null]);
  });

  it('with the agent profile it is made as beside it, and never alone (#586)', async () => {
    apiAnswering({});
    const knowledge = new HttpKnowledgeGateway('https://api.internal');
    const session = '01JBQ2X0000000000000000WS1';
    await knowledge.deleteNotebook(
      { ...caller, workSession: session, agentProfile: 'Smith' },
      'V1',
    );
    await knowledge.deleteNotebook({ ...caller, agentProfile: 'Smith' }, 'V1');
    const sent = vi
      .mocked(fetch)
      .mock.calls.map(
        ([, init]) => (init?.headers as Record<string, string>)[WORK_PROFILE_HEADER] ?? null,
      );
    expect(sent).toEqual(['Smith', null]);
  });

  it('never on the routes of the sessions themselves', async () => {
    apiAnswering({ sessionId: 'S', intent: 0 });
    await new HttpWorkGateway('https://api.internal').record(
      { ...caller, workSession: '01JBQ2X0000000000000000WS1' },
      '01JBQ2X0000000000000000WS1',
      { phase: 'check', tool: 'create_note' },
    );
    const [url, init] = vi.mocked(fetch).mock.calls[0] ?? [];
    expect(url).toBe(
      'https://api.internal/knowledge/work-sessions/01JBQ2X0000000000000000WS1/calls',
    );
    expect((init?.headers as Record<string, string>)[WORK_SESSION_HEADER]).toBeUndefined();
    expect((init?.headers as Record<string, string>)['authorization']).toBe('Bearer access.jwt');
  });
});
