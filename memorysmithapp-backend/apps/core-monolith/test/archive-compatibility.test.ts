/**
 * The archive format does not change when the document is written and read
 * as a stream (#728, RN-PRT-011): an archive exported before imports after,
 * and one exported after is read by the reading of before.
 *
 * `fixtures/notebook-v0.30.notebook` was exported by v0.30.0, from the
 * notebook `seedRich` writes, before the document was streamed: its notes are
 * listed in the order they were created, which is not the order a person
 * reads them in, so its import also exercises the notes held back and the
 * document read again.
 */

import { readFileSync } from 'node:fs';
import { notebookDocumentSchema } from '@memorysmithapp/contracts';
import {
  bufferSource,
  readDirectory,
  readText,
  readZip,
} from '@memorysmithapp/svc-portability/adapters/zip';
import { describe, expect, it } from 'vitest';
import {
  contentsOf,
  exported,
  imported,
  openSession,
  RICH,
  seedRich,
  type Contents,
} from './archive-seed.js';

const FIXTURE = new URL('./fixtures/notebook-v0.30.notebook', import.meta.url);

/** What the rich notebook holds, as it was written. */
const expected = (name: string): Contents => ({
  name,
  guidance: RICH.guidance,
  folders: [
    { name: 'Normas', description: 'Texto normativo. Uma norma por nota.', parent: null },
    { name: 'Achados', description: 'Achados de auditoria.', parent: null },
    { name: '2026', description: 'Emitidos neste exercicio.', parent: 'Achados' },
  ],
  notes: { Normas: [...RICH.normas], Achados: [...RICH.achados] },
  files: [RICH.file.name],
  rows: RICH.rows.map((row) => ({ ...row })),
  dashboards: ['Gastos do mes'],
});

function sortedFolders(contents: Contents): Contents {
  return {
    ...contents,
    folders: [...contents.folders].sort((a, b) => a.name.localeCompare(b.name)),
  };
}

describe('an archive written before the document was a stream', () => {
  it('imports whole: its notes in their order, its file, its table, its dashboard and its history', async () => {
    const session = await openSession();
    const archive = readFileSync(FIXTURE);

    const job = await imported(session, archive, 'Arquivo antigo');
    expect(job.failure).toBeNull();
    expect(job.status).toBe('ready');
    const notebookId = job.notebookId ?? '';

    expect(sortedFolders(await contentsOf(session, notebookId))).toEqual(
      sortedFolders(expected('Arquivo antigo')),
    );

    // The history came back, readable as it stood before the edit.
    const listed = (await (
      await session.call(`/knowledge/notebooks/${notebookId}/notes`)
    ).json()) as Array<{ noteId: string; name: string | null }>;
    const lei = listed.find((note) => note.name === 'Lei 14.133')?.noteId ?? '';
    const history = (await (
      await session.call(`/audit/notebooks/${notebookId}/notes/${lei}/history`)
    ).json()) as { entries: Array<{ type: string; occurredAt: string }> };
    expect(history.entries.map((entry) => entry.type)).toEqual(['NoteCreated', 'NoteUpdated']);
    const past = (await (
      await session.call(
        `/audit/notebooks/${notebookId}/notes/${lei}/revisions?asOf=${encodeURIComponent(history.entries[0]?.occurredAt ?? '')}`,
      )
    ).json()) as { content: string };
    expect(past.content).toBe(RICH.before);
  });
});

describe('an archive written as a stream', () => {
  it('is read by the reading of v0.30: the same directory, one deflated document the schema takes', async () => {
    const session = await openSession();
    const archive = await exported(session, await seedRich(session));

    // What an import of v0.30.0 did: the central directory, the document read
    // whole as text, parsed and validated against the published schema.
    const source = bufferSource(archive);
    const directory = await readDirectory(source);
    expect(directory.map((entry) => entry.name)).toEqual(['notebook.json', 'files/1/capa.png']);
    const text = await readText(source, directory[0] as (typeof directory)[number]);
    const document = notebookDocumentSchema.parse(JSON.parse(text));

    // The text is the one the whole document serialized to, byte for byte.
    expect(text).toBe(JSON.stringify(document, null, 2));
    expect(document.documentVersion).toBe('1.11');
    // Every part the v0.30 export wrote of this notebook, and nothing else.
    const before = JSON.parse(readZip(readFileSync(FIXTURE))['notebook.json'] ?? '{}') as Record<
      string,
      unknown
    >;
    expect(Object.keys(document)).toEqual(Object.keys(before));
    // The notes in the order a person reads them, which is the order an import writes them in.
    expect(document.notes.map((note) => note.body)).toEqual([
      RICH.normas[0],
      RICH.normas[1],
      RICH.achados[0],
    ]);
    expect(document.history?.entries.length).toBeGreaterThan(5);
    expect(Object.values(document.history?.revisions ?? {})).toContain(RICH.before);
    expect(document.tables?.[0]?.rows).toEqual(RICH.rows.map((row) => ({ ...row })));
  });

  it('comes back as the notebook it was exported from', async () => {
    const session = await openSession();
    const archive = await exported(session, await seedRich(session));

    const job = await imported(session, archive, 'Arquivo de volta');
    expect(job.failure).toBeNull();
    expect(job.status).toBe('ready');
    expect(sortedFolders(await contentsOf(session, job.notebookId ?? ''))).toEqual(
      sortedFolders(expected('Arquivo de volta')),
    );
  });
});
