/**
 * The rows of a JSON or an XML document (#615), for a table to import as it
 * imports a CSV: a header, then one row per record.
 *
 * **JSON.** An array of objects, each object a record and each key a column,
 * in the order the keys first appear; or an array of arrays, the first one
 * the header; or an object holding such arrays, each one a sheet named by its
 * key. A list of texts is written as the texts joined by commas, which a list
 * column reads back; a nested object, as its JSON.
 *
 * **XML.** A root holding repeated records, each with one child element or
 * one attribute per column: `<rows><row><date>…</date></row></rows>`. A root
 * that only wraps the element holding them is gone through. A field repeated
 * in a record is a list, joined by commas; a record whose field holds further
 * elements is refused, naming it, since a row has no place for a tree.
 *
 * Neither is a general parser: the XML reader takes elements, attributes,
 * text, CDATA and the five entities with the numeric ones, and skips the
 * declaration, comments, processing instructions and a DOCTYPE, whose
 * entities it never expands.
 */

import { DomainError, err, ok, type Result } from '@memorysmithapp/kernel';
import type { SheetCell } from '../../../domain/ports/index.js';

/** A sheet before the empty lines are dropped: its header and its rows. */
export interface RawSheet {
  readonly name: string;
  readonly header: SheetCell[];
  readonly rows: SheetCell[][];
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

function cellOf(value: unknown): SheetCell {
  if (value === null || value === undefined) return null;
  if (typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean')
    return value;
  if (Array.isArray(value) && value.every((each) => !isRecord(each) && !Array.isArray(each)))
    return value.map((each) => String(each ?? '')).join(', ');
  return JSON.stringify(value);
}

/** Records as a sheet: the columns in the order their names first appear. */
function sheetOfRecords(name: string, records: ReadonlyArray<Record<string, unknown>>): RawSheet {
  const columns: string[] = [];
  const seen = new Set<string>();
  for (const record of records) {
    for (const key of Object.keys(record)) {
      if (!seen.has(key)) {
        seen.add(key);
        columns.push(key);
      }
    }
  }
  return {
    name,
    header: columns,
    rows: records.map((record) => columns.map((column) => cellOf(record[column]))),
  };
}

function sheetOfArray(name: string, items: readonly unknown[]): RawSheet | null {
  if (items.length > 0 && items.every(isRecord)) return sheetOfRecords(name, items);
  if (items.length > 0 && items.every(Array.isArray)) {
    const [header = [], ...rows] = items as unknown[][];
    return { name, header: header.map(cellOf), rows: rows.map((row) => row.map(cellOf)) };
  }
  return null;
}

export function readJson(text: string): Result<RawSheet[], DomainError> {
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch (error) {
    return err(DomainError.validation(`The JSON cannot be read: ${(error as Error).message}`));
  }
  const shape =
    'A JSON gives rows as an array of objects, an array of arrays under a header, or an object holding such arrays';
  if (Array.isArray(parsed)) {
    const sheet = sheetOfArray('JSON', parsed);
    return sheet ? ok([sheet]) : err(DomainError.validation(shape));
  }
  if (isRecord(parsed)) {
    const sheets = Object.entries(parsed)
      .map(([key, value]) => (Array.isArray(value) ? sheetOfArray(key, value) : null))
      .filter((each): each is RawSheet => each !== null);
    if (sheets.length > 0) return ok(sheets);
  }
  return err(DomainError.validation(shape));
}

interface XmlElement {
  readonly name: string;
  readonly attributes: Array<[string, string]>;
  readonly children: XmlElement[];
  text: string;
}

const ENTITIES: Readonly<Record<string, string>> = {
  lt: '<',
  gt: '>',
  amp: '&',
  quot: '"',
  apos: "'",
};

function decode(raw: string): string {
  return raw.replace(/&(#x[0-9a-f]+|#[0-9]+|[a-z]+);/gi, (whole, name: string) => {
    if (name.startsWith('#x') || name.startsWith('#X'))
      return String.fromCodePoint(Number.parseInt(name.slice(2), 16));
    if (name.startsWith('#')) return String.fromCodePoint(Number.parseInt(name.slice(1), 10));
    return ENTITIES[name] ?? whole;
  });
}

/** The name without its namespace prefix: `ns:date` is the column `date`. */
const localName = (name: string): string => name.slice(name.indexOf(':') + 1);

const TOKEN =
  /<!\[CDATA\[([\s\S]*?)\]\]>|<!--[\s\S]*?-->|<\?[\s\S]*?\?>|<!DOCTYPE[^>[]*(?:\[[^\]]*\])?\s*>|<\/\s*([^\s>]+)\s*>|<([^\s/>!?]+)((?:\s+[^\s=/>]+\s*=\s*(?:"[^"]*"|'[^']*'))*)\s*(\/?)>|([^<]+)/y;
const ATTRIBUTE = /([^\s=/>]+)\s*=\s*(?:"([^"]*)"|'([^']*)')/g;

function parseXml(text: string): Result<XmlElement, DomainError> {
  const holder: XmlElement = { name: '', attributes: [], children: [], text: '' };
  const open: XmlElement[] = [holder];
  TOKEN.lastIndex = 0;
  while (TOKEN.lastIndex < text.length) {
    const at = TOKEN.lastIndex;
    const match = TOKEN.exec(text);
    if (!match) {
      const line = text.slice(0, at).split('\n').length;
      return err(DomainError.validation(`The XML cannot be read at line ${line}`));
    }
    const [, cdata, closing, opening, attributes, selfClosing, chars] = match;
    const current = open[open.length - 1] as XmlElement;
    if (cdata !== undefined) current.text += cdata;
    else if (chars !== undefined) current.text += decode(chars);
    else if (opening !== undefined) {
      const element: XmlElement = {
        name: localName(opening),
        attributes: [...(attributes ?? '').matchAll(ATTRIBUTE)]
          .filter(([, name]) => !name?.startsWith('xmlns'))
          .map(([, name, double, single]) => [
            localName(name ?? ''),
            decode(double ?? single ?? ''),
          ]),
        children: [],
        text: '',
      };
      current.children.push(element);
      if (!selfClosing) open.push(element);
    } else if (closing !== undefined) {
      if (open.length === 1 || current.name !== localName(closing)) {
        return err(
          DomainError.validation(`The XML closes <${closing}> where <${current.name}> is open`),
        );
      }
      open.pop();
    }
  }
  if (open.length > 1)
    return err(
      DomainError.validation(
        `The XML never closes <${(open[open.length - 1] as XmlElement).name}>`,
      ),
    );
  const [root, ...others] = holder.children;
  if (!root || others.length > 0)
    return err(DomainError.validation('An XML document holds one root element'));
  return ok(root);
}

export function readXml(text: string): Result<RawSheet[], DomainError> {
  const root = parseXml(text);
  if (!root.ok) return root;
  // A root that only wraps the element holding the records is gone through:
  // its one child holds elements that hold elements.
  let holder = root.value;
  for (
    let only = holder.children[0];
    holder.children.length === 1 && only && only.children.some((each) => each.children.length > 0);
    only = holder.children[0]
  ) {
    holder = only;
  }
  const records: Array<Record<string, unknown>> = [];
  for (const [index, record] of holder.children.entries()) {
    // A Map, so a field called `__proto__` or `constructor` is a field like any other.
    const values = new Map<string, string | string[]>();
    const put = (name: string, value: string) => {
      const held = values.get(name);
      values.set(
        name,
        held === undefined ? value : [...(Array.isArray(held) ? held : [held]), value],
      );
    };
    for (const [name, value] of record.attributes) put(name, value);
    for (const field of record.children) {
      if (field.children.length > 0) {
        return err(
          DomainError.validation(
            `Record ${index + 1} of the XML holds elements inside <${field.name}>: a row takes one value per field`,
          ),
        );
      }
      put(field.name, field.text.trim());
    }
    records.push(Object.fromEntries(values));
  }
  if (records.length === 0)
    return err(DomainError.validation('The XML holds no records to read rows from'));
  const sheet = sheetOfRecords(holder.name, records);
  // An empty element is a cell left empty.
  return ok([
    { ...sheet, rows: sheet.rows.map((row) => row.map((cell) => (cell === '' ? null : cell))) },
  ]);
}
