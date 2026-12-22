/**
 * The document of a `.notebook`, written and read as a stream (#728,
 * RN-PRT-098).
 *
 * What is proved here is that streaming changed nothing of the format: the
 * text written piece by piece is the text the whole document serialized to,
 * byte for byte, and what is read piece by piece is what the whole document
 * parsed to — whatever the size of the chunks the bytes arrive in.
 */

import { notebookDocumentSchema } from '@memorysmithapp/contracts';
import { describe, expect, it } from 'vitest';
import { notebookDocumentReader, notebookDocumentWriter } from '../src/adapters/document-stream.js';
import { scanJson, type JsonEvent } from '../src/adapters/json-stream.js';
import {
  buildNotebookDocument,
  buildStreamedDocument,
  type ExportInput,
} from '../src/domain/NotebookDocumentBuilder.js';
import {
  MalformedDocument,
  type DocumentPiece,
  type DocumentPieceKind,
} from '../src/application/ImportNotebook.js';

async function* chunked(text: string, size: number): AsyncGenerator<Uint8Array> {
  const bytes = Buffer.from(text);
  for (let at = 0; at < bytes.length; at += size) yield bytes.subarray(at, at + size);
}

async function collect<T>(items: AsyncIterable<T>): Promise<T[]> {
  const all: T[] = [];
  for await (const item of items) all.push(item);
  return all;
}

const ULID = (n: number, kind = 'N') => `01JBQ2X${kind}${String(n).padStart(18, '0')}`;

/** A notebook with every part a document carries, its strings in more than ASCII. */
const notebook: ExportInput = {
  notebookName: 'Normas e Legislação',
  notebookDescription: 'Texto normativo — por artigo.',
  guidance: '# Propósito\n\nUma norma por nota. "Aspas" e \\ barras.',
  agentProfiles: [{ name: 'Smith', description: 'O auditor', content: '## Papel\n\nAudita.' }],
  tags: ['direito', 'licitação'],
  folders: [
    {
      folderId: ULID(1, 'F'),
      parentFolderId: null,
      name: 'Normas',
      description: 'Uma norma por nota.',
      position: 'a0',
      noteOrder: 'manual',
      templateContent: '# {{titulo}}\n\n## Vigência',
    },
    {
      folderId: ULID(2, 'F'),
      parentFolderId: ULID(1, 'F'),
      name: '2026 😀',
      description: 'Emitidas neste exercício.',
      position: 'a1',
      noteOrder: 'alphabetical',
      templateContent: null,
    },
  ],
  notes: [3, 1, 2].map((n) => ({
    noteId: ULID(n),
    folderId: ULID(1 + (n % 2), 'F'),
    position: `a${n}`,
    createdAt: '2026-12-01T00:00:00.000Z',
    updatedAt: '2026-12-02T00:00:00.000Z',
    content: `---\nname: Nota ${n}\n---\n\n# Nota ${n} ✓\n\nTexto com "aspas", \\ e \u0001.`,
  })),
  history: {
    entries: [
      {
        eventId: ULID(9, 'E'),
        type: 'NoteCreated',
        subject: 'NOTE',
        subjectId: ULID(1),
        occurredAt: '2026-12-01T00:00:00.000Z',
        authorship: { userId: 'user-owner', agent: null, at: '2026-12-01T00:00:00.000Z' },
        contentRef: { contentId: ULID(7, 'C'), versionId: 'v1', sha256: 'a'.repeat(64), bytes: 9 },
        payload: { notebookId: ULID(8, 'B'), folderId: ULID(1, 'F') },
      },
    ],
    revisions: { [`${ULID(7, 'C')}#v1`]: 'O que era.' },
  },
  tables: [
    {
      name: 'gastos',
      description: 'Gastos do mês.',
      schema: {
        type: 'object',
        properties: { valor: { type: 'number' }, categoria: { type: 'string' } },
      },
      key: [],
      rows: [
        { valor: 10.5, categoria: 'casa' },
        { valor: 2, categoria: 'mercado' },
      ],
    },
    {
      name: 'vazia',
      description: 'Sem linhas.',
      schema: { type: 'object', properties: { a: { type: 'string' } } },
      key: [],
      rows: [],
    },
  ],
} as unknown as ExportInput;

/** What the whole document serialized to, as the export wrote it before #728. */
function wholeText(input: ExportInput): string {
  const document = buildNotebookDocument(input, '2026-12-20T00:00:00.000Z');
  return JSON.stringify(notebookDocumentSchema.parse(document), null, 2);
}

/** The same notebook, its parts read as the export reads them since #728. */
function lazy(input: ExportInput) {
  return {
    ...input,
    notes: input.notes.map(({ content, ...note }) => ({ ...note, read: async () => content })),
    tables: (input.tables ?? []).map(({ rows, ...table }) => ({
      ...table,
      readRows: async () => rows ?? [],
    })),
    history: input.history && {
      entries: input.history.entries,
      revisionsToRead: Object.entries(input.history.revisions).map(([key, body]) => ({
        key,
        read: async () => body,
      })),
    },
  };
}

describe('the document written as a stream', () => {
  it('is the text the whole document serialized to, byte for byte, its notes in the order they are written in', async () => {
    const reported: number[] = [];
    const streamed = buildStreamedDocument(
      lazy(notebook),
      '2026-12-20T00:00:00.000Z',
      null,
      (read) => void reported.push(read),
    );
    const text = (await collect(notebookDocumentWriter.write(streamed))).join('');

    // The one difference a stream makes: the notes are listed by position,
    // which is the order an import writes them in (RN-PRT-098). The text is
    // otherwise the text the whole document was.
    const byPosition = {
      ...notebook,
      notes: [...notebook.notes].sort((a, b) => (a.position < b.position ? -1 : 1)),
    };
    expect(text).toBe(wholeText(byPosition));
    expect(text).not.toBe(wholeText(notebook));
    // Each body read is told, as the export moves its bar (RN-PRT-019).
    expect(reported).toEqual([1, 2, 3]);
  });

  it('refuses a piece the schema does not describe, as the whole document was refused', async () => {
    const broken = { ...notebook, notes: [{ ...notebook.notes[0], noteId: 'not-a-ulid' }] };
    const streamed = buildStreamedDocument(
      lazy(broken as ExportInput),
      '2026-12-20T00:00:00.000Z',
      null,
    );
    await expect(collect(notebookDocumentWriter.write(streamed))).rejects.toThrow();
  });
});

describe('the document read as a stream', () => {
  const EVERY = new Set<DocumentPieceKind>([
    'notebook',
    'folder',
    'note',
    'historyEntry',
    'revision',
    'file',
    'table',
    'row',
    'dashboard',
    'model',
  ]);

  it.each([1, 3, 64, 1 << 20])(
    'hands over what the whole document parsed to, in chunks of %i bytes',
    async (size) => {
      const text = wholeText(notebook);
      const whole = notebookDocumentSchema.parse(JSON.parse(text));
      const pieces = await collect(notebookDocumentReader.read(chunked(text, size), EVERY));
      const of = <K extends DocumentPiece['kind']>(kind: K) =>
        pieces.filter((piece): piece is Extract<DocumentPiece, { kind: K }> => piece.kind === kind);

      expect(of('version').map((piece) => piece.value)).toEqual([whole.documentVersion]);
      expect(of('notebook').map((piece) => piece.value)).toEqual([whole.notebook]);
      expect(of('folder').map((piece) => piece.value)).toEqual(whole.folders);
      expect(of('note').map((piece) => piece.value)).toEqual(whole.notes);
      expect(of('historyEntry').map((piece) => piece.value)).toEqual(whole.history?.entries);
      expect(Object.fromEntries(of('revision').map((piece) => [piece.key, piece.value]))).toEqual(
        whole.history?.revisions,
      );
      expect(of('row').map((piece) => [piece.table, piece.value])).toEqual([
        [0, { valor: 10.5, categoria: 'casa' }],
        [0, { valor: 2, categoria: 'mercado' }],
      ]);
      expect(of('table').map(({ value, rows, index }) => [index, value.name, rows])).toEqual([
        [0, 'gastos', 2],
        [1, 'vazia', 0],
      ]);
      expect(of('tableStart').map((piece) => piece.index)).toEqual([0, 1]);
    },
  );

  it('hands over only the kinds asked for, and says where they end, so a reader stops there', async () => {
    const text = wholeText(notebook);
    let given = 0;
    async function* counted(): AsyncGenerator<Uint8Array> {
      for await (const chunk of chunked(text, 16)) {
        given += chunk.length;
        yield chunk;
      }
    }
    const notes: DocumentPiece[] = [];
    for await (const piece of notebookDocumentReader.read(counted(), new Set(['note']))) {
      if (piece.kind === 'end') break;
      expect(['version', 'note']).toContain(piece.kind);
      notes.push(piece);
    }
    expect(notes.filter((piece) => piece.kind === 'note')).toHaveLength(3);
    // The history and the tables come after the notes, and were not read:
    // nothing past the chunk the notes ended in.
    const bytes = Buffer.from(text);
    expect(given).toBeLessThan(bytes.indexOf('"history"') + 16);
    expect(given).toBeLessThan(bytes.indexOf('"tables"'));
  });

  it.each([
    ['text that is not JSON', '{"documentVersion": '],
    [
      'a document missing its notes',
      JSON.stringify({
        documentVersion: '1.10',
        exportedAt: '2026-12-20T00:00:00.000Z',
        notebook: { name: 'a', description: 'b', guidance: null },
        folders: [],
      }),
    ],
    ['a note the schema refuses', wholeText(notebook).replace(ULID(1), 'not-a-ulid')],
    ['a part of the wrong kind', JSON.stringify({ documentVersion: '1.10', notes: {} })],
    ['a key given twice', '{"documentVersion": "1.10", "documentVersion": "1.9"}'],
  ])('refuses %s as a document that does not match the format', async (_, text) => {
    await expect(
      collect(notebookDocumentReader.read(chunked(text, 7), EVERY)),
    ).rejects.toBeInstanceOf(MalformedDocument);
  });
});

describe('the scanner under the reader', () => {
  const doc = {
    a: 1,
    notes: [
      { id: 'x', body: 'olá "q" \\ \n ✓ 😀' },
      { id: 'y', n: [1, 2, { z: null }], t: true },
    ],
    h: { r: { 'k#1': 'v', 'k\u00e9': 'w' }, e: [] },
    s: -1.5e3,
  };

  it.each([1, 2, 3, 7, 1000])(
    'reads strings and atoms split across chunks of %i bytes',
    async (size) => {
      const text = JSON.stringify(doc, null, 2);
      const events: JsonEvent[] = await collect(
        scanJson(chunked(text, size), (path) =>
          path.length === 0 ||
          (path[0] === 'notes' && path.length === 1) ||
          (path[0] === 'h' && path.length < 3)
            ? 'descend'
            : 'capture',
        ),
      );
      expect(
        events.flatMap((event) =>
          event.type === 'value' ? [[event.path.join('.'), event.value]] : [],
        ),
      ).toEqual([
        ['a', 1],
        ['notes.0', doc.notes[0]],
        ['notes.1', doc.notes[1]],
        ['h.r.k#1', 'v'],
        ['h.r.ké', 'w'],
        ['s', -1.5e3],
      ]);
      expect(
        events.flatMap((event) =>
          event.type === 'value' ? [] : [`${event.type}:${event.path.join('.')}`],
        ),
      ).toEqual([
        'open:',
        'open:notes',
        'close:notes',
        'open:h',
        'open:h.r',
        'close:h.r',
        'open:h.e',
        'close:h.e',
        'close:h',
        'close:',
      ]);
    },
  );

  it.each([
    '{"a":}',
    '{"a":1,}',
    '{"a":1}x',
    '{"a":tru}',
    '[1 2]',
    '{"a":1',
    '"x"',
    '{"a":1,"a":2}',
  ])('refuses %s', async (bad) => {
    await expect(
      collect(scanJson(chunked(bad, 2), (path) => (path.length === 0 ? 'descend' : 'capture'))),
    ).rejects.toThrow();
  });
});
