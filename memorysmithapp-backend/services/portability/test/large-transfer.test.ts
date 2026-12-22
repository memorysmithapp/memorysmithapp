/**
 * A transfer holds the piece at hand, never the whole document (#728).
 *
 * A notebook of 50,000 notes whose document is well over a hundred megabytes
 * is exported and imported again, and the heap is sampled as it goes: what
 * it grows by stays a small fraction of the document, where reading the
 * document whole costs more than the document itself (the text, and then
 * what it parses to). The worker has 1024 MB, so a document held whole is a
 * ceiling on the notebook; read in pieces it is not.
 *
 * The bounds are generous on purpose: the property is "does not grow with the
 * document", and a heap a few megabytes larger on a loaded runner is not a
 * failure of it. No bound on time is asserted.
 */

import { setFlagsFromString } from 'node:v8';
import { runInNewContext } from 'node:vm';
import {
  Authorship,
  Instant,
  UserId,
  ok,
  type Result,
  type DomainError,
} from '@memorysmithapp/kernel';
import { describe, expect, it } from 'vitest';
import { notebookDocumentReader, notebookDocumentWriter } from '../src/adapters/document-stream.js';
import { archiveInMemory } from '../src/adapters/memory.js';
import {
  bufferSource,
  createZip,
  readDirectory,
  readText,
  zipStream,
} from '../src/adapters/zip.js';
import { ExportNotebook, type ExportSource } from '../src/application/ExportNotebook.js';
import {
  ImportNotebook,
  type NotebookWriter,
  type UploadStore,
} from '../src/application/ImportNotebook.js';
import {
  buildNotebookDocument,
  type LoadedNotebook,
} from '../src/domain/NotebookDocumentBuilder.js';

setFlagsFromString('--expose_gc');
const gc = runInNewContext('gc') as () => void;

const MiB = 1024 * 1024;
const NOTES = 50_000;
const FOLDERS = 10;
/** About 2.5 KB a note: a document of some 130 MB, enough to see it held. */
const FILLER = 'Art. 75. E dispensavel a licitacao para contratacao que envolva valores. '.repeat(
  34,
);
const SUBSCRIPTION = '01JBQ2X0000000000000000000';

const bodyOf = (n: number) => `---\nname: Nota ${n}\n---\n\n# Nota ${n}\n\n${n} ${FILLER}`;

/** Position of the n-th note of its folder: fixed width, so text order is number order. */
const positionOf = (n: number) => `a${String(n).padStart(6, '0')}`;

/** An identifier of the document, which is a ULID. */
const idOf = (kind: 'F' | 'N', n: number) => `01JBQ2X${kind}${String(n).padStart(18, '0')}`;

/** A notebook nobody stored: every body is made when it is read. */
function largeNotebook(): ExportSource {
  const notebook: LoadedNotebook = {
    notebookName: 'Grande',
    notebookDescription: 'Cinquenta mil notas.',
    guidance: null,
    folders: Array.from({ length: FOLDERS }, (_, f) => ({
      folderId: idOf('F', f),
      parentFolderId: null,
      name: `Pasta ${f}`,
      description: `Pasta ${f}.`,
      position: positionOf(f),
      noteOrder: 'manual' as const,
      templateContent: null,
    })),
    notes: Array.from({ length: NOTES }, (_, n) => ({
      noteId: idOf('N', n),
      folderId: idOf('F', n % FOLDERS),
      position: positionOf(Math.floor(n / FOLDERS)),
      createdAt: '2026-12-01T00:00:00.000Z',
      updatedAt: '2026-12-01T00:00:00.000Z',
      read: async () => bodyOf(n),
    })),
  };
  return { load: async () => notebook };
}

/**
 * The most the heap held live above where it started, sampled as the work
 * goes: each sample collects first, so what is measured is what could not be
 * let go of, which is what runs a worker out of memory, and not garbage a
 * collection had not reached yet.
 */
function heapWatch() {
  gc();
  const base = process.memoryUsage().heapUsed;
  let peak = base;
  const sample = () => {
    gc();
    const used = process.memoryUsage().heapUsed;
    if (used > peak) peak = used;
  };
  const timer = setInterval(sample, 20);
  return {
    sample,
    stop: () => {
      clearInterval(timer);
      return (peak - base) / MiB;
    },
  };
}

const by = Authorship.create(
  (UserId.create('user-owner') as { ok: true; value: UserId }).value,
  null,
  Instant.now(),
);

/** A writer that keeps nothing but what the test asserts. */
function countingWriter() {
  const written = { notes: 0, folders: 0, order: [] as string[], deleted: 0 };
  const answer = <T>(value: T): Promise<Result<T, DomainError>> => Promise.resolve(ok(value));
  let id = 0;
  const writer = {
    createNotebook: () => answer({ notebookId: 'NB' }),
    createFolder: () => {
      written.folders += 1;
      return answer({ folderId: `F${id++}` });
    },
    createNote: (input: { folderId: string; content: string }) => {
      written.notes += 1;
      // The first and the last of one folder are enough to say the order held.
      if (input.folderId === 'F0') written.order.push(input.content.slice(0, 24));
      return answer({ noteId: `N${id++}` });
    },
    deleteNotebook: () => {
      written.deleted += 1;
      return answer(undefined);
    },
  } as unknown as NotebookWriter;
  return { writer, written };
}

const uploads = (archive: Buffer): UploadStore => ({
  presignUpload: async () => '',
  open: async () => archiveInMemory(archive, () => 'v'),
  discardStaged: async () => undefined,
  discard: async () => undefined,
  copyFrom: async () => false,
});

describe('a notebook whose document is larger than a worker could hold whole', () => {
  it('is exported and imported again with the heap bounded, its notes in their order', async () => {
    // The export, written into a buffer of compressed bytes, which are not
    // the heap the property is about.
    const chunks: Buffer[] = [];
    const exportWatch = heapWatch();
    const exported = await new ExportNotebook(
      largeNotebook(),
      {
        write: async (_key, archive) => {
          let bytes = 0;
          for await (const chunk of archive) {
            chunks.push(Buffer.from(chunk));
            bytes += chunk.length;
          }
          return { versionId: 'v1', bytes };
        },
        presign: async () => '',
        destroy: async () => undefined,
      },
      zipStream,
      SUBSCRIPTION,
      notebookDocumentWriter,
    ).execute({ notebookId: 'n', now: Instant.now() });
    const exportGrowth = exportWatch.stop();
    expect(exported.ok).toBe(true);
    const archive = Buffer.concat(chunks);
    chunks.length = 0;

    const directory = await readDirectory(bufferSource(archive));
    const documentBytes = directory[0]?.uncompressedSize ?? 0;
    expect(documentBytes).toBeGreaterThan(120 * MiB);

    // The import, against a writer that keeps nothing.
    const { writer, written } = countingWriter();
    const importWatch = heapWatch();
    const imported = await new ImportNotebook(
      uploads(archive),
      writer,
      notebookDocumentReader,
      SUBSCRIPTION,
    ).execute({ uploadKey: `s/${SUBSCRIPTION}/imports/x.notebook`, name: null, by });
    const importGrowth = importWatch.stop();

    expect(imported.ok).toBe(true);
    expect(written.notes).toBe(NOTES);
    expect(written.folders).toBe(FOLDERS);
    expect(written.deleted).toBe(0);
    expect(written.order.slice(0, 2)).toEqual([
      bodyOf(0).slice(0, 24),
      bodyOf(FOLDERS).slice(0, 24),
    ]);

    // What reading it whole costs, for the record: the text, then what it parses to.
    const wholeWatch = heapWatch();
    const text = await readText(bufferSource(archive), directory[0] as (typeof directory)[number]);
    const parsed = JSON.parse(text) as { notes: unknown[] };
    wholeWatch.sample();
    const wholeGrowth = wholeWatch.stop();
    expect(parsed.notes).toHaveLength(NOTES);

    console.warn(
      `#728 document ${(documentBytes / MiB).toFixed(0)} MiB: export grew the heap by ` +
        `${exportGrowth.toFixed(0)} MiB, import by ${importGrowth.toFixed(0)} MiB; ` +
        `reading it whole grows it by ${wholeGrowth.toFixed(0)} MiB`,
    );
    // Generous, and still a fraction of the document.
    expect(exportGrowth).toBeLessThan(64);
    expect(importGrowth).toBeLessThan(64);
    expect(wholeGrowth).toBeGreaterThan(documentBytes / MiB);
  }, 180_000);
});

describe('a document that lists its notes in the order they were created', () => {
  /**
   * Every archive written before #728 lists the notes as they were created,
   * not as each folder keeps them. The import writes each folder's in its
   * order all the same, holding what arrives early within its budget and
   * reading the document again for what did not fit.
   */
  it.each([
    ['a budget that holds them all', 1_000_000],
    ['a budget of a few bodies, which reads the document again', 3 * bodyOf(0).length],
    ['a budget smaller than one body', 10],
  ])('writes each folder in its order, with %s', async (_, budget) => {
    const count = 120;
    const folders = 3;
    const document = buildNotebookDocument(
      {
        notebookName: 'Antigo',
        notebookDescription: 'Fora de ordem.',
        guidance: null,
        folders: Array.from({ length: folders }, (_, f) => ({
          folderId: idOf('F', f),
          parentFolderId: null,
          name: `Pasta ${f}`,
          description: `Pasta ${f}.`,
          position: positionOf(f),
          noteOrder: 'manual' as const,
          templateContent: null,
        })),
        notes: Array.from({ length: count }, (_, n) => ({
          noteId: idOf('N', n),
          folderId: idOf('F', n % folders),
          position: positionOf(Math.floor(n / folders)),
          createdAt: '2026-12-01T00:00:00.000Z',
          updatedAt: '2026-12-01T00:00:00.000Z',
          content: bodyOf(n),
        })),
      },
      '2026-12-01T00:00:00.000Z',
    );
    // A shuffle that is the same every run: what the test sees, it sees again.
    let seed = 7;
    const shuffled = [...document.notes];
    for (let at = shuffled.length - 1; at > 0; at -= 1) {
      seed = (seed * 1_103_515_245 + 12_345) % 2_147_483_648;
      const other = seed % (at + 1);
      [shuffled[at], shuffled[other]] = [shuffled[other] as never, shuffled[at] as never];
    }
    const archive = createZip(
      [{ path: 'notebook.json', content: JSON.stringify({ ...document, notes: shuffled }) }],
      new Date(),
    );

    const order = new Map<string, string[]>();
    let id = 0;
    const writer = {
      createNotebook: async () => ok({ notebookId: 'NB' }),
      createFolder: async () => ok({ folderId: `F${id++}` }),
      createNote: async (input: { folderId: string; content: string }) => {
        order.set(input.folderId, [...(order.get(input.folderId) ?? []), input.content]);
        return ok({ noteId: `N${id++}` });
      },
      deleteNotebook: async () => ok(undefined),
    } as unknown as NotebookWriter;

    const imported = await new ImportNotebook(
      uploads(archive),
      writer,
      notebookDocumentReader,
      SUBSCRIPTION,
      null,
      '',
      null,
      budget,
    ).execute({ uploadKey: `s/${SUBSCRIPTION}/imports/x.notebook`, name: null, by });

    expect(imported.ok).toBe(true);
    // The folders are minted first, F0 to F2, in the order of the document.
    expect(Array.from({ length: folders }, (_, f) => order.get(`F${f}`))).toEqual(
      Array.from({ length: folders }, (_, f) =>
        Array.from({ length: count / folders }, (_, k) => bodyOf(k * folders + f)),
      ),
    );
  });
});
