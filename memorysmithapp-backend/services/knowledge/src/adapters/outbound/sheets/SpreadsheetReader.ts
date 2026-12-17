/**
 * Reads the rows of a CSV or an Excel workbook (#366): the first row is the
 * header, every row after it a row of the table.
 *
 * A CSV is read here, by RFC 4180: fields separated by a comma or, as a file
 * written in pt-BR does, a semicolon, the separator being the one the header
 * line uses more; a field may be quoted, a quote inside one doubled. A byte
 * order mark is not text and is dropped. An Excel workbook is read by
 * `read-excel-file`, one sheet per table, a formula by the value it last
 * computed and a date as the date it shows.
 *
 * A TSV is the CSV with a tab between its fields, and a header line with more
 * tabs than commas and semicolons is read so in a CSV too. A JSON and an XML
 * document are read by `structured-sheets`, each record a row (#615).
 */

import { DomainError, err, ok, type Result } from '@memorysmithapp/kernel';
import { unzipSync, zipSync, type Unzipped } from 'fflate';
import readXlsxFile from 'read-excel-file/node';
import type { Sheet, SheetCell, SheetReader } from '../../../domain/ports/index.js';
import { readJson, readXml, type RawSheet } from './structured-sheets.js';

const CSV = 'text/csv';
const TSV = 'text/tab-separated-values';
const XLSX = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';
const JSON_TYPE = 'application/json';
const XML = 'application/xml';

/** The formats rows are read from, in the words a person knows them by. */
export const SHEET_FORMATS = 'a CSV, a TSV, an Excel file (.xlsx), a JSON or an XML file';

export class SpreadsheetReader implements SheetReader {
  readonly accepted = [CSV, TSV, XLSX, JSON_TYPE, XML] as const;

  async read(bytes: Uint8Array, mimeType: string): Promise<Result<Sheet[], DomainError>> {
    const type = mimeType.trim().toLowerCase();
    if (type === CSV) return readCsv(bytes);
    if (type === TSV) return readCsv(bytes, '\t');
    if (type === XLSX) return readWorkbook(bytes);
    if (type === JSON_TYPE || type === XML) {
      const text = utf8(bytes, type === XML ? 'An XML file' : 'A JSON file');
      if (!text.ok) return text;
      const read = type === XML ? readXml(text.value) : readJson(text.value);
      return read.ok ? sheetsOf(read.value) : read;
    }
    return err(
      DomainError.validation(`Rows are read from ${SHEET_FORMATS}, and this one is ${type}`),
    );
  }
}

function sheetsOf(raw: readonly RawSheet[]): Result<Sheet[], DomainError> {
  const sheets: Sheet[] = [];
  for (const each of raw) {
    const sheet = headerAndRows(each.name, [each.header, ...each.rows]);
    if (sheet.ok) sheets.push(sheet.value);
  }
  return sheets.length > 0
    ? ok(sheets)
    : err(DomainError.validation('The file holds no records to read rows from'));
}

/** The text of the bytes, read as UTF-8, without a byte order mark. */
function utf8(bytes: Uint8Array, what: string): Result<string, DomainError> {
  try {
    const text = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
    return ok(text.codePointAt(0) === 0xfeff ? text.slice(1) : text);
  } catch {
    return err(DomainError.validation(`${what} is read as UTF-8, and these bytes are not`));
  }
}

function headerAndRows(name: string, rows: SheetCell[][]): Result<Sheet, DomainError> {
  const nonEmpty = rows.filter((row) => row.some((cell) => cell !== null && cell !== ''));
  const [header, ...body] = nonEmpty;
  if (!header) return err(DomainError.validation(`The sheet "${name}" holds no rows`));
  return ok({
    name,
    header: header.map((cell) => String(cell ?? '').trim()),
    rows: body,
  });
}

export function readCsv(bytes: Uint8Array, given?: '\t'): Result<Sheet[], DomainError> {
  const decoded = utf8(bytes, given ? 'A TSV' : 'A CSV');
  if (!decoded.ok) return decoded;
  const text = decoded.value;
  const firstLine = text.slice(0, text.search(/\r?\n|$/));
  const count = (char: string) => firstLine.split(char).length - 1;
  // The separator the header line uses most: a tab, a semicolon or a comma.
  const separator =
    given ??
    (count('\t') > Math.max(count(';'), count(',')) ? '\t' : count(';') > count(',') ? ';' : ',');

  const rows: SheetCell[][] = [];
  let row: SheetCell[] = [];
  let field = '';
  let quoted = false;
  let wasQuoted = false;
  const endField = () => {
    row.push(field.length === 0 && !wasQuoted ? null : field);
    field = '';
    wasQuoted = false;
  };
  for (let index = 0; index < text.length; index++) {
    const char = text[index] as string;
    if (quoted) {
      if (char === '"') {
        if (text[index + 1] === '"') {
          field += '"';
          index++;
        } else quoted = false;
      } else field += char;
      continue;
    }
    if (char === '"' && field.length === 0) {
      quoted = true;
      wasQuoted = true;
    } else if (char === separator) endField();
    else if (char === '\n' || char === '\r') {
      if (char === '\r' && text[index + 1] === '\n') index++;
      endField();
      rows.push(row);
      row = [];
    } else field += char;
  }
  if (quoted) return err(DomainError.validation('A quoted field of the CSV is never closed'));
  if (field.length > 0 || wasQuoted || row.length > 0) {
    endField();
    rows.push(row);
  }
  const sheet = headerAndRows(given ? 'TSV' : 'CSV', rows);
  return sheet.ok ? ok([sheet.value]) : sheet;
}

/**
 * The most a workbook may hold: a sheet per table a notebook may keep, and
 * what its parts weigh once unzipped. A workbook is a zip, and a zip of a few
 * hundred kilobytes may hold gigabytes (#366).
 */
export const WORKBOOK_LIMITS = {
  sheets: 50,
  inflatedBytes: 128 * 1024 * 1024,
} as const;

const SHEET_PART = /^xl\/worksheets\/[^/]+\.xml$/;

/**
 * The parts of a workbook, unzipped once and within the limits, or why not.
 *
 * Each part is inflated into a buffer of the size the zip declares for it,
 * and never past it, so what the declared sizes add up to bounds what is
 * read, whatever the compressed bytes would inflate to.
 */
function workbookParts(bytes: Uint8Array): Result<Unzipped, DomainError> {
  let declared = 0;
  let sheets = 0;
  try {
    unzipSync(bytes, {
      filter: (entry) => {
        declared += entry.originalSize;
        if (SHEET_PART.test(entry.name)) sheets++;
        return false;
      },
    });
  } catch {
    return err(DomainError.validation('These bytes are not an Excel workbook that can be read'));
  }
  if (sheets > WORKBOOK_LIMITS.sheets) {
    return err(
      DomainError.validation(
        `The workbook holds ${sheets} sheets, and one is read with up to ${WORKBOOK_LIMITS.sheets}`,
      ),
    );
  }
  if (declared > WORKBOOK_LIMITS.inflatedBytes) {
    return err(
      DomainError.validation(
        `The workbook unzips to ${Math.ceil(declared / (1024 * 1024))} MB, and one is read up to ${WORKBOOK_LIMITS.inflatedBytes / (1024 * 1024)} MB`,
      ),
    );
  }
  try {
    return ok(unzipSync(bytes));
  } catch {
    return err(DomainError.validation('These bytes are not an Excel workbook that can be read'));
  }
}

async function readWorkbook(bytes: Uint8Array): Promise<Result<Sheet[], DomainError>> {
  const parts = workbookParts(bytes);
  if (!parts.ok) return parts;
  let read: Array<{ sheet: string; data: unknown[][] }>;
  try {
    // The parts as they were read, stored and not compressed again: the
    // reader unzips the whole workbook once, and finds nothing larger than
    // what the limits let through.
    read = await readXlsxFile(Buffer.from(zipSync(parts.value, { level: 0 })));
  } catch {
    return err(DomainError.validation('These bytes are not an Excel workbook that can be read'));
  }
  const sheets: Sheet[] = [];
  for (const { sheet: name, data } of read) {
    const cells = data.map((row) => row.map(cellOf));
    const sheet = headerAndRows(name, cells);
    if (sheet.ok) sheets.push(sheet.value);
  }
  if (sheets.length === 0)
    return err(DomainError.validation('The workbook holds no sheet with rows'));
  return ok(sheets);
}

/** A cell as the table reads it: a date as the day it shows, or with its time when it has one. */
function cellOf(value: unknown): SheetCell {
  if (value === null || value === undefined) return null;
  if (value instanceof Date) {
    const iso = value.toISOString();
    return iso.endsWith('T00:00:00.000Z') ? iso.slice(0, 10) : iso.slice(0, 16);
  }
  if (typeof value === 'number' || typeof value === 'boolean' || typeof value === 'string')
    return value;
  return String(value);
}
