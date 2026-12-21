/**
 * The archive goes to the store and comes back from it as a stream (#481,
 * RN-PRT-093), asserted on what the store is sent.
 *
 * The store here is a fake of the S3 client: it answers the commands the
 * adapters send and records each one, which is what lets a case say that an
 * export of a file of half a gigabyte went in parts of 8 MiB, each sent while
 * the file was still being read, and that an import staged a file entry by a
 * copy inside the store, reading none of its bytes.
 */

import {
  AbortMultipartUploadCommand,
  CompleteMultipartUploadCommand,
  CreateMultipartUploadCommand,
  DeleteObjectCommand,
  GetObjectCommand,
  HeadObjectCommand,
  PutObjectCommand,
  UploadPartCommand,
  UploadPartCopyCommand,
  type S3Client,
} from '@aws-sdk/client-s3';
import { createHash } from 'node:crypto';
import { Readable } from 'node:stream';
import { describe, expect, it } from 'vitest';
import { ExportNotebook, type ExportSource } from '../src/application/ExportNotebook.js';
import {
  ARCHIVE_PART_BYTES,
  MAX_STAGED_ENTRY_BYTES,
  S3ArchiveStore,
  S3UploadStore,
} from '../src/adapters/s3.js';
import { MAX_TEXT_ENTRY_BYTES, createZip, readZip, zipStream } from '../src/adapters/zip.js';
import { Instant } from '@memorysmithapp/kernel';
import type { ExportInput } from '../src/domain/NotebookDocumentBuilder.js';

const BUCKET = 'content-bucket';
const MiB = 1024 * 1024;

interface Sent {
  readonly command: string;
  readonly input: Record<string, unknown>;
  /** How many bytes of the file the source had given when this was sent. */
  readonly read: number;
  readonly bodyBytes: number;
}

/**
 * A bucket in memory behind the S3 client's `send`. `keep: false` records the
 * size and hash of what is written and keeps no byte of it, for a case that
 * writes more than a test should hold.
 */
class FakeS3 {
  readonly objects = new Map<string, { bytes: Buffer; versionId: string }>();
  readonly sent: Sent[] = [];
  private readonly multiparts = new Map<string, { key: string; parts: Map<number, Buffer> }>();
  private sequence = 0;
  /** Each multipart upload's running size and hash, when nothing is kept. */
  readonly written = new Map<string, { bytes: number; hash: ReturnType<typeof createHash> }>();

  constructor(
    private readonly keep: boolean,
    private readonly progress: () => number = () => 0,
  ) {}

  get client(): S3Client {
    return this as unknown as S3Client;
  }

  async send(command: unknown): Promise<unknown> {
    const input = (command as { input: Record<string, unknown> }).input;
    const body = input['Body'];
    // What was sent, without the bytes of a body, which the fake never keeps
    // from being collected once it is handled.
    const { Body: _body, ...recorded } = input;
    this.sent.push({
      command: (command as object).constructor.name,
      input: recorded,
      read: this.progress(),
      bodyBytes: Buffer.isBuffer(body) ? body.length : 0,
    });
    const key = String(input['Key']);

    if (command instanceof HeadObjectCommand) {
      const found = this.objects.get(key);
      if (!found) throw Object.assign(new Error('NotFound'), { name: 'NotFound' });
      return { ContentLength: found.bytes.length, VersionId: found.versionId };
    }
    if (command instanceof GetObjectCommand) {
      const found = this.objects.get(key);
      if (!found) throw Object.assign(new Error('NoSuchKey'), { name: 'NoSuchKey' });
      const range = /^bytes=(\d+)-(\d+)$/.exec(String(input['Range'] ?? ''));
      const bytes = range
        ? found.bytes.subarray(Number(range[1]), Number(range[2]) + 1)
        : found.bytes;
      const stream = Readable.from([bytes]);
      return {
        Body: Object.assign(stream, { transformToByteArray: async () => new Uint8Array(bytes) }),
      };
    }
    if (command instanceof PutObjectCommand) {
      const versionId = `v${++this.sequence}`;
      this.objects.set(key, { bytes: Buffer.from(body as Buffer), versionId });
      return { VersionId: versionId };
    }
    if (command instanceof CreateMultipartUploadCommand) {
      const uploadId = `mp${++this.sequence}`;
      this.multiparts.set(uploadId, { key, parts: new Map() });
      this.written.set(uploadId, { bytes: 0, hash: createHash('sha256') });
      return { UploadId: uploadId };
    }
    if (command instanceof UploadPartCommand) {
      const upload = this.multiparts.get(String(input['UploadId']));
      if (!upload) throw new Error('NoSuchUpload');
      const bytes = body as Buffer;
      const tally = this.written.get(String(input['UploadId']));
      if (tally) {
        tally.bytes += bytes.length;
        tally.hash.update(bytes);
      }
      if (this.keep) upload.parts.set(Number(input['PartNumber']), Buffer.from(bytes));
      return { ETag: `"etag-${String(input['PartNumber'])}"`, ChecksumCRC32: 'AAAAAA==' };
    }
    if (command instanceof UploadPartCopyCommand) {
      const upload = this.multiparts.get(String(input['UploadId']));
      if (!upload) throw new Error('NoSuchUpload');
      const source = decodeURIComponent(
        String(input['CopySource'])
          .split('?')[0]
          ?.slice(BUCKET.length + 1) ?? '',
      );
      const range = /^bytes=(\d+)-(\d+)$/.exec(String(input['CopySourceRange']));
      const found = this.objects.get(source);
      if (!found || !range) throw new Error('NoSuchKey');
      upload.parts.set(
        Number(input['PartNumber']),
        Buffer.from(found.bytes.subarray(Number(range[1]), Number(range[2]) + 1)),
      );
      return { CopyPartResult: { ETag: `"copy-${String(input['PartNumber'])}"` } };
    }
    if (command instanceof CompleteMultipartUploadCommand) {
      const upload = this.multiparts.get(String(input['UploadId']));
      if (!upload) throw new Error('NoSuchUpload');
      const versionId = `v${++this.sequence}`;
      const ordered = [...upload.parts.entries()].sort(([a], [b]) => a - b);
      this.objects.set(key, {
        bytes: Buffer.concat(ordered.map(([, part]) => part)),
        versionId,
      });
      this.multiparts.delete(String(input['UploadId']));
      return { VersionId: versionId };
    }
    if (command instanceof AbortMultipartUploadCommand) {
      this.multiparts.delete(String(input['UploadId']));
      return {};
    }
    if (command instanceof DeleteObjectCommand) {
      const found = this.objects.get(key);
      if (found && found.versionId === input['VersionId']) this.objects.delete(key);
      return {};
    }
    throw new Error(`The fake store does not answer ${(command as object).constructor.name}`);
  }

  named(command: string): Sent[] {
    return this.sent.filter((each) => each.command === command);
  }

  get openMultiparts(): number {
    return this.multiparts.size;
  }
}

/** A notebook of one file, whose bytes a generator gives in chunks as they are asked for. */
function notebookOf(file: {
  size: number;
  chunk: Buffer;
  counted: { read: number; opened: number };
}): ExportSource {
  const input: ExportInput = {
    notebookName: 'Acervo',
    notebookDescription: 'Um vídeo.',
    guidance: null,
    folders: [],
    notes: [],
    files: [
      {
        name: 'aula.mp4',
        description: 'A aula inteira.',
        mimeType: 'video/mp4',
        tags: [],
        path: '/',
        size: file.size,
        sha256: 'a'.repeat(64),
        read: async () => {
          file.counted.opened += 1;
          return (async function* () {
            for (let given = 0; given < file.size; given += file.chunk.length) {
              const piece = file.chunk.subarray(0, Math.min(file.chunk.length, file.size - given));
              file.counted.read += piece.length;
              yield piece;
            }
          })();
        },
      },
    ],
  };
  return { load: async () => input };
}

const serialize = (document: unknown) => ({
  entry: 'notebook.json',
  content: JSON.stringify(document),
});

describe('an export of a large file', () => {
  it('goes to the store in parts of 8 MiB, each sent while the file is still being read', async () => {
    // Half a gigabyte and a little more, as a stream: one chunk of 256 KiB
    // given again and again, so the test holds no file at all.
    const size = 520 * MiB + 12_345;
    const counted = { read: 0, opened: 0 };
    const s3 = new FakeS3(false, () => counted.read);
    const exporter = new ExportNotebook(
      notebookOf({ size, chunk: Buffer.alloc(256 * 1024, 7), counted }),
      new S3ArchiveStore(s3.client, BUCKET),
      zipStream,
      'SUB',
      serialize,
    );

    const result = await exporter.execute({ notebookId: 'n', now: Instant.now() });

    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(counted).toEqual({ read: size, opened: 1 });
    // Never one PUT of the whole: a multipart upload, opened once, completed once.
    expect(s3.named('PutObjectCommand')).toEqual([]);
    expect(s3.named('CreateMultipartUploadCommand')).toHaveLength(1);
    expect(s3.named('CompleteMultipartUploadCommand')).toHaveLength(1);
    expect(s3.openMultiparts).toBe(0);

    const parts = s3.named('UploadPartCommand');
    // Every part but the last is at least 8 MiB and never much more: what
    // the worker holds of the archive at once is one part.
    for (const part of parts.slice(0, -1)) {
      expect(part.bodyBytes).toBeGreaterThanOrEqual(ARCHIVE_PART_BYTES);
      expect(part.bodyBytes).toBeLessThan(ARCHIVE_PART_BYTES + 256 * 1024);
    }
    expect(parts.length).toBeGreaterThanOrEqual(
      Math.floor(size / (ARCHIVE_PART_BYTES + 256 * 1024)),
    );
    // Each part was sent before the file was read past it: the bytes went
    // into the archive as they arrived, and were never gathered first.
    let sent = 0;
    for (const part of parts) {
      sent += part.bodyBytes;
      expect(part.read).toBeLessThanOrEqual(sent);
      expect(part.read).toBeGreaterThan(sent - 2 * ARCHIVE_PART_BYTES);
    }
    // What the archive holds is what was sent, and the stored record says so.
    expect(result.value.bytes).toBe(sent);
    expect(result.value.bytes).toBeGreaterThan(size);
  });

  it('is one PUT when the whole archive is smaller than a part', async () => {
    const counted = { read: 0, opened: 0 };
    const s3 = new FakeS3(true, () => counted.read);
    const result = await new ExportNotebook(
      notebookOf({ size: 100_000, chunk: Buffer.alloc(64 * 1024, 1), counted }),
      new S3ArchiveStore(s3.client, BUCKET),
      zipStream,
      'SUB',
      serialize,
    ).execute({ notebookId: 'n', now: Instant.now() });

    expect(result.ok).toBe(true);
    expect(s3.named('CreateMultipartUploadCommand')).toEqual([]);
    expect(s3.named('PutObjectCommand')).toHaveLength(1);
  });

  it('leaves no multipart upload behind when the file ends short of its size', async () => {
    // A store that answered fewer bytes than the file declares: the archive
    // would lie about the entry, so it is not finished, and nothing is billed.
    const counted = { read: 0, opened: 0 };
    const s3 = new FakeS3(false, () => counted.read);
    const source = notebookOf({ size: 30 * MiB, chunk: Buffer.alloc(256 * 1024, 2), counted });
    const loaded = await source.load('n');
    const short: ExportSource = {
      load: async () =>
        loaded && {
          ...loaded,
          files: (loaded.files ?? []).map((file) => ({ ...file, size: file.size + 1 })),
        },
    };

    await expect(
      new ExportNotebook(
        short,
        new S3ArchiveStore(s3.client, BUCKET),
        zipStream,
        'SUB',
        serialize,
      ).execute({ notebookId: 'n', now: Instant.now() }),
    ).rejects.toThrow(/declared/);
    expect(s3.named('AbortMultipartUploadCommand')).toHaveLength(1);
    expect(s3.named('CompleteMultipartUploadCommand')).toEqual([]);
    expect(s3.openMultiparts).toBe(0);
  });
});

describe('the copy of a model an import reads (#729)', () => {
  const UPLOAD = 's/SUB/imports/01JBQ2X00000000000000000M1.notebook';

  async function written(size: number, modelCopyAt?: string): Promise<FakeS3> {
    const counted = { read: 0, opened: 0 };
    const s3 = new FakeS3(false, () => counted.read);
    const result = await new ExportNotebook(
      notebookOf({ size, chunk: Buffer.alloc(256 * 1024, 3), counted }),
      new S3ArchiveStore(s3.client, BUCKET),
      zipStream,
      'SUB',
      serialize,
    ).execute({ notebookId: 'n', now: Instant.now(), modelCopyAt });
    expect(result.ok).toBe(true);
    return s3;
  }

  it('wears the lifecycle tag when it is one PUT, so the revision its import deletes expires', async () => {
    const s3 = await written(100_000, UPLOAD);

    const [put] = s3.named('PutObjectCommand');
    expect(put?.input['Key']).toBe(UPLOAD);
    expect(put?.input['Tagging']).toBe('lifecycle=export');
  });

  it('wears it when it goes in parts too', async () => {
    const s3 = await written(20 * MiB, UPLOAD);

    const [opened] = s3.named('CreateMultipartUploadCommand');
    expect(opened?.input['Key']).toBe(UPLOAD);
    expect(opened?.input['Tagging']).toBe('lifecycle=export');
  });

  it('leaves a kept export untagged, which no rule of the bucket may expire', async () => {
    const small = await written(100_000);
    const large = await written(20 * MiB);

    expect(small.named('PutObjectCommand')[0]?.input['Tagging']).toBeUndefined();
    expect(large.named('CreateMultipartUploadCommand')[0]?.input['Tagging']).toBeUndefined();
  });
});
/** The names an archive's central directory lists, read as the import reads them. */
async function namesOf(archive: { names(): AsyncIterable<string> }): Promise<string[]> {
  const names: string[] = [];
  for await (const name of archive.names()) names.push(name);
  return names;
}

describe('an import of a 1.6 archive from the store', () => {
  /** A file of `size` bytes, different at every offset, so a range off by one is seen. */
  function bytesOf(size: number): Buffer {
    const bytes = Buffer.alloc(size);
    for (let at = 0; at + 4 <= size; at += 4) bytes.writeUInt32LE(at >>> 0, at);
    return bytes;
  }
  const sha256 = (bytes: Uint8Array) => createHash('sha256').update(bytes).digest('hex');

  async function archived(files: Array<{ path: string; bytes: Buffer }>): Promise<Buffer> {
    const chunks: Buffer[] = [];
    for await (const chunk of zipStream(
      [
        { path: 'notebook.json', content: JSON.stringify({ documentVersion: '1.6' }) },
        ...files.map((file) => ({
          path: file.path,
          size: file.bytes.length,
          open: async () =>
            (async function* () {
              for (let at = 0; at < file.bytes.length; at += 1 * MiB) {
                yield file.bytes.subarray(at, at + MiB);
              }
            })(),
        })),
      ],
      new Date(),
    )) {
      chunks.push(chunk);
    }
    return Buffer.concat(chunks);
  }

  it('reads the directory and the document by range, and copies a large entry inside the store', async () => {
    const large = bytesOf(20 * MiB + 3);
    const small = bytesOf(70_001);
    const s3 = new FakeS3(true);
    const archive = await archived([
      { path: 'files/1/aula.mp4', bytes: large },
      { path: 'files/2/capa.png', bytes: small },
    ]);
    s3.objects.set('s/SUB/imports/U.notebook', { bytes: archive, versionId: 'v-upload' });

    const opened = await new S3UploadStore(s3.client, BUCKET).open('s/SUB/imports/U.notebook');
    if (!opened || opened === 'not-an-archive') throw new Error('the archive did not open');
    expect(await namesOf(opened)).toEqual([
      'notebook.json',
      'files/1/aula.mp4',
      'files/2/capa.png',
    ]);
    expect(JSON.parse(await opened.text('notebook.json'))).toEqual({ documentVersion: '1.6' });

    const stagedLarge = await opened.stage('files/1/aula.mp4', 's/SUB/uploads/U/entries/1');
    const stagedSmall = await opened.stage('files/2/capa.png', 's/SUB/uploads/U/entries/2');

    // Each staged object is the file, byte for byte.
    expect(stagedLarge?.size).toBe(large.length);
    expect(sha256(s3.objects.get('s/SUB/uploads/U/entries/1')?.bytes ?? Buffer.alloc(0))).toBe(
      sha256(large),
    );
    expect(sha256(s3.objects.get('s/SUB/uploads/U/entries/2')?.bytes ?? Buffer.alloc(0))).toBe(
      sha256(small),
    );
    // The large one by a copy of its range inside the store, of the revision
    // the directory was read from; the small one in one PUT.
    const copies = s3.named('UploadPartCopyCommand');
    expect(copies).toHaveLength(1);
    expect(copies[0]?.input['CopySource']).toBe(
      `${BUCKET}/s/SUB/imports/U.notebook?versionId=v-upload`,
    );
    expect(s3.named('PutObjectCommand')).toHaveLength(1);
    // What the function read of the archive is its tail, its directory, the
    // headers of the entries, the document and the small file: never the large one.
    const read = s3
      .named('GetObjectCommand')
      .map((get) => /^bytes=(\d+)-(\d+)$/.exec(String(get.input['Range'])))
      .reduce((total, range) => total + (range ? Number(range[2]) - Number(range[1]) + 1 : 0), 0);
    expect(read).toBeLessThan(large.length / 50);

    // What was staged is destroyed by its revision.
    const store = new S3UploadStore(s3.client, BUCKET);
    if (stagedLarge) await store.discardStaged(stagedLarge);
    if (stagedSmall) await store.discardStaged(stagedSmall);
    expect(s3.objects.has('s/SUB/uploads/U/entries/1')).toBe(false);
    expect(s3.objects.has('s/SUB/uploads/U/entries/2')).toBe(false);
  });

  it('answers what is not a zip, and what is not there, apart', async () => {
    const s3 = new FakeS3(true);
    s3.objects.set('s/SUB/imports/X.notebook', {
      bytes: Buffer.from('not a zip at all, just some text'),
      versionId: 'v1',
    });
    const store = new S3UploadStore(s3.client, BUCKET);

    expect(await store.open('s/SUB/imports/X.notebook')).toBe('not-an-archive');
    expect(await store.open('s/SUB/imports/missing.notebook')).toBeNull();
  });

  it('opens an archive of 1.5, one deflated document, as it always did', async () => {
    const s3 = new FakeS3(true);
    const document = { documentVersion: '1.5', files: [{ name: 'a', bytes: 'AAEC' }] };
    s3.objects.set('s/SUB/imports/O.notebook', {
      bytes: createZip([{ path: 'notebook.json', content: JSON.stringify(document) }], new Date()),
      versionId: 'v1',
    });

    const opened = await new S3UploadStore(s3.client, BUCKET).open('s/SUB/imports/O.notebook');
    if (!opened || opened === 'not-an-archive') throw new Error('the archive did not open');
    expect(await namesOf(opened)).toEqual(['notebook.json']);
    expect(JSON.parse(await opened.text('notebook.json'))).toEqual(document);
  });
});

describe('an archive whose entries unpack past what they may', () => {
  /** Fifty mebibytes of zeros, which deflate to about fifty kibibytes. */
  const zeros = (): string => '\0'.repeat(50 * MiB);

  /**
   * The archive with the size its central directory and local header declare
   * for `name` replaced: the directory is what the import trusts, and an
   * archive may say anything in it.
   */
  function declaring(archive: Buffer, name: string, size: number): Buffer {
    const patched = Buffer.from(archive);
    for (let at = 0; at + 46 <= patched.length; at++) {
      if (patched.readUInt32LE(at) !== 0x02014b50) continue;
      const nameLength = patched.readUInt16LE(at + 28);
      if (patched.subarray(at + 46, at + 46 + nameLength).toString('utf8') !== name) continue;
      patched.writeUInt32LE(size, at + 24);
      patched.writeUInt32LE(size, patched.readUInt32LE(at + 42) + 22);
      return patched;
    }
    throw new Error(`no entry ${name}`);
  }

  async function opened(archive: Buffer, s3 = new FakeS3(true)) {
    s3.objects.set('s/SUB/imports/B.notebook', { bytes: archive, versionId: 'v-upload' });
    const found = await new S3UploadStore(s3.client, BUCKET).open('s/SUB/imports/B.notebook');
    if (!found || found === 'not-an-archive') throw new Error('the archive did not open');
    return found;
  }

  it('refuses a document that inflates past the size its directory declares, without inflating it', async () => {
    const archive = declaring(
      createZip([{ path: 'notebook.json', content: zeros() }], new Date()),
      'notebook.json',
      1024,
    );
    expect(archive.length).toBeLessThan(MiB);

    const document = await opened(archive);
    await expect(document.text('notebook.json')).rejects.toThrow(/past the size it declares/);
    expect(() => readZip(archive)).toThrow(/past the size it declares/);
  });

  it('refuses a document that declares more than a text holds, before reading it', async () => {
    const s3 = new FakeS3(true);
    const archive = declaring(
      createZip([{ path: 'notebook.json', content: '{}' }], new Date()),
      'notebook.json',
      MAX_TEXT_ENTRY_BYTES + 1,
    );
    const document = await opened(archive, s3);
    const reads = s3.named('GetObjectCommand').length;

    await expect(document.text('notebook.json')).rejects.toThrow(/larger than a text/);
    expect(s3.named('GetObjectCommand')).toHaveLength(reads);
  });

  it('stops a file entry at the size its directory declares, and leaves nothing staged', async () => {
    const s3 = new FakeS3(true);
    const declared = 20 * MiB;
    const archive = declaring(
      createZip(
        [
          { path: 'notebook.json', content: '{}' },
          { path: 'files/1/zeros.bin', content: zeros() },
        ],
        new Date(),
      ),
      'files/1/zeros.bin',
      declared,
    );
    const entries = await opened(archive, s3);

    expect(await entries.stage('files/1/zeros.bin', 's/SUB/uploads/B/entries/1')).toBeNull();
    expect(s3.objects.has('s/SUB/uploads/B/entries/1')).toBe(false);
    expect(s3.openMultiparts).toBe(0);
    expect(s3.named('CompleteMultipartUploadCommand')).toEqual([]);
    // What reached the stage is never more than what the entry declared.
    const sent = s3.named('UploadPartCommand').reduce((total, part) => total + part.bodyBytes, 0);
    expect(sent).toBeLessThanOrEqual(declared);
  });

  it('refuses a file entry that declares more than a plan can keep, before writing a byte', async () => {
    const s3 = new FakeS3(true);
    const archive = declaring(
      createZip(
        [
          { path: 'notebook.json', content: '{}' },
          { path: 'files/1/zeros.bin', content: '\0'.repeat(1024) },
        ],
        new Date(),
      ),
      'files/1/zeros.bin',
      MAX_STAGED_ENTRY_BYTES + 1,
    );
    const entries = await opened(archive, s3);

    expect(await entries.stage('files/1/zeros.bin', 's/SUB/uploads/B/entries/1')).toBeNull();
    expect(s3.named('PutObjectCommand')).toEqual([]);
    expect(s3.named('CreateMultipartUploadCommand')).toEqual([]);
  });

  it('still stages a deflated file entry whole when it is what it declares', async () => {
    const s3 = new FakeS3(true);
    const content = 'linha\n'.repeat(3 * 1024 * 1024);
    const entries = await opened(
      createZip(
        [
          { path: 'notebook.json', content: '{}' },
          { path: 'files/1/linhas.txt', content },
        ],
        new Date(),
      ),
      s3,
    );

    const staged = await entries.stage('files/1/linhas.txt', 's/SUB/uploads/B/entries/1');
    expect(staged?.size).toBe(content.length);
    expect(s3.objects.get('s/SUB/uploads/B/entries/1')?.bytes.toString('utf8')).toBe(content);
  });
});

/**
 * The document read from the store as a stream (#728, RN-PRT-098): one
 * ranged read of its entry, inflated as it arrives, never past the size the
 * directory declares (RN-PRT-093), and read again from its start each time.
 */
describe('the document of an upload read as a stream', () => {
  async function collected(chunks: AsyncIterable<Uint8Array>): Promise<string> {
    const all: Buffer[] = [];
    for await (const chunk of chunks) all.push(Buffer.from(chunk));
    return Buffer.concat(all).toString('utf8');
  }

  async function opened(archive: Buffer, s3: FakeS3) {
    s3.objects.set('s/SUB/imports/S.notebook', { bytes: archive, versionId: 'v-upload' });
    const found = await new S3UploadStore(s3.client, BUCKET).open('s/SUB/imports/S.notebook');
    if (!found || found === 'not-an-archive') throw new Error('the archive did not open');
    return found;
  }

  it('is the text of the entry, by one read of its range, as many times as it is asked', async () => {
    const s3 = new FakeS3(true);
    const content = JSON.stringify({ documentVersion: '1.10', body: 'olá ✓ '.repeat(100_000) });
    const archive = createZip([{ path: 'notebook.json', content }], new Date());
    const upload = await opened(archive, s3);
    const before = s3.named('GetObjectCommand').length;

    expect(await collected(upload.stream('notebook.json'))).toBe(content);
    expect(await collected(upload.stream('notebook.json'))).toBe(content);
    // Its local header once, then one ranged read of its bytes each time,
    // and none of it the whole archive.
    const reads = s3.named('GetObjectCommand').slice(before);
    expect(reads).toHaveLength(3);
    for (const read of reads) expect(String(read.input['Range'])).toMatch(/^bytes=\d+-\d+$/);
    expect(reads[1]?.input['Range']).toBe(reads[2]?.input['Range']);
  });

  it('stops a document that inflates past the size its directory declares', async () => {
    const s3 = new FakeS3(true);
    const archive = createZip(
      [{ path: 'notebook.json', content: '\0'.repeat(8 * MiB) }],
      new Date(),
    );
    // The directory and the local header say 1 KiB.
    for (let at = 0; at + 46 <= archive.length; at++) {
      if (archive.readUInt32LE(at) !== 0x02014b50) continue;
      archive.writeUInt32LE(1024, at + 24);
      archive.writeUInt32LE(1024, archive.readUInt32LE(at + 42) + 22);
      break;
    }
    const upload = await opened(archive, s3);
    await expect(collected(upload.stream('notebook.json'))).rejects.toThrow(
      /past the size it declares/,
    );
  });
});
