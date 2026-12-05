/**
 * The formats a table imports its rows from besides the CSV and the Excel
 * workbook (#615): a TSV, a JSON and an XML document, each record a row.
 */

import { describe, expect, it } from 'vitest';
import { SpreadsheetReader } from '../src/adapters/outbound/sheets/SpreadsheetReader.js';

const reader = new SpreadsheetReader();
const bytes = (text: string) => new TextEncoder().encode(text);

async function read(text: string, type: string) {
  const sheets = await reader.read(bytes(text), type);
  if (!sheets.ok) throw new Error(sheets.error.message);
  return sheets.value;
}

async function refusal(text: string, type: string): Promise<string> {
  const sheets = await reader.read(bytes(text), type);
  if (sheets.ok) throw new Error('read what it should refuse');
  return sheets.error.message;
}

describe('the rows of a TSV', () => {
  it('reads fields between tabs, and a CSV whose header is split by tabs the same way', async () => {
    const tsv = 'Data\tDescrição\tValor\n2026-10-01\tMercado, feira\t12,50\n';
    for (const type of ['text/tab-separated-values', 'text/csv']) {
      const [sheet] = await read(tsv, type);
      expect(sheet?.header).toEqual(['Data', 'Descrição', 'Valor']);
      expect(sheet?.rows).toEqual([['2026-10-01', 'Mercado, feira', '12,50']]);
    }
  });
});

describe('the rows of a JSON', () => {
  it('reads an array of objects, the columns in the order their keys first appear', async () => {
    const [sheet] = await read(
      JSON.stringify([
        { date: '2026-10-01', amount: 12.5 },
        { date: '2026-10-02', paid: true, tags: ['food', 'home'] },
      ]),
      'application/json',
    );
    expect(sheet?.header).toEqual(['date', 'amount', 'paid', 'tags']);
    expect(sheet?.rows).toEqual([
      ['2026-10-01', 12.5, null, null],
      ['2026-10-02', null, true, 'food, home'],
    ]);
  });

  it('reads an array of arrays under its header, and each array an object holds as a sheet', async () => {
    const [grid] = await read('[["a","b"],[1,2]]', 'application/json');
    expect(grid).toMatchObject({ header: ['a', 'b'], rows: [[1, 2]] });
    const sheets = await read(
      JSON.stringify({ meta: { v: 1 }, october: [{ a: 1 }], november: [{ a: 2 }] }),
      'application/json',
    );
    expect(sheets.map((sheet) => sheet.name)).toEqual(['october', 'november']);
  });

  it('refuses what holds no rows, and what is not JSON, saying why', async () => {
    expect(await refusal('{"a": 1}', 'application/json')).toContain('array of objects');
    expect(await refusal('[1, 2]', 'application/json')).toContain('array of objects');
    expect(await refusal('[{"a": 1}', 'application/json')).toContain('cannot be read');
  });
});

describe('the rows of an XML document', () => {
  it('reads each record of the root as a row, its fields from children and attributes', async () => {
    const xml = `<?xml version="1.0" encoding="UTF-8"?>
<!-- exported -->
<despesas xmlns="urn:x">
  <despesa id="1">
    <data>2026-10-01</data>
    <descricao><![CDATA[Mercado & feira]]></descricao>
    <valor>12.50</valor>
  </despesa>
  <despesa id="2">
    <data>2026-10-02</data>
    <descricao>Farm&#225;cia &amp; cia</descricao>
    <valor/>
    <tag>saude</tag><tag>casa</tag>
  </despesa>
</despesas>`;
    const [sheet] = await read(xml, 'application/xml');
    expect(sheet?.name).toBe('despesas');
    expect(sheet?.header).toEqual(['id', 'data', 'descricao', 'valor', 'tag']);
    expect(sheet?.rows).toEqual([
      ['1', '2026-10-01', 'Mercado & feira', '12.50', null],
      ['2', '2026-10-02', 'Farmácia & cia', null, 'saude, casa'],
    ]);
  });

  it('goes through a root that only wraps the records, and reads a single record', async () => {
    const [wrapped] = await read(
      '<export><rows><row><a>1</a></row><row><a>2</a></row></rows></export>',
      'application/xml',
    );
    expect(wrapped).toMatchObject({ name: 'rows', header: ['a'], rows: [['1'], ['2']] });
    const [single] = await read('<rows><row><a>1</a><b>x</b></row></rows>', 'application/xml');
    expect(single).toMatchObject({ header: ['a', 'b'], rows: [['1', 'x']] });
  });

  it('refuses a tree in a field, a broken document and one with no records, saying where', async () => {
    expect(
      await refusal(
        '<rows><row><a>1</a></row><row><a><b>2</b></a></row></rows>',
        'application/xml',
      ),
    ).toContain('Record 2');
    expect(await refusal('<rows><row><a>1</row></rows>', 'application/xml')).toContain(
      'closes <row>',
    );
    expect(await refusal('<rows><row>', 'application/xml')).toContain('never closes');
    expect(await refusal('<rows/>', 'application/xml')).toContain('no records');
  });

  it('reads a field named as a property of every object like any other', async () => {
    const [sheet] = await read(
      '<rows><row><__proto__>a</__proto__><constructor>b</constructor></row></rows>',
      'application/xml',
    );
    expect(sheet?.header).toEqual(['__proto__', 'constructor']);
    expect(sheet?.rows).toEqual([['a', 'b']]);
    const [json] = await read('[{"__proto__": "a", "b": 1}]', 'application/json');
    expect(json?.header).toEqual(['__proto__', 'b']);
  });

  it('skips a DOCTYPE without expanding it, and refuses a broken one at once, however long', async () => {
    const [sheet] = await read(
      '<!DOCTYPE rows [<!ENTITY x "boom">]><rows><row><a>&x;</a></row></rows>',
      'application/xml',
    );
    expect(sheet?.rows).toEqual([['&x;']]);
    const started = Date.now();
    expect(await refusal(`<!DOCTYPE ${'['.repeat(200_000)}`, 'application/xml')).toContain(
      'cannot be read',
    );
    expect(Date.now() - started).toBeLessThan(2_000);
  });
});
