/**
 * The `.notebook` document written and read as a stream of its pieces (#728).
 *
 * It used to be one string each way: serialized whole after it was built
 * whole, and inflated whole, decoded whole and parsed at once on the way in.
 * The worker held it several times over at its peak, and its memory, not the
 * product, was what bounded how large a notebook could travel.
 *
 * **The format does not change** (RN-PRT-011). What is written is the text
 * `JSON.stringify(document, null, 2)` writes, byte for byte: each piece is
 * stringified on its own and indented to the depth it sits at, which is the
 * same thing, since a JSON string never holds a raw line break. And each piece
 * is validated against the published schema of its part before it is written,
 * so the export still writes nothing the schema does not describe.
 *
 * On the way in, each piece is validated against that same schema as it
 * arrives, and handed over alone. A part the schema says is required and the
 * document lacks, a part of the wrong kind, a key said twice where the pieces
 * are read apart, and anything that is not JSON are all one answer: the
 * document does not match the format (RN-PRT-014).
 */

import {
  documentDashboardSchema,
  documentFileSchema,
  documentFolderSchema,
  documentHistoryEntrySchema,
  documentHistorySchema,
  documentModelSchema,
  documentModelVersionSchema,
  documentNoteSchema,
  documentTableSchema,
  NOTEBOOK_DOCUMENT_ENTRY,
  notebookDocumentSchema,
} from '@memorysmithapp/contracts';
import type { DocumentWriter } from '../application/ExportNotebook.js';
import {
  MalformedDocument,
  type DocumentPiece,
  type DocumentPieceKind,
  type DocumentReader,
} from '../application/ImportNotebook.js';
import type {
  DocumentRow,
  DocumentTable,
  NotebookDocument,
  StreamedDocument,
} from '../domain/NotebookDocumentBuilder.js';
import { MalformedJson, scanJson, type Decision, type Path } from './json-stream.js';

/** The most rows a table of a document carries, as the schema says it. */
const MAX_ROWS = 10_000;

const tableHeaderSchema = documentTableSchema.omit({ rows: true });
const rowSchema = documentTableSchema.shape.rows.unwrap().element;
const modelHeaderSchema = documentModelSchema.omit({ versions: true });

/** A piece as `JSON.stringify(…, null, 2)` writes it at `indent`. */
function piece(value: unknown, indent: string): string {
  return JSON.stringify(value, null, 2).replace(/\n/g, `\n${indent}`);
}

/** The pieces of an array whose elements arrive one at a time, at `depth`. */
async function* streamedArray<T>(
  elements: AsyncIterable<T>,
  depth: number,
  each: (element: T) => unknown,
): AsyncGenerator<string> {
  const indent = '  '.repeat(depth + 1);
  let first = true;
  for await (const element of elements) {
    yield `${first ? '[\n' : ',\n'}${indent}${piece(each(element), indent)}`;
    first = false;
  }
  yield first ? '[]' : `\n${'  '.repeat(depth)}]`;
}

/** The validated value of a part, or the refusal of an export that would write something else. */
function valid<T>(schema: { parse(value: unknown): T }, value: unknown): T {
  return schema.parse(value);
}

/**
 * The text of the document, piece by piece. Its parts are written in the
 * order the schema declares them, as the whole document was.
 */
export async function* writeNotebookDocument(document: StreamedDocument): AsyncGenerator<string> {
  const shape = notebookDocumentSchema.shape;
  const fields: Array<[string, () => AsyncIterable<string> | string]> = [
    ['documentVersion', () => piece(valid(shape.documentVersion, document.documentVersion), '  ')],
    ['exportedAt', () => piece(valid(shape.exportedAt, document.exportedAt), '  ')],
    ['notebook', () => piece(valid(shape.notebook, document.notebook), '  ')],
    ['folders', () => piece(valid(shape.folders, document.folders), '  ')],
    ['notes', () => streamedArray(document.notes, 1, (note) => valid(documentNoteSchema, note))],
  ];
  const history = document.history;
  if (history) {
    fields.push([
      'history',
      async function* () {
        yield '{\n    "entries": ';
        yield piece(
          history.entries.map((entry) => valid(documentHistoryEntrySchema, entry)),
          '    ',
        );
        yield ',\n    "revisions": ';
        let first = true;
        for await (const [key, body] of history.revisions) {
          valid(documentHistorySchema.shape.revisions, { [key]: body });
          yield `${first ? '{\n' : ',\n'}      ${JSON.stringify(key)}: ${JSON.stringify(body)}`;
          first = false;
        }
        yield first ? '{}' : '\n    }';
        yield '\n  }';
      },
    ]);
  }
  if (document.files) {
    fields.push(['files', () => piece(valid(shape.files.unwrap(), document.files), '  ')]);
  }
  const tables = document.tables;
  if (tables) {
    fields.push([
      'tables',
      async function* () {
        if (tables.length === 0) {
          yield '[]';
          return;
        }
        yield '[\n';
        for (const [index, { table, rows }] of tables.entries()) {
          const header = valid(tableHeaderSchema, table);
          const lines = Object.entries(header).map(
            ([key, value]) => `      ${JSON.stringify(key)}: ${piece(value, '      ')}`,
          );
          yield `${index === 0 ? '' : ',\n'}    {\n${lines.join(',\n')}`;
          if (rows) {
            let count = 0;
            yield ',\n      "rows": ';
            yield* streamedArray(rows, 3, (row: DocumentRow) => {
              count += 1;
              if (count > MAX_ROWS) {
                throw new Error(`The table "${header.name}" carries more than ${MAX_ROWS} rows`);
              }
              return valid(rowSchema, row);
            });
          }
          yield '\n    }';
        }
        yield '\n  ]';
      },
    ]);
  }
  if (document.dashboards) {
    fields.push([
      'dashboards',
      () => piece(valid(shape.dashboards.unwrap(), document.dashboards), '  '),
    ]);
  }
  if (document.model) {
    fields.push(['model', () => piece(valid(shape.model.unwrap(), document.model), '  ')]);
  }

  yield '{\n';
  for (const [index, [key, write]] of fields.entries()) {
    yield `${index === 0 ? '' : ',\n'}  ${JSON.stringify(key)}: `;
    const written = write();
    if (typeof written === 'string') yield written;
    else yield* written;
  }
  yield '\n}';
}

/** The writer of the document an export writes as the entry of its archive. */
export const notebookDocumentWriter: DocumentWriter = {
  entry: NOTEBOOK_DOCUMENT_ENTRY,
  write: writeNotebookDocument,
};

/** The parts of the document a piece of each kind is found in, and the kinds they hold. */
const SECTION_OF: Readonly<Record<string, DocumentPieceKind>> = {
  folders: 'folder',
  notes: 'note',
  files: 'file',
  tables: 'table',
  dashboards: 'dashboard',
};

const TABLE_HEADER_KEYS: ReadonlySet<string> = new Set(['name', 'description', 'schema', 'key']);
const MODEL_HEADER_KEYS: ReadonlySet<string> = new Set([
  'objective',
  'description',
  'audience',
  'parameters',
  'basedOn',
]);
const REQUIRED: readonly string[] = [
  'documentVersion',
  'exportedAt',
  'notebook',
  'folders',
  'notes',
];

/** What a piece the schema refuses, or a text that is not JSON, is answered as. */
function malformed(error: unknown): MalformedDocument {
  return error instanceof MalformedDocument
    ? error
    : new MalformedDocument('That notebook document does not match the format', { cause: error });
}

function check<T>(
  schema: { safeParse(value: unknown): { success: boolean; data?: T } },
  value: unknown,
): T {
  const parsed = schema.safeParse(value);
  if (!parsed.success)
    throw new MalformedDocument('That notebook document does not match the format');
  return parsed.data as T;
}

/**
 * The pieces of the document, as its chunks arrive, of the kinds asked for.
 * The version is always said, wherever it sits; everything not asked for is
 * scanned past and never held.
 */
export async function* readNotebookDocument(
  chunks: AsyncIterable<Uint8Array>,
  wanted: ReadonlySet<DocumentPieceKind>,
): AsyncGenerator<DocumentPiece> {
  const wants = (kind: DocumentPieceKind): boolean => wanted.has(kind);
  const seen = new Set<string>();
  const decide = (path: Path): Decision => {
    const [top, second, third, fourth] = path;
    if (path.length === 0) return 'descend';
    if (path.length === 1) {
      seen.add(top as string);
      if (top === 'documentVersion' || top === 'exportedAt') return 'capture';
      if (top === 'notebook') return wants('notebook') ? 'capture' : 'skip';
      if (top === 'history') return wants('historyEntry') || wants('revision') ? 'descend' : 'skip';
      if (top === 'model') return wants('model') ? 'descend' : 'skip';
      if (top === 'tables') return wants('table') || wants('row') ? 'descend' : 'skip';
      const kind = SECTION_OF[top as string];
      return kind && wants(kind) ? 'descend' : 'skip';
    }
    if (top === 'history') {
      if (path.length === 2) {
        if (second === 'entries') return wants('historyEntry') ? 'descend' : 'skip';
        if (second === 'revisions') return wants('revision') ? 'descend' : 'skip';
        return 'skip';
      }
      return 'capture';
    }
    if (top === 'model') {
      if (path.length === 2) {
        if (second === 'versions') return 'descend';
        return MODEL_HEADER_KEYS.has(second as string) ? 'capture' : 'skip';
      }
      return 'capture';
    }
    if (top === 'tables') {
      if (path.length === 2) return 'descend';
      if (path.length === 3) {
        // Always looked into, so a table says whether it carries rows at all.
        if (third === 'rows') return 'descend';
        // The header is read whenever rows are, so a row always has its table.
        return TABLE_HEADER_KEYS.has(third as string) ? 'capture' : 'skip';
      }
      return third === 'rows' && fourth !== undefined && wants('row') ? 'capture' : 'skip';
    }
    return 'capture';
  };

  /** The table being read: its header as its keys arrive, and how many rows it carried. */
  let table: {
    index: number;
    header: Record<string, unknown>;
    rows: number;
    hasRows: boolean;
  } | null = null;
  let model: Record<string, unknown> | null = null;

  try {
    for await (const event of scanJson(chunks, decide)) {
      const { path } = event;
      const [top, second, third] = path;
      if (event.type === 'open') {
        if (path.length === 0) {
          if (event.kind !== 'object') throw new MalformedDocument('A document is an object');
          continue;
        }
        if (path.length === 1) {
          const array = top !== 'history' && top !== 'model';
          if ((event.kind === 'array') !== array) {
            throw new MalformedDocument(`The ${String(top)} of a document is not of its kind`);
          }
          if (top === 'model') model = {};
          continue;
        }
        if (top === 'tables' && path.length === 2) {
          if (event.kind !== 'object') throw new MalformedDocument('A table is an object');
          table = { index: second as number, header: {}, rows: 0, hasRows: false };
          yield { kind: 'tableStart', index: second as number };
          continue;
        }
        if (top === 'tables' && third === 'rows') {
          if (event.kind !== 'array') throw new MalformedDocument('The rows of a table are a list');
          if (table) table.hasRows = true;
          continue;
        }
        if (top === 'history' && path.length === 2) {
          const array = second === 'entries';
          if ((event.kind === 'array') !== array) {
            throw new MalformedDocument('The history of a document is not of its kind');
          }
          continue;
        }
        if (top === 'model' && second === 'versions' && event.kind !== 'array') {
          throw new MalformedDocument('The versions of a model are a list');
        }
        continue;
      }

      if (event.type === 'close') {
        if (path.length === 1) {
          if (top === 'model' && model) {
            const header = check(modelHeaderSchema, model);
            yield { kind: 'model', value: header };
            model = null;
            continue;
          }
          const kind = SECTION_OF[top as string];
          if (kind) yield { kind: 'end', section: kind };
          continue;
        }
        if (top === 'tables' && path.length === 2 && table) {
          const header = check(tableHeaderSchema, table.header);
          yield {
            kind: 'table',
            index: table.index,
            value: header as Omit<DocumentTable, 'rows'>,
            rows: table.hasRows ? table.rows : null,
          };
          table = null;
          continue;
        }
        if (top === 'history' && path.length === 2) {
          yield { kind: 'end', section: second === 'entries' ? 'historyEntry' : 'revision' };
        }
        continue;
      }

      // A value.
      const value = event.value;
      if (path.length === 1) {
        if (top === 'documentVersion') {
          yield {
            kind: 'version',
            value: check(notebookDocumentSchema.shape.documentVersion, value),
          };
        } else if (top === 'exportedAt') {
          check(notebookDocumentSchema.shape.exportedAt, value);
        } else if (top === 'notebook') {
          yield {
            kind: 'notebook',
            value: check(
              notebookDocumentSchema.shape.notebook,
              value,
            ) as NotebookDocument['notebook'],
          };
        } else {
          // A scalar where a part of the document should be.
          throw new MalformedDocument(`The ${String(top)} of a document is not of its kind`);
        }
        continue;
      }
      if (top === 'folders') {
        yield {
          kind: 'folder',
          value: check(documentFolderSchema, value) as NotebookDocument['folders'][number],
        };
      } else if (top === 'notes') {
        yield { kind: 'note', value: check(documentNoteSchema, value) };
      } else if (top === 'files') {
        yield {
          kind: 'file',
          index: second as number,
          value: check(documentFileSchema, value),
        };
      } else if (top === 'dashboards') {
        yield { kind: 'dashboard', value: check(documentDashboardSchema, value) };
      } else if (top === 'history') {
        if (second === 'entries') {
          yield { kind: 'historyEntry', value: check(documentHistoryEntrySchema, value) };
        } else if (second === 'revisions') {
          const key = third as string;
          check(documentHistorySchema.shape.revisions, { [key]: value });
          yield { kind: 'revision', key, value: value as string };
        }
      } else if (top === 'tables') {
        if (!table) throw new MalformedDocument('A table is an object');
        if (third === 'rows') {
          table.rows += 1;
          if (table.rows > MAX_ROWS) {
            throw new MalformedDocument(`A table carries more than ${MAX_ROWS} rows`);
          }
          const row = check(rowSchema, value) as DocumentRow;
          if (wants('row')) yield { kind: 'row', table: table.index, value: row };
        } else if (path.length === 3) {
          table.header[third as string] = value;
        } else {
          throw new MalformedDocument('The rows of a table are a list');
        }
      } else if (top === 'model' && model) {
        if (second === 'versions') {
          // Read and left out: a model has no versions since `1.5` (#431).
          check(documentModelVersionSchema, value);
        } else {
          model[second as string] = value;
        }
      } else {
        throw new MalformedDocument(`The ${String(top)} of a document is not of its kind`);
      }
    }
  } catch (error) {
    if (error instanceof MalformedJson || error instanceof MalformedDocument)
      throw malformed(error);
    throw error;
  }
  for (const key of REQUIRED) {
    if (!seen.has(key)) throw new MalformedDocument(`A document carries its ${key}`);
  }
}

/** The reader of the document an import reads out of its archive. */
export const notebookDocumentReader: DocumentReader = { read: readNotebookDocument };
