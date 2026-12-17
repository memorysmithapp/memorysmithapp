/**
 * An Excel workbook is read once and within limits (#366): every sheet from
 * one unzip, no more sheets than a notebook keeps tables, and nothing past
 * what its parts may weigh unzipped, whatever the zip says of itself.
 */

import { describe, expect, it } from 'vitest';
import { strToU8, zipSync, type Zippable } from 'fflate';
import {
  SpreadsheetReader,
  WORKBOOK_LIMITS,
} from '../src/adapters/outbound/sheets/SpreadsheetReader.js';

const XLSX = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';

/** A workbook of these sheets, each a header and its rows of text. */
function workbook(sheets: Record<string, string[][]>, extra: Zippable = {}): Uint8Array {
  const names = Object.keys(sheets);
  const cell = (text: string, column: number, row: number) =>
    `<c r="${String.fromCharCode(65 + column)}${row}" t="inlineStr"><is><t>${text}</t></is></c>`;
  const parts: Zippable = {
    '[Content_Types].xml': strToU8(
      '<?xml version="1.0" encoding="UTF-8"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">' +
        '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>' +
        '<Default Extension="xml" ContentType="application/xml"/>' +
        '<Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>' +
        names
          .map(
            (_, index) =>
              `<Override PartName="/xl/worksheets/sheet${index + 1}.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>`,
          )
          .join('') +
        '</Types>',
    ),
    '_rels/.rels': strToU8(
      '<?xml version="1.0" encoding="UTF-8"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">' +
        '<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/>' +
        '</Relationships>',
    ),
    'xl/workbook.xml': strToU8(
      '<?xml version="1.0" encoding="UTF-8"?><workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets>' +
        names
          .map(
            (name, index) =>
              `<sheet name="${name}" sheetId="${index + 1}" r:id="rId${index + 1}"/>`,
          )
          .join('') +
        '</sheets></workbook>',
    ),
    'xl/_rels/workbook.xml.rels': strToU8(
      '<?xml version="1.0" encoding="UTF-8"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">' +
        names
          .map(
            (_, index) =>
              `<Relationship Id="rId${index + 1}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet${index + 1}.xml"/>`,
          )
          .join('') +
        '</Relationships>',
    ),
    ...extra,
  };
  names.forEach((name, index) => {
    const rows = sheets[name] ?? [];
    parts[`xl/worksheets/sheet${index + 1}.xml`] = strToU8(
      '<?xml version="1.0" encoding="UTF-8"?><worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetData>' +
        rows
          .map(
            (row, r) =>
              `<row r="${r + 1}">${row.map((text, c) => cell(text, c, r + 1)).join('')}</row>`,
          )
          .join('') +
        '</sheetData></worksheet>',
    );
  });
  return zipSync(parts, { level: 9 });
}

const reader = new SpreadsheetReader();

const ZEROS = 'xl/media/zeros.bin';
const NOISE = 'xl/media/noise.bin';

/**
 * The zip with the size it declares for one part, in its local header and in
 * its central directory, changed to `size`: what a zip says of itself is
 * whatever its maker wrote.
 */
function declaring(zip: Uint8Array, part: string, size: number): Uint8Array {
  const view = new DataView(zip.buffer, zip.byteOffset, zip.byteLength);
  const name = new TextEncoder().encode(part);
  for (let at = 0; at < zip.byteLength - 46; at++) {
    const signature = view.getUint32(at, true);
    const local = signature === 0x04034b50;
    const central = signature === 0x02014b50;
    if (!local && !central) continue;
    const nameAt = at + (local ? 30 : 46);
    const length = view.getUint16(at + (local ? 26 : 28), true);
    const named = zip.subarray(nameAt, nameAt + length);
    if (named.length === name.length && named.every((byte, i) => byte === name[i])) {
      view.setUint32(at + (local ? 22 : 24), size, true);
    }
  }
  return zip;
}

describe('an Excel workbook', () => {
  it('is read whole, every sheet a table of its header and rows', async () => {
    const read = await reader.read(
      workbook({
        Clients: [
          ['name', 'city'],
          ['Ana', 'Recife'],
        ],
        Orders: [['id'], ['1'], ['2']],
      }),
      XLSX,
    );
    expect(read.ok && read.value.map((sheet) => [sheet.name, sheet.rows.length])).toEqual([
      ['Clients', 1],
      ['Orders', 2],
    ]);
  });

  it('holds no more sheets than a notebook keeps tables', async () => {
    const many = Object.fromEntries(
      Array.from({ length: WORKBOOK_LIMITS.sheets + 1 }, (_, index) => [
        `S${index}`,
        [['a'], ['1']],
      ]),
    );
    const read = await reader.read(workbook(many), XLSX);
    expect(!read.ok && read.error.message).toContain(`up to ${WORKBOOK_LIMITS.sheets}`);
  });

  it('is refused when its parts declare more than the limit, before any is inflated', async () => {
    // A part declares at most 1032 times what it weighs compressed, as fflate
    // refuses more: 160 KB of bytes that do not compress may declare 128 MB.
    const noise = new Uint8Array(160 * 1024).map(() => Math.floor(Math.random() * 256));
    const bomb = declaring(
      workbook({ Data: [['a'], ['1']] }, { [NOISE]: noise }),
      NOISE,
      WORKBOOK_LIMITS.inflatedBytes + 1,
    );
    const started = performance.now();
    const read = await reader.read(bomb, XLSX);
    expect(!read.ok && read.error.message).toContain('unzips to');
    expect(performance.now() - started).toBeLessThan(1000);
  });

  it('reads no more of a part than the zip declares for it, whatever it inflates to', async () => {
    const lying = declaring(
      workbook({ Data: [['a'], ['1']] }, { [ZEROS]: new Uint8Array(16 * 1024 * 1024) }),
      ZEROS,
      10,
    );
    const read = await reader.read(lying, XLSX);
    expect(read.ok && read.value.map((sheet) => sheet.name)).toEqual(['Data']);
  });

  it('is refused when its bytes are no zip at all', async () => {
    const read = await reader.read(new TextEncoder().encode('not a workbook'), XLSX);
    expect(read.ok).toBe(false);
  });
});
