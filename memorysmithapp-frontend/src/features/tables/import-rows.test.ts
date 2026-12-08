/**
 * The import of rows from a file into a table, from the Tables page (#615):
 * the type the file is read as, the name it is kept under, and the steps the
 * dialog takes — keep, check, import.
 */

import { describe, expect, it, vi } from 'vitest';
import type { AttachPorts } from '../note/attach';
import {
  checkImport,
  freeName,
  ImportFileRefusal,
  importTypeOf,
  keepForImport,
  runImport,
  type ImportPorts,
} from './import-rows';

describe('the file of an import', () => {
  it('is read by the end of its name, an old Excel file and anything else refused', () => {
    expect(importTypeOf('extrato.CSV')).toBe('text/csv');
    expect(importTypeOf('leituras.tsv')).toBe('text/tab-separated-values');
    expect(importTypeOf('gastos.xlsx')).toBe(
      'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    );
    expect(importTypeOf('rows.json')).toBe('application/json');
    expect(importTypeOf('rows.xml')).toBe('application/xml');
    expect(importTypeOf('gastos.xls')).toBe('OLD_EXCEL');
    expect(importTypeOf('notes.pdf')).toBe('UNKNOWN_TYPE');
    expect(importTypeOf('README')).toBe('UNKNOWN_TYPE');
  });

  it('is kept under its own name, or the first one free, compared as the notebook compares', () => {
    expect(freeName('gastos.csv', ['outro.csv'])).toBe('gastos.csv');
    expect(freeName('gastos.csv', ['Gastos.csv', 'gastos (2).csv'])).toBe('gastos (3).csv');
    expect(freeName('dados', ['dados'])).toBe('dados (2)');
  });
});

describe('the steps of an import', () => {
  const finished = {
    fileId: '01J8X2K9QZ3M4N5P6R7S8T9V0A',
    name: 'gastos (2).csv',
  };

  function ports(): ImportPorts & { begun: unknown[] } {
    const begun: unknown[] = [];
    const attach: AttachPorts = {
      hash: async () => 'a'.repeat(64),
      open: async () => [],
      begin: async (input) => {
        begun.push(input);
        return {
          transfer: { transferId: 't1', upload: { partCount: 1 } },
          targets: [{ part: 1, url: 'https://store/part1' }],
        } as never;
      },
      put: async () => undefined,
      status: async () => ({ transfer: { transferId: 't1' }, targets: [] }) as never,
      finish: async () => ({ file: finished }) as never,
      discard: async () => undefined,
    };
    return {
      begun,
      attach,
      fileNames: async () => ['gastos.csv'],
      importRows: vi.fn(async (body) =>
        body.dryRun
          ? { checked: { sheet: 'CSV', rows: 2, inserting: 1, updating: 1 } }
          : { imported: { operationId: 'op', sheet: 'CSV', inserted: 1, updated: 1 } },
      ),
    };
  }

  it('keeps the file under a free name and the type its name says, whatever the browser called it', async () => {
    const given = ports();
    const file = new File(['date,amount\n2026-10-01,12\n'], 'gastos.csv', {
      type: 'application/vnd.ms-excel',
    });
    await keepForImport(given, { notebookId: 'nb', file, purpose: 'rows' });
    expect(given.begun[0]).toMatchObject({ name: 'gastos (2).csv', mimeType: 'text/csv' });
  });

  it('refuses an old Excel file and an empty one before sending anything', async () => {
    const given = ports();
    await expect(
      keepForImport(given, {
        notebookId: 'nb',
        file: new File(['x'], 'old.xls'),
        purpose: 'rows',
      }),
    ).rejects.toEqual(new ImportFileRefusal('OLD_EXCEL'));
    await expect(
      keepForImport(given, { notebookId: 'nb', file: new File([], 'a.csv'), purpose: 'rows' }),
    ).rejects.toEqual(new ImportFileRefusal('EMPTY'));
    expect(given.begun).toEqual([]);
  });

  it('checks without writing, then imports what was checked', async () => {
    const given = ports();
    const input = { file: 'gastos (2).csv', table: 'gastos', mode: 'upsert' as const };
    expect(await checkImport(given, input)).toEqual({
      sheet: 'CSV',
      rows: 2,
      inserting: 1,
      updating: 1,
    });
    expect(await runImport(given, input)).toEqual({ inserted: 1, updated: 1 });
    expect(vi.mocked(given.importRows).mock.calls.map(([body]) => body.dryRun)).toEqual([
      true,
      false,
    ]);
  });
});
