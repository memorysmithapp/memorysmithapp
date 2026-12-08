/**
 * Rows from a file the notebook keeps: a CSV, a TSV, an Excel workbook, a JSON
 * or an XML document (#366, #615).
 *
 * The file arrives the way every file does, kept whole through the upload in
 * parts or attached by the person from the editor (RN-PRT-027, RN-KNW-054), and this
 * reads it. Without a table, or with `dryRun`, it writes nothing and answers
 * the schema the sheet suggests and a few rows, for the agent to show the
 * person before anything is created. Into a table, every row of the sheet is
 * checked first, and one that does not fit refuses the whole file naming it,
 * before the first row is written. So is a key the table already holds, in
 * `insert`, and a file that would take the table past its ceiling of rows.
 * Into a table with `dryRun`, it answers what the import would do: how many
 * rows go in and how many change, writing nothing (#615).
 *
 * The rows are then written in calls of 50, every one under the operation of
 * this import, and the import is **all or nothing**: when a call fails midway,
 * every row the import inserted is deleted and every row it changed gets back
 * what it held, before the refusal is answered (#615).
 */

import {
  type Authorship,
  DomainError,
  err,
  type NotebookId,
  ok,
  type Result,
  ulid,
} from '@memorysmithapp/kernel';
import type { RequestContext } from '../domain/access/AuthorizationPolicy.js';
import type {
  FileRepository,
  FileStore,
  Sheet,
  SheetCell,
  SheetReader,
} from '../domain/ports/index.js';
import { inferColumns, proposedSchema, columnNameOf } from '../domain/table/SchemaInference.js';
import { sameColumnName, TABLE_LIMITS } from '../domain/table/TableSchema.js';
import type { Table } from '../domain/table/Table.js';
import { rowBytes, type Row } from '../domain/table/Row.js';
import { loadAuthorized } from './notebooks.js';
import { isSystemTable, refuseSystemTable } from '../domain/table/SystemTable.js';
import { InsertRows, resolveTable, rowsChecked, type TableDependencies } from './tables.js';

export interface TableImportDependencies extends TableDependencies {
  readonly files: FileRepository;
  readonly fileStore: FileStore;
  readonly sheets: SheetReader;
}

export interface SheetProposal {
  readonly sheet: string;
  readonly sheets: string[];
  readonly rows: number;
  readonly schema: Record<string, unknown>;
  /** Which header became which column name. */
  readonly columns: Array<{ header: string; column: string }>;
  readonly sample: Array<Record<string, SheetCell>>;
}

/** What an import into a table would do, said before it writes (#615). */
export interface SheetChecked {
  readonly sheet: string;
  readonly rows: number;
  readonly inserting: number;
  readonly updating: number;
}

export interface SheetImported {
  readonly operationId: string;
  readonly sheet: string;
  readonly inserted: number;
  readonly updated: number;
}

const SAMPLE_ROWS = 5;

export class ImportTableRows {
  constructor(private readonly deps: TableImportDependencies) {}

  async execute(input: {
    ctx: RequestContext;
    notebookId: NotebookId;
    file: string;
    sheet: string | null;
    table: string | null;
    mode: 'insert' | 'upsert';
    dryRun: boolean;
    by: Authorship | null;
  }): Promise<
    Result<
      { proposal: SheetProposal } | { checked: SheetChecked } | { imported: SheetImported },
      DomainError
    >
  > {
    const writes = input.table !== null && !input.dryRun;
    const notebook = await loadAuthorized(
      this.deps,
      input.ctx,
      input.notebookId,
      writes ? 'write-content' : 'read',
    );
    if (!notebook.ok) return notebook;

    const file = await this.deps.files.findByName(
      input.notebookId,
      input.file.normalize('NFC').trim(),
    );
    if (!file)
      return err(DomainError.notFound(`This notebook keeps no file called "${input.file}"`));
    if (!this.deps.sheets.accepted.includes(file.mimeType)) {
      return err(
        DomainError.validation(
          `Rows are read from a CSV, a TSV, an Excel file (.xlsx), a JSON or an XML file, and "${file.name}" is ${file.mimeType}`,
        ),
      );
    }
    const sheets = await this.deps.sheets.read(
      await this.deps.fileStore.read(file.contentRef),
      file.mimeType,
    );
    if (!sheets.ok) return sheets;
    const sheet = input.sheet
      ? sheets.value.find((each) => each.name === input.sheet)
      : sheets.value[0];
    if (!sheet) {
      return err(
        DomainError.validation(
          `The file has no sheet "${input.sheet}": it has ${sheets.value.map((each) => each.name).join(', ')}`,
        ),
      );
    }
    if (sheet.rows.length > TABLE_LIMITS.rows) {
      return err(
        DomainError.limitExceeded(
          `The sheet holds ${sheet.rows.length} rows, and a table holds up to ${TABLE_LIMITS.rows}`,
        ),
      );
    }

    if (input.table === null) return ok({ proposal: proposalOf(sheet, sheets.value) });
    if (writes && !input.by)
      return err(DomainError.validation('An import writes, and needs who it is by'));

    const table = await resolveTable(this.deps, input.notebookId, input.table as string);
    if (!table.ok) return table;
    if (isSystemTable(table.value)) return refuseSystemTable(table.value);
    const rows = rowsOf(table.value, sheet);
    if (!rows.ok) return rows;

    // Every row checked before the first one is written, so a file with one bad
    // line is refused whole instead of half imported.
    const checked = rowsChecked(table.value, rows.value, false);
    if (!checked.ok) return checked;

    // What the table already holds of these keys: refused in `insert`, and
    // kept as it was, to be given back if the import has to be undone.
    const held = await heldRows(this.deps, table.value, checked.value);
    if (input.mode === 'insert' && held.size > 0) {
      const lines = checked.value
        .flatMap((key, index) => (held.has(key) ? [index + 2] : []))
        .slice(0, 10);
      return err(
        DomainError.conflict(
          `The table "${table.value.name}" already holds the key of line ${lines.join(', ')}${held.size > lines.length ? ` and ${held.size - lines.length} more` : ''}: import with update to change those rows`,
        ),
      );
    }
    const inserting = rows.value.length - held.size;
    const usage = await this.deps.tables.usage(table.value);
    if (usage.rows + inserting > TABLE_LIMITS.rows) {
      return err(
        DomainError.limitExceeded(
          `The file adds ${inserting} rows to the ${usage.rows} the table holds, and a table holds up to ${TABLE_LIMITS.rows}`,
        ),
      );
    }
    if (!writes) {
      return ok({
        checked: { sheet: sheet.name, rows: rows.value.length, inserting, updating: held.size },
      });
    }
    const by = input.by as Authorship;

    const operationId = ulid();
    const insertedIds: string[] = [];
    const updatedIds: string[] = [];
    const insert = new InsertRows(this.deps);
    let inserted = 0;
    let updated = 0;
    for (let index = 0; index < rows.value.length; index += TABLE_LIMITS.rowsPerCall) {
      const written = await insert.execute({
        ctx: input.ctx,
        notebookId: input.notebookId,
        table: table.value.id.value,
        rows: rows.value.slice(index, index + TABLE_LIMITS.rowsPerCall),
        mode: input.mode,
        by,
        operationId,
        strict: false,
      });
      if (!written.ok) {
        const undone = await undo(this.deps, table.value, {
          inserted: insertedIds,
          updated: updatedIds,
          held,
          by,
          operationId,
        });
        return err(
          DomainError.conflict(
            undone
              ? `The import stopped at line ${index + 2}, and the table is as it was: ${written.error.message}`
              : `The import stopped at line ${index + 2}, and ${insertedIds.length + updatedIds.length} rows it wrote under the operation ${operationId} could not all be undone: ${written.error.message}`,
          ),
        );
      }
      insertedIds.push(...written.value.inserted);
      updatedIds.push(...written.value.updated);
      inserted += written.value.inserted.length;
      updated += written.value.updated.length;
    }
    return ok({ imported: { operationId, sheet: sheet.name, inserted, updated } });
  }
}

/** The rows the table holds under these keys, by key. */
async function heldRows(
  deps: TableImportDependencies,
  table: Table,
  keys: readonly string[],
): Promise<Map<string, Row>> {
  const held = new Map<string, Row>();
  for (let index = 0; index < keys.length; index += 100) {
    for (const row of await deps.tables.findRows(table, keys.slice(index, index + 100)))
      held.set(row.rowId, row);
  }
  return held;
}

/**
 * Takes an import back (#615): deletes the rows it inserted and gives the rows
 * it changed what they held, in calls of 50, under the operation of the import
 * so the trail tells the two apart from anything else. Answers whether all of
 * it was undone.
 */
async function undo(
  deps: TableImportDependencies,
  table: Table,
  input: {
    inserted: readonly string[];
    updated: readonly string[];
    held: ReadonlyMap<string, Row>;
    by: Authorship;
    operationId: string;
  },
): Promise<boolean> {
  const step = TABLE_LIMITS.rowsPerCall;
  let whole = true;
  for (let index = 0; index < input.inserted.length; index += step) {
    const rows = await deps.tables.findRows(table, input.inserted.slice(index, index + step));
    if (rows.length === 0) continue;
    const freed = rows.reduce((sum, row) => sum + rowBytes(row.values), 0);
    const written = await deps.tables.writeRows(
      table,
      rows.map((row) => ({ kind: 'delete', rowId: row.rowId, expectedVersion: row.version })),
      [
        table.rowsEvent(
          'RowsDeleted',
          input.by,
          input.operationId,
          rows.map((row) => ({ rowId: row.rowId, columns: [] })),
          -freed,
        ),
      ],
    );
    if (!written.ok) whole = false;
  }
  for (let index = 0; index < input.updated.length; index += step) {
    const rows = await deps.tables.findRows(table, input.updated.slice(index, index + step));
    const restored = rows.flatMap((row) => {
      const before = input.held.get(row.rowId);
      return before ? [{ now: row, before }] : [];
    });
    if (restored.length === 0) continue;
    const delta = restored.reduce(
      (sum, each) => sum + rowBytes(each.before.values) - rowBytes(each.now.values),
      0,
    );
    const written = await deps.tables.writeRows(
      table,
      restored.map((each) => ({
        kind: 'replace',
        row: { ...each.now, values: each.before.values, updatedBy: input.by },
        expectedVersion: each.now.version,
      })),
      [
        table.rowsEvent(
          'RowsUpdated',
          input.by,
          input.operationId,
          restored.map((each) => ({
            rowId: each.now.rowId,
            columns: Object.keys(each.before.values),
          })),
          delta,
        ),
      ],
    );
    if (!written.ok) whole = false;
  }
  return whole;
}

function proposalOf(sheet: Sheet, sheets: readonly Sheet[]): SheetProposal {
  const columns = inferColumns(sheet.header, sheet.rows);
  return {
    sheet: sheet.name,
    sheets: sheets.map((each) => each.name),
    rows: sheet.rows.length,
    schema: proposedSchema(columns),
    columns: columns.map((column) => ({ header: column.header, column: column.name })),
    sample: sheet.rows
      .slice(0, SAMPLE_ROWS)
      .map((row) =>
        Object.fromEntries(columns.map((column, index) => [column.name, row[index] ?? null])),
      ),
  };
}

/**
 * The rows of a sheet by column name: each header is the column it names, as
 * written or as it becomes one word, and a header the table has no column for
 * refuses the file, naming it, so no value is dropped in silence.
 */
function rowsOf(table: Table, sheet: Sheet): Result<Array<Record<string, SheetCell>>, DomainError> {
  const taken = new Set<string>();
  const names: string[] = [];
  const unknown: string[] = [];
  // Two headers of one column would keep the value of the last in silence (#619).
  const headerOf = new Map<string, string>();
  const twice: string[] = [];
  for (const [index, header] of sheet.header.entries()) {
    const column =
      table.columns.find((each) => sameColumnName(each.name, header)) ??
      table.columns.find((each) => sameColumnName(each.name, columnNameOf(header, index, taken)));
    if (!column) {
      unknown.push(header || `column ${index + 1}`);
      continue;
    }
    const earlier = headerOf.get(column.name);
    if (earlier !== undefined)
      twice.push(`"${earlier}" and "${header}" both name "${column.name}"`);
    else headerOf.set(column.name, header);
    names.push(column.name);
  }
  if (twice.length > 0) {
    return err(
      DomainError.validation(
        `The file names a column of the table "${table.name}" twice: ${twice.join('; ')}. Keep one of them`,
      ),
    );
  }
  if (unknown.length > 0) {
    return err(
      DomainError.validation(
        `The table "${table.name}" has no column for ${unknown.map((each) => `"${each}"`).join(', ')}: add it with alter_table, or remove it from the file`,
      ),
    );
  }
  return ok(
    sheet.rows.map((row) =>
      Object.fromEntries(
        names
          .map((name, index) => [name, row[index] ?? null] as const)
          .filter(([, value]) => value !== null && value !== ''),
      ),
    ),
  );
}
