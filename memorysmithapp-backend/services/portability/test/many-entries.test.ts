/**
 * An archive whose central directory lists very many entries is read a
 * piece at a time: what an import holds of the directory does not grow with
 * it (RN-PRT-093).
 *
 * The archive is made here, a valid document and then a million entries
 * nothing names, its directory well over fifty megabytes, the document's
 * own entry listed last so the whole directory is read to find it. The
 * bound is generous: the property is "does not grow with the directory".
 */

import { setFlagsFromString } from 'node:v8';
import { runInNewContext } from 'node:vm';
import { Authorship, Instant, UserId, ok } from '@memorysmithapp/kernel';
import { describe, expect, it } from 'vitest';
import { notebookDocumentReader } from '../src/adapters/document-stream.js';
import { archiveInMemory } from '../src/adapters/memory.js';
import { bufferSource, createZip, readDirectory } from '../src/adapters/zip.js';
import {
  ImportNotebook,
  type NotebookWriter,
  type UploadStore,
} from '../src/application/ImportNotebook.js';
import { buildNotebookDocument } from '../src/domain/NotebookDocumentBuilder.js';

setFlagsFromString('--expose_gc');
const gc = runInNewContext('gc') as () => void;

const MiB = 1024 * 1024;
const ENTRIES = 1_000_000;
const SUBSCRIPTION = '01JBQ2X0000000000000000000';

/** The most the heap held live above where it started, each sample collected first. */
function heapWatch() {
  gc();
  const base = process.memoryUsage().heapUsed;
  let peak = base;
  const sample = () => {
    gc();
    peak = Math.max(peak, process.memoryUsage().heapUsed);
  };
  const timer = setInterval(sample, 20);
  return {
    sample,
    stop: () => {
      clearInterval(timer);
      sample();
      return (peak - base) / MiB;
    },
  };
}

/**
 * A `.notebook` of one note whose central directory lists `count` entries
 * before the document's own, each a record of the directory and nothing
 * else, under ZIP64 end records since they pass 65,535.
 */
function crowded(count: number): { archive: Buffer; directoryBytes: number } {
  const document = buildNotebookDocument(
    {
      notebookName: 'Lotado',
      notebookDescription: 'Um diretório enorme.',
      guidance: null,
      folders: [
        {
          folderId: '01JBQ2XF000000000000000001',
          parentFolderId: null,
          name: 'Pasta',
          description: 'Uma pasta.',
          position: 'a0',
          noteOrder: 'manual',
          templateContent: null,
        },
      ],
      notes: [
        {
          noteId: '01JBQ2XN000000000000000001',
          folderId: '01JBQ2XF000000000000000001',
          position: 'a0',
          createdAt: '2026-12-01T00:00:00.000Z',
          updatedAt: '2026-12-01T00:00:00.000Z',
          content: '---\nname: Nota\n---\n\n# Nota\n',
        },
      ],
    },
    '2026-12-01T00:00:00.000Z',
  );
  const base = createZip(
    [{ path: 'notebook.json', content: JSON.stringify(document) }],
    new Date('2026-12-01T00:00:00.000Z'),
  );
  // The one record of the document and where the directory starts.
  const end = base.length - 22;
  const centralStart = base.readUInt32LE(end + 16);
  const centralSize = base.readUInt32LE(end + 12);
  const local = base.subarray(0, centralStart);
  const own = base.subarray(centralStart, centralStart + centralSize);

  const record = (n: number): Buffer => {
    const name = Buffer.from(`files/${n}/x.bin`);
    const at = Buffer.alloc(46 + name.length);
    at.writeUInt32LE(0x02014b50, 0);
    at.writeUInt16LE(20, 4);
    at.writeUInt16LE(20, 6);
    at.writeUInt16LE(name.length, 28);
    name.copy(at, 46);
    return at;
  };
  const filler = Buffer.concat(Array.from({ length: count }, (_, n) => record(n)));
  const directoryBytes = filler.length + own.length;

  const end64 = Buffer.alloc(56);
  end64.writeUInt32LE(0x06064b50, 0);
  end64.writeBigUInt64LE(44n, 4);
  end64.writeUInt16LE(45, 12);
  end64.writeUInt16LE(45, 14);
  end64.writeBigUInt64LE(BigInt(count + 1), 24);
  end64.writeBigUInt64LE(BigInt(count + 1), 32);
  end64.writeBigUInt64LE(BigInt(directoryBytes), 40);
  end64.writeBigUInt64LE(BigInt(local.length), 48);
  const locator = Buffer.alloc(20);
  locator.writeUInt32LE(0x07064b50, 0);
  locator.writeBigUInt64LE(BigInt(local.length + directoryBytes), 8);
  locator.writeUInt32LE(1, 16);
  const last = Buffer.alloc(22);
  last.writeUInt32LE(0x06054b50, 0);
  last.writeUInt16LE(0xffff, 8);
  last.writeUInt16LE(0xffff, 10);
  last.writeUInt32LE(0xffffffff, 12);
  last.writeUInt32LE(0xffffffff, 16);

  return {
    archive: Buffer.concat([local, filler, own, end64, locator, last]),
    directoryBytes,
  };
}

const by = Authorship.create(
  (UserId.create('user-owner') as { ok: true; value: UserId }).value,
  null,
  Instant.now(),
);

describe('an archive whose central directory lists a million entries', () => {
  it('is imported with what is held of its directory bounded', async () => {
    const { archive, directoryBytes } = crowded(ENTRIES);
    expect(directoryBytes).toBeGreaterThan(50 * MiB);

    const notes: string[] = [];
    const writer = {
      createNotebook: async () => ok({ notebookId: 'NB' }),
      createFolder: async () => ok({ folderId: 'F' }),
      createNote: async (input: { content: string }) => {
        notes.push(input.content);
        return ok({ noteId: 'N' });
      },
      deleteNotebook: async () => ok(undefined),
    } as unknown as NotebookWriter;
    const uploads: UploadStore = {
      presignUpload: async () => '',
      open: async () => archiveInMemory(archive, () => 'v'),
      discardStaged: async () => undefined,
      discard: async () => undefined,
      copyFrom: async () => false,
    };

    const watch = heapWatch();
    const imported = await new ImportNotebook(
      uploads,
      writer,
      notebookDocumentReader,
      SUBSCRIPTION,
    ).execute({ uploadKey: `s/${SUBSCRIPTION}/imports/x.notebook`, name: null, by });
    const growth = watch.stop();

    expect(imported.ok).toBe(true);
    expect(notes).toEqual(['---\nname: Nota\n---\n\n# Nota\n']);

    // Every entry at once, for the record: what holding the directory costs.
    const whole = heapWatch();
    const all = await readDirectory(bufferSource(archive));
    whole.sample();
    const wholeGrowth = whole.stop();
    expect(all).toHaveLength(ENTRIES + 1);

    console.warn(
      `central directory of ${(directoryBytes / MiB).toFixed(0)} MiB, ${ENTRIES} entries: ` +
        `the import grew the heap by ${growth.toFixed(0)} MiB; holding every entry, ` +
        `${wholeGrowth.toFixed(0)} MiB`,
    );
    expect(growth).toBeLessThan(32);
    expect(wholeGrowth).toBeGreaterThan(64);
  }, 180_000);
});
