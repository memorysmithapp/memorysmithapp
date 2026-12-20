/**
 * The Tables of a notebook, end to end over HTTP (#366): a schema in JSON
 * Schema, rows checked against it, a key that makes an upsert, a filter in the
 * search language, and a schema change that never leaves a row invalid.
 */

import { readFileSync } from 'node:fs';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { DomainError, err } from '@memorysmithapp/kernel';
import { InMemoryTableRepository } from '@memorysmithapp/svc-knowledge/adapters/memory';
import {
  notebookTableSchema,
  rowsWrittenSchema,
  tableListSchema,
  tablePageSchema,
} from '@memorysmithapp/contracts';
import { buildTestApp } from './wiring.js';

type App = ReturnType<typeof buildTestApp>;
let harness: App;

const TOKEN = 'token-owner';

beforeEach(async () => {
  harness = buildTestApp();
  harness.verifier.issue(TOKEN, { sub: 'user-owner', email: 'owner@example.com' });
  const created = await harness.app.request('/access/subscriptions', {
    method: 'POST',
    headers: { authorization: `Bearer ${TOKEN}`, 'content-type': 'application/json' },
    body: JSON.stringify({}),
  });
  const { subscriptionId } = (await created.json()) as { subscriptionId: string };
  harness.verifier.issue('platform-token', {
    sub: 'platform-admin',
    email: 'admin@memorysmith.app',
    groups: ['platform-admin'],
  });
  await harness.app.request(`/access/platform/subscriptions/${subscriptionId}/approve`, {
    method: 'POST',
    headers: { authorization: 'Bearer platform-token', 'content-type': 'application/json' },
    body: JSON.stringify({ status: 'active' }),
  });
  harness.verifier.issue(TOKEN, {
    sub: 'user-owner',
    email: 'owner@example.com',
    subscription_id: subscriptionId,
    subscription_status: 'active',
  });
});

async function call(
  path: string,
  init: { method?: string; body?: unknown } = {},
): Promise<Response> {
  return harness.app.request(path, {
    method: init.method ?? 'GET',
    headers: { authorization: `Bearer ${TOKEN}`, 'content-type': 'application/json' },
    ...(init.body === undefined ? {} : { body: JSON.stringify(init.body) }),
  });
}

async function seedNotebook(): Promise<string> {
  const response = await call('/knowledge/notebooks', {
    method: 'POST',
    body: { name: 'Finanças', description: 'Os gastos da casa' },
  });
  return ((await response.json()) as { notebookId: string }).notebookId;
}

const EXPENSES = {
  type: 'object',
  properties: {
    date: { type: 'string', format: 'date' },
    description: { type: 'string', description: 'What was bought' },
    amount: { type: 'number', minimum: 0 },
    status: { type: 'string', enum: ['pending', 'paid', 'cancelled'], default: 'pending' },
    tags: { type: 'array', items: { type: 'string' } },
  },
  required: ['date', 'description', 'amount'],
  additionalProperties: false,
};

async function createExpenses(notebookId: string, key: string[] | null = null): Promise<string> {
  const response = await call(`/knowledge/notebooks/${notebookId}/tables`, {
    method: 'POST',
    body: { name: 'expenses', description: 'Every expense of the house', schema: EXPENSES, key },
  });
  expect(response.status).toBe(201);
  return notebookTableSchema.parse(await response.json()).tableId;
}

const rows = (notebookId: string, table: string) =>
  `/knowledge/notebooks/${notebookId}/tables/${table}/rows`;
const query = async (notebookId: string, table: string, body: Record<string, unknown> = {}) =>
  tablePageSchema.parse(
    await (
      await call(`/knowledge/notebooks/${notebookId}/tables/${table}/query`, {
        method: 'POST',
        body,
      })
    ).json(),
  );

describe('a notebook keeps tables', () => {
  it('creates one from JSON Schema and gives the schema back as it was declared', async () => {
    const notebookId = await seedNotebook();
    await createExpenses(notebookId);

    const listed = tableListSchema.parse(
      await (await call(`/knowledge/notebooks/${notebookId}/tables`)).json(),
    );
    // The table it created, then the system table every notebook has (#517).
    expect(listed.tables.map((each) => [each.name, each.system])).toEqual([
      ['expenses', false],
      ['system-notes', true],
    ]);
    const [table] = listed.tables;
    expect(table?.name).toBe('expenses');
    expect(table?.schema['required']).toEqual(['date', 'description', 'amount']);
    expect((table?.schema['properties'] as Record<string, unknown>)['status']).toEqual({
      type: 'string',
      enum: ['pending', 'paid', 'cancelled'],
      default: 'pending',
    });
  });

  it('refuses a keyword outside the subset, naming it', async () => {
    const notebookId = await seedNotebook();
    const response = await call(`/knowledge/notebooks/${notebookId}/tables`, {
      method: 'POST',
      body: {
        name: 'codes',
        schema: { type: 'object', properties: { code: { type: 'string', pattern: '^[A-Z]+$' } } },
      },
    });
    expect(response.status).toBe(400);
    expect(((await response.json()) as { message: string }).message).toContain('"pattern"');
  });

  it('holds one table of each name, whatever its case', async () => {
    const notebookId = await seedNotebook();
    await createExpenses(notebookId);
    const response = await call(`/knowledge/notebooks/${notebookId}/tables`, {
      method: 'POST',
      body: { name: 'Expenses', schema: EXPENSES },
    });
    expect(response.status).toBe(409);
  });
});

describe('the rows of a table', () => {
  it('are checked against the schema, all or nothing, the defaults filled in', async () => {
    const notebookId = await seedNotebook();
    await createExpenses(notebookId);

    const refused = await call(rows(notebookId, 'expenses'), {
      method: 'POST',
      body: {
        rows: [
          { date: '2026-10-01', description: 'Market', amount: 120.5 },
          { date: '2026-10-02', description: 'Pharmacy', amount: -3 },
        ],
      },
    });
    expect(refused.status).toBe(400);
    expect(((await refused.json()) as { message: string }).message).toContain('Row 2');
    expect((await query(notebookId, 'expenses')).total).toBe(0);

    const written = await call(rows(notebookId, 'expenses'), {
      method: 'POST',
      body: { rows: [{ date: '2026-10-01', description: 'Market', amount: 120.5 }] },
    });
    expect(written.status).toBe(201);
    const page = await query(notebookId, 'expenses');
    expect(page.rows[0]?.values).toEqual({
      date: '2026-10-01',
      description: 'Market',
      amount: 120.5,
      status: 'pending',
    });
  });

  it('keeps a number with every digit it was written with', async () => {
    const notebookId = await seedNotebook();
    await createExpenses(notebookId);
    await call(rows(notebookId, 'expenses'), {
      method: 'POST',
      body: {
        rows: [
          { date: '2026-10-01', description: 'Bond', amount: '12345678901234567890.123456789' },
        ],
      },
    });
    const page = await query(notebookId, 'expenses');
    expect(page.rows[0]?.values['amount']).toBe('12345678901234567890.123456789');
  });

  it('upserts by key, so reading the same statement twice duplicates nothing', async () => {
    const notebookId = await seedNotebook();
    await createExpenses(notebookId, ['date', 'description']);
    const statement = [
      { date: '2026-10-01', description: 'Market', amount: 120.5 },
      { date: '2026-10-02', description: 'Pharmacy', amount: 30 },
    ];
    await call(rows(notebookId, 'expenses'), { method: 'POST', body: { rows: statement } });

    const again = await call(rows(notebookId, 'expenses'), {
      method: 'POST',
      body: { rows: statement },
    });
    expect(again.status).toBe(409);

    const upserted = rowsWrittenSchema.parse(
      await (
        await call(rows(notebookId, 'expenses'), {
          method: 'POST',
          body: {
            mode: 'upsert',
            rows: [...statement, { date: '2026-10-03', description: 'Bakery', amount: 12 }],
          },
        })
      ).json(),
    );
    expect(upserted.inserted).toHaveLength(1);
    expect(upserted.updated).toHaveLength(2);
    expect((await query(notebookId, 'expenses')).total).toBe(3);
  });

  it('updates and deletes rows named by their key, and never sets a column of the key', async () => {
    const notebookId = await seedNotebook();
    await createExpenses(notebookId, ['date', 'description']);
    await call(rows(notebookId, 'expenses'), {
      method: 'POST',
      body: { rows: [{ date: '2026-10-01', description: 'Market', amount: 120.5 }] },
    });
    const key = { date: '2026-10-01', description: 'Market' };

    const paid = await call(rows(notebookId, 'expenses'), {
      method: 'PATCH',
      body: { updates: [{ target: { key }, set: { status: 'paid' } }] },
    });
    expect(paid.status).toBe(200);
    expect((await query(notebookId, 'expenses')).rows[0]?.values['status']).toBe('paid');

    const rekeyed = await call(rows(notebookId, 'expenses'), {
      method: 'PATCH',
      body: { updates: [{ target: { key }, set: { description: 'Supermarket' } }] },
    });
    expect(rekeyed.status).toBe(400);

    const deleted = await call(`${rows(notebookId, 'expenses')}/delete`, {
      method: 'POST',
      body: { targets: [{ key }] },
    });
    expect(deleted.status).toBe(200);
    expect((await query(notebookId, 'expenses')).total).toBe(0);
  });

  it('are filtered in the search language, sorted and paged', async () => {
    const notebookId = await seedNotebook();
    await createExpenses(notebookId);
    await call(rows(notebookId, 'expenses'), {
      method: 'POST',
      body: {
        rows: [
          { date: '2026-09-30', description: 'Rent', amount: 2000, status: 'paid' },
          { date: '2026-10-01', description: 'Market', amount: 120.5 },
          { date: '2026-10-15', description: 'Farmácia', amount: 30, tags: ['health'] },
          { date: '2026-10-31', description: 'Gym', amount: 99, status: 'cancelled' },
        ],
      },
    });

    const october = await query(notebookId, 'expenses', {
      where: 'date:2026-10 -status:cancelled',
      sort: [{ column: 'amount', direction: 'desc' }],
    });
    expect(october.rows.map((row) => row.values['description'])).toEqual(['Market', 'Farmácia']);

    expect((await query(notebookId, 'expenses', { where: 'farmacia' })).total).toBe(1);
    expect((await query(notebookId, 'expenses', { where: 'amount:>=100' })).total).toBe(2);
    expect((await query(notebookId, 'expenses', { where: 'date:<=2026-10' })).total).toBe(4);
    const second = await query(notebookId, 'expenses', { pageSize: 3, page: 2 });
    expect(second.rows).toHaveLength(1);
    expect(second.total).toBe(4);

    const unknown = await call(`/knowledge/notebooks/${notebookId}/tables/expenses/query`, {
      method: 'POST',
      body: { where: 'category:food' },
    });
    expect(unknown.status).toBe(400);
  });
});

describe('a schema change', () => {
  it('converts every row or changes nothing, naming the rows that do not fit', async () => {
    const notebookId = await seedNotebook();
    const created = await call(`/knowledge/notebooks/${notebookId}/tables`, {
      method: 'POST',
      body: {
        name: 'readings',
        schema: { type: 'object', properties: { value: { type: 'string' } } },
      },
    });
    expect(created.status).toBe(201);
    await call(rows(notebookId, 'readings'), {
      method: 'POST',
      body: { rows: [{ value: '12' }, { value: 'n/a' }] },
    });

    const refused = await call(`/knowledge/notebooks/${notebookId}/tables/readings`, {
      method: 'PATCH',
      body: { changes: [{ op: 'change-column', column: 'value', schema: { type: 'number' } }] },
    });
    expect(refused.status).toBe(400);
    expect(((await refused.json()) as { message: string }).message).toContain('1 rows do not fit');

    const page = await query(notebookId, 'readings');
    const bad = page.rows.find((row) => row.values['value'] === 'n/a');
    await call(`${rows(notebookId, 'readings')}/delete`, {
      method: 'POST',
      body: { targets: [{ rowId: bad?.rowId }] },
    });
    const converted = await call(`/knowledge/notebooks/${notebookId}/tables/readings`, {
      method: 'PATCH',
      body: {
        changes: [
          { op: 'change-column', column: 'value', schema: { type: 'number' } },
          { op: 'rename-column', column: 'value', to: 'reading' },
          { op: 'add-column', name: 'unit', schema: { type: 'string', default: 'kWh' } },
        ],
      },
    });
    expect(converted.status).toBe(200);
    expect((await query(notebookId, 'readings')).rows[0]?.values).toEqual({
      reading: 12,
      unit: 'kWh',
    });
  });

  it('refuses a required column with no default over rows that would have no value', async () => {
    const notebookId = await seedNotebook();
    await createExpenses(notebookId);
    await call(rows(notebookId, 'expenses'), {
      method: 'POST',
      body: { rows: [{ date: '2026-10-01', description: 'Market', amount: 1 }] },
    });
    const refused = await call(`/knowledge/notebooks/${notebookId}/tables/expenses`, {
      method: 'PATCH',
      body: {
        changes: [{ op: 'add-column', name: 'payer', schema: { type: 'string' }, required: true }],
      },
    });
    expect(refused.status).toBe(400);
  });

  it('sets a key only when no two rows share it', async () => {
    const notebookId = await seedNotebook();
    await createExpenses(notebookId);
    await call(rows(notebookId, 'expenses'), {
      method: 'POST',
      body: {
        rows: [
          { date: '2026-10-01', description: 'Market', amount: 1 },
          { date: '2026-10-01', description: 'Market', amount: 2 },
        ],
      },
    });
    const refused = await call(`/knowledge/notebooks/${notebookId}/tables/expenses`, {
      method: 'PATCH',
      body: { changes: [{ op: 'set-key', columns: ['date', 'description'] }] },
    });
    expect(refused.status).toBe(409);

    const keyed = await call(`/knowledge/notebooks/${notebookId}/tables/expenses`, {
      method: 'PATCH',
      body: { changes: [{ op: 'set-key', columns: ['date', 'description', 'amount'] }] },
    });
    expect(keyed.status).toBe(200);
    expect((await query(notebookId, 'expenses')).total).toBe(2);
  });

  it('reaches a table whose name holds %, by its address encoded once, and never answers 500 (#617)', async () => {
    const notebookId = await seedNotebook();
    for (const name of ['100%', 'a%2Fb', 'taxa % ao mês']) {
      const created = await call(`/knowledge/notebooks/${notebookId}/tables`, {
        method: 'POST',
        body: { name, schema: { type: 'object', properties: { a: { type: 'string' } } } },
      });
      expect(created.status, name).toBe(201);
      const address = `/knowledge/notebooks/${notebookId}/tables/${encodeURIComponent(name)}`;
      const read = await call(`${address}/query`, { method: 'POST', body: {} });
      expect(read.status, name).toBe(200);
      expect(((await read.json()) as { table: { name: string } }).table.name).toBe(name);
      expect((await call(address, { method: 'DELETE' })).status, name).toBe(200);
    }
  });

  it('deletes a table for good', async () => {
    const notebookId = await seedNotebook();
    await createExpenses(notebookId);
    const deleted = await call(`/knowledge/notebooks/${notebookId}/tables/expenses`, {
      method: 'DELETE',
    });
    expect(deleted.status).toBe(200);
    expect((await call(`/knowledge/notebooks/${notebookId}/tables/expenses`)).status).toBe(404);
    const again = await call(`/knowledge/notebooks/${notebookId}/tables`, {
      method: 'POST',
      body: { name: 'expenses', schema: EXPENSES },
    });
    expect(again.status).toBe(201);
  });
});

describe('rows from a file the notebook keeps', () => {
  const keep = (notebookId: string, name: string, mimeType: string, bytes: Buffer) =>
    call(`/knowledge/notebooks/${notebookId}/files`, {
      method: 'POST',
      body: { name, mimeType, contentBase64: bytes.toString('base64') },
    });
  const importing = (notebookId: string, body: Record<string, unknown>) =>
    call(`/knowledge/notebooks/${notebookId}/tables/import`, { method: 'POST', body });

  it('proposes a schema out of a CSV written in pt-BR, and writes nothing', async () => {
    const notebookId = await seedNotebook();
    const csv =
      '﻿Data;Descrição;Valor;Situação\n01/10/2026;Mercado;"1.250,75";pago\n15/10/2026;Farmácia;30;pendente\n';
    expect((await keep(notebookId, 'extrato.csv', 'text/csv', Buffer.from(csv))).status).toBe(201);

    const proposed = (await (await importing(notebookId, { file: 'extrato.csv' })).json()) as {
      proposal: {
        rows: number;
        schema: Record<string, unknown>;
        columns: unknown[];
        sample: unknown[];
      };
    };
    expect(proposed.proposal.rows).toBe(2);
    expect(proposed.proposal.schema['properties']).toEqual({
      Data: { type: 'string', format: 'date' },
      Descrição: { type: 'string' },
      Valor: { type: 'number' },
      Situação: { type: 'string' },
    });
    expect(
      tableListSchema
        .parse(await (await call(`/knowledge/notebooks/${notebookId}/tables`)).json())
        .tables.filter((table) => !table.system),
    ).toHaveLength(0);

    await call(`/knowledge/notebooks/${notebookId}/tables`, {
      method: 'POST',
      body: { name: 'extrato', schema: proposed.proposal.schema, key: ['Data', 'Descrição'] },
    });
    const imported = await importing(notebookId, { file: 'extrato.csv', table: 'extrato' });
    expect(imported.status).toBe(201);
    expect(((await imported.json()) as { imported: { inserted: number } }).imported.inserted).toBe(
      2,
    );
    const page = await query(notebookId, 'extrato', {
      sort: [{ column: 'Data', direction: 'asc' }],
    });
    expect(page.rows[0]?.values).toEqual({
      Data: '2026-10-01',
      Descrição: 'Mercado',
      Valor: 1250.75,
      Situação: 'pago',
    });

    const again = await importing(notebookId, {
      file: 'extrato.csv',
      table: 'extrato',
      mode: 'upsert',
    });
    expect(again.status).toBe(201);
    expect((await query(notebookId, 'extrato')).total).toBe(2);
  });

  it('refuses a whole file when one line does not fit, naming it, before writing any', async () => {
    const notebookId = await seedNotebook();
    await keep(notebookId, 'leituras.csv', 'text/csv', Buffer.from('value\n12\nn/a\n13\n'));
    await call(`/knowledge/notebooks/${notebookId}/tables`, {
      method: 'POST',
      body: {
        name: 'leituras',
        schema: { type: 'object', properties: { value: { type: 'number' } } },
      },
    });
    const refused = await importing(notebookId, { file: 'leituras.csv', table: 'leituras' });
    expect(refused.status).toBe(400);
    expect(((await refused.json()) as { message: string }).message).toContain('Line 3');
    expect((await query(notebookId, 'leituras')).total).toBe(0);
  });

  const ledger = (notebookId: string) =>
    call(`/knowledge/notebooks/${notebookId}/tables`, {
      method: 'POST',
      body: {
        name: 'ledger',
        schema: {
          type: 'object',
          properties: { id: { type: 'integer' }, item: { type: 'string' } },
        },
        key: ['id'],
      },
    });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('imports the records of a JSON and of an XML file, each key a column (#615)', async () => {
    const notebookId = await seedNotebook();
    await ledger(notebookId);
    const json = JSON.stringify([
      { id: 1, item: 'Mercado' },
      { id: 2, item: 'Farmácia' },
    ]);
    expect(
      (await keep(notebookId, 'ledger.json', 'application/json', Buffer.from(json))).status,
    ).toBe(201);
    expect((await importing(notebookId, { file: 'ledger.json', table: 'ledger' })).status).toBe(
      201,
    );
    const xml =
      '<?xml version="1.0"?><ledger><entry id="3"><item>Feira &amp; cia</item></entry></ledger>';
    expect((await keep(notebookId, 'ledger.xml', 'text/xml', Buffer.from(xml))).status).toBe(201);
    expect((await importing(notebookId, { file: 'ledger.xml', table: 'ledger' })).status).toBe(201);
    const page = await query(notebookId, 'ledger', { sort: [{ column: 'id', direction: 'asc' }] });
    expect(page.rows.map((row) => row.values)).toEqual([
      { id: 1, item: 'Mercado' },
      { id: 2, item: 'Farmácia' },
      { id: 3, item: 'Feira & cia' },
    ]);
  });

  it('says what an import would do before it writes, and refuses a key the table holds naming its line (#615)', async () => {
    const notebookId = await seedNotebook();
    await ledger(notebookId);
    await keep(notebookId, 'one.csv', 'text/csv', Buffer.from('id,item\n1,Mercado\n'));
    await importing(notebookId, { file: 'one.csv', table: 'ledger' });
    await keep(
      notebookId,
      'two.csv',
      'text/csv',
      Buffer.from('id,item\n2,Feira\n1,Mercado novo\n'),
    );

    const checked = await importing(notebookId, {
      file: 'two.csv',
      table: 'ledger',
      mode: 'upsert',
      dryRun: true,
    });
    expect(checked.status).toBe(200);
    expect(await checked.json()).toEqual({
      checked: { sheet: 'CSV', rows: 2, inserting: 1, updating: 1 },
    });
    expect((await query(notebookId, 'ledger')).total).toBe(1);

    const refused = await importing(notebookId, { file: 'two.csv', table: 'ledger' });
    expect(refused.status).toBe(409);
    expect(((await refused.json()) as { message: string }).message).toContain(
      'already holds the key of line 3',
    );
    expect((await query(notebookId, 'ledger')).total).toBe(1);
  });

  it('takes back every row an import wrote when a write fails midway, the table as it was (#615)', async () => {
    const notebookId = await seedNotebook();
    await ledger(notebookId);
    await keep(notebookId, 'old.csv', 'text/csv', Buffer.from('id,item\n1,antigo\n'));
    await importing(notebookId, { file: 'old.csv', table: 'ledger' });
    const lines = ['id,item', '1,novo', ...Array.from({ length: 119 }, (_, i) => `${i + 2},item`)];
    await keep(notebookId, 'many.csv', 'text/csv', Buffer.from(lines.join('\n')));

    // The third call of 50 fails, after two wrote 100 rows, one of them a change.
    const original = InMemoryTableRepository.prototype.writeRows;
    let calls = 0;
    vi.spyOn(InMemoryTableRepository.prototype, 'writeRows').mockImplementation(function (
      this: InMemoryTableRepository,
      ...args: Parameters<typeof original>
    ) {
      calls += 1;
      if (calls === 3) return Promise.resolve(err(DomainError.conflict('the store went away')));
      return original.apply(this, args);
    });

    const failed = await importing(notebookId, {
      file: 'many.csv',
      table: 'ledger',
      mode: 'upsert',
    });
    expect(failed.status).toBe(409);
    expect(((await failed.json()) as { message: string }).message).toContain(
      'the table is as it was',
    );
    vi.restoreAllMocks();
    const page = await query(notebookId, 'ledger');
    expect(page.total).toBe(1);
    expect(page.rows[0]?.values).toEqual({ id: 1, item: 'antigo' });
  });

  it('refuses a file naming one column twice, keeping no value in silence (#619)', async () => {
    const notebookId = await seedNotebook();
    await ledger(notebookId);
    await keep(notebookId, 'twice.csv', 'text/csv', Buffer.from('id,item,Item\n1,a,b\n'));
    const refused = await importing(notebookId, { file: 'twice.csv', table: 'ledger' });
    expect(refused.status).toBe(400);
    expect(((await refused.json()) as { message: string }).message).toContain(
      '"item" and "Item" both name "item"',
    );
    expect((await query(notebookId, 'ledger')).total).toBe(0);
  });

  it('reads a sheet of an Excel workbook, a date as a date and a formula by its value', async () => {
    const notebookId = await seedNotebook();
    const workbook = readFileSync(new URL('./fixtures/expenses.xlsx', import.meta.url));
    const kept = await keep(
      notebookId,
      'gastos.xlsx',
      'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
      workbook,
    );
    expect(kept.status).toBe(201);
    const proposed = (await (
      await importing(notebookId, { file: 'gastos.xlsx', dryRun: true })
    ).json()) as {
      proposal: { sheet: string; sheets: string[]; schema: Record<string, unknown> };
    };
    expect(proposed.proposal.sheets).toEqual(['Outubro']);
    expect(proposed.proposal.schema['properties']).toEqual({
      Data: { type: 'string', format: 'date' },
      Descrição: { type: 'string' },
      Valor: { type: 'number' },
      Pago: { type: 'boolean' },
    });
    await call(`/knowledge/notebooks/${notebookId}/tables`, {
      method: 'POST',
      body: { name: 'gastos', schema: proposed.proposal.schema },
    });
    await importing(notebookId, { file: 'gastos.xlsx', table: 'gastos', sheet: 'Outubro' });
    const page = await query(notebookId, 'gastos', { where: 'Pago:false' });
    expect(page.rows[0]?.values).toEqual({
      Data: '2026-10-15',
      Descrição: 'Farmácia',
      Valor: 30,
      Pago: false,
    });
  });
});

describe('the tables of a notebook in a transfer (RN-PRT-057)', () => {
  const exportOf = async (notebookId: string, selection: Record<string, unknown> | null) => {
    const started = await call(`/portability/notebooks/${notebookId}/export`, {
      method: 'POST',
      body: selection ? { selection } : {},
    });
    return ((await started.json()) as { transferId: string }).transferId;
  };
  const importInPlace = async (transferId: string, name: string) => {
    const copied = await call('/portability/imports/from-export', {
      method: 'POST',
      body: { transferId },
    });
    const { uploadKey } = (await copied.json()) as { uploadKey: string };
    const started = await call('/portability/imports/apply', {
      method: 'POST',
      body: { uploadKey, name },
    });
    const { transferId: job } = (await started.json()) as { transferId: string };
    return (await (await call(`/portability/transfers/${job}`)).json()) as {
      status: string;
      notebookId: string;
      failure: string | null;
    };
  };

  it('carries every table with its rows, and brings them back as they were', async () => {
    const notebookId = await seedNotebook();
    await createExpenses(notebookId, ['date', 'description']);
    await call(rows(notebookId, 'expenses'), {
      method: 'POST',
      body: {
        rows: [
          {
            date: '2026-10-01',
            description: 'Market',
            amount: '12345678901234567890.5',
            tags: ['food'],
          },
          { date: '2026-10-02', description: 'Pharmacy', amount: 30, status: 'paid' },
        ],
      },
    });

    const job = await importInPlace(await exportOf(notebookId, null), 'Finanças, de volta');
    expect(job.status).toBe('ready');
    const back = tableListSchema.parse(
      await (await call(`/knowledge/notebooks/${job.notebookId}/tables`)).json(),
    );
    // The system table did not travel: the notebook that received the notes has its own.
    expect(back.tables.map((table) => [table.name, table.key])).toEqual([
      ['expenses', ['date', 'description']],
      ['system-notes', ['note']],
    ]);
    const page = await query(job.notebookId, 'expenses', {
      sort: [{ column: 'date', direction: 'asc' }],
    });
    expect(page.rows.map((row) => row.values)).toEqual([
      {
        date: '2026-10-01',
        description: 'Market',
        amount: '12345678901234567890.5',
        status: 'pending',
        tags: ['food'],
      },
      { date: '2026-10-02', description: 'Pharmacy', amount: 30, status: 'paid' },
    ]);
  });

  it('carries a table with its schema alone, or leaves it out, as each transfer chooses', async () => {
    const notebookId = await seedNotebook();
    await createExpenses(notebookId);
    await call(`/knowledge/notebooks/${notebookId}/tables`, {
      method: 'POST',
      body: {
        name: 'private',
        schema: { type: 'object', properties: { secret: { type: 'string' } } },
      },
    });
    await call(rows(notebookId, 'expenses'), {
      method: 'POST',
      body: { rows: [{ date: '2026-10-01', description: 'Market', amount: 1 }] },
    });

    const transfer = await exportOf(notebookId, {
      guidance: true,
      folders: [],
      templates: [],
      notes: [],
      tables: [{ name: 'expenses', rows: false }],
    });
    const job = await importInPlace(transfer, 'Finanças, só o schema');
    expect(job.status).toBe('ready');
    const back = tableListSchema.parse(
      await (await call(`/knowledge/notebooks/${job.notebookId}/tables`)).json(),
    );
    expect(back.tables.map((table) => table.name)).toEqual(['expenses', 'system-notes']);
    expect((await query(job.notebookId, 'expenses')).total).toBe(0);
    // The notebook the transfer came from is as it was.
    expect((await query(notebookId, 'expenses')).total).toBe(1);
  });
});

describe('the rows of a table, added up (#368)', () => {
  it('sums exactly, counts and averages, over the filter and by group or period', async () => {
    const notebookId = await seedNotebook();
    await createExpenses(notebookId);
    await call(rows(notebookId, 'expenses'), {
      method: 'POST',
      body: {
        rows: [
          { date: '2026-09-30', description: 'Rent', amount: 2000, status: 'paid' },
          { date: '2026-10-01', description: 'Market', amount: 0.1 },
          { date: '2026-10-15', description: 'Pharmacy', amount: 0.2, status: 'paid' },
          { date: '2026-10-31', description: 'Gym', amount: 99, status: 'cancelled' },
        ],
      },
    });

    const whole = await query(notebookId, 'expenses', {
      where: '-status:cancelled',
      aggregate: { measures: ['sum(amount)', 'count()', 'max(date)'] },
    });
    // 2000 + 0.1 + 0.2 is 2000.3, and never 2000.3000000000002.
    expect(whole.groups).toEqual([{ key: null, values: [2000.3, 3, '2026-10-15'] }]);

    const monthly = await query(notebookId, 'expenses', {
      aggregate: { group: 'date:month', measures: ['sum(amount)', 'avg(amount)'] },
    });
    expect(monthly.groups).toEqual([
      { key: '2026-09', values: [2000, 2000] },
      { key: '2026-10', values: [99.3, 33.1] },
    ]);

    const byStatus = await query(notebookId, 'expenses', {
      aggregate: { group: 'status', measures: ['count()'] },
    });
    expect(byStatus.groups?.map((group) => [group.key, group.values[0]])).toEqual([
      ['cancelled', 1],
      ['paid', 2],
      ['pending', 1],
    ]);

    const refused = await call(`/knowledge/notebooks/${notebookId}/tables/expenses/query`, {
      method: 'POST',
      body: { aggregate: { measures: ['sum(description)'] } },
    });
    expect(refused.status).toBe(400);
  });
});

describe('a group with no value of the column measured (#717)', () => {
  it('sums to nothing, so a chart leaves a gap; a filter keeping no row still sums to zero', async () => {
    const notebookId = await seedNotebook();
    const created = await call(`/knowledge/notebooks/${notebookId}/tables`, {
      method: 'POST',
      body: {
        name: 'readings',
        schema: {
          type: 'object',
          properties: { month: { type: 'string', format: 'date' }, value: { type: 'number' } },
          required: ['month'],
        },
      },
    });
    expect(created.status).toBe(201);
    await call(rows(notebookId, 'readings'), {
      method: 'POST',
      body: {
        rows: [
          { month: '2026-01-01', value: 5 },
          { month: '2026-02-01' },
          { month: '2026-03-01', value: 7 },
        ],
      },
    });

    const monthly = await query(notebookId, 'readings', {
      aggregate: { group: 'month:month', measures: ['sum(value)', 'avg(value)', 'count()'] },
    });
    expect(monthly.groups).toEqual([
      { key: '2026-01', values: [5, 5, 1] },
      { key: '2026-02', values: [null, null, 1] },
      { key: '2026-03', values: [7, 7, 1] },
    ]);

    const none = await query(notebookId, 'readings', {
      where: 'month:2025',
      aggregate: { measures: ['sum(value)'] },
    });
    expect(none.groups).toEqual([{ key: null, values: [0] }]);
  });
});

describe('the dashboards of a notebook in a transfer (RN-PRT-072)', () => {
  const dashboardOver = (table: string) => ({
    components: [{ type: 'kpi', source: { table, measure: 'count()' } }],
  });
  const transfer = async (notebookId: string, tables?: Array<{ name: string; rows: boolean }>) => {
    const started = await call(`/portability/notebooks/${notebookId}/export`, {
      method: 'POST',
      body: tables ? { tables } : {},
    });
    const { transferId } = (await started.json()) as { transferId: string };
    const copied = await call('/portability/imports/from-export', {
      method: 'POST',
      body: { transferId },
    });
    const { uploadKey } = (await copied.json()) as { uploadKey: string };
    const applied = await call('/portability/imports/apply', {
      method: 'POST',
      body: { uploadKey, name: `De volta ${transferId.slice(-6)}` },
    });
    const job = ((await applied.json()) as { transferId: string }).transferId;
    return (await (await call(`/portability/transfers/${job}`)).json()) as {
      status: string;
      notebookId: string;
    };
  };
  const names = async (notebookId: string) =>
    (
      (await (await call(`/knowledge/notebooks/${notebookId}/dashboards`)).json()) as {
        dashboards: Array<{ name: string }>;
      }
    ).dashboards.map((each) => each.name);

  it('goes with its tables, and stays behind with a table left out', async () => {
    const notebookId = await seedNotebook();
    await createExpenses(notebookId);
    await call(`/knowledge/notebooks/${notebookId}/dashboards`, {
      method: 'POST',
      body: { name: 'Gastos', definition: dashboardOver('expenses') },
    });

    const whole = await transfer(notebookId);
    expect(whole.status).toBe('ready');
    expect(await names(whole.notebookId)).toEqual(['Gastos']);

    const schemaAlone = await transfer(notebookId, [{ name: 'expenses', rows: false }]);
    expect(await names(schemaAlone.notebookId)).toEqual(['Gastos']);

    const without = await transfer(notebookId, []);
    expect(without.status).toBe('ready');
    expect(await names(without.notebookId)).toEqual([]);
  });

  it('goes only when it is chosen, by name, on the way out and on the way in (#399)', async () => {
    const notebookId = await seedNotebook();
    await createExpenses(notebookId);
    for (const name of ['Gastos', 'Resumo']) {
      await call(`/knowledge/notebooks/${notebookId}/dashboards`, {
        method: 'POST',
        body: { name, definition: dashboardOver('expenses') },
      });
    }
    // Out: a part of the notebook, its table and one of its dashboards.
    const started = await call(`/portability/notebooks/${notebookId}/export`, {
      method: 'POST',
      body: {
        selection: {
          guidance: true,
          folders: [],
          templates: [],
          notes: [],
          tables: [{ name: 'expenses', rows: true }],
          dashboards: ['Resumo'],
        },
      },
    });
    const { transferId } = (await started.json()) as { transferId: string };
    const copied = await call('/portability/imports/from-export', {
      method: 'POST',
      body: { transferId },
    });
    const { uploadKey } = (await copied.json()) as { uploadKey: string };
    const back = async (dashboards?: string[]) => {
      const { uploadKey: key } = (await (
        await call('/portability/imports/from-export', { method: 'POST', body: { transferId } })
      ).json()) as { uploadKey: string };
      const applied = await call('/portability/imports/apply', {
        method: 'POST',
        body: {
          uploadKey: key,
          name: `Escolhido ${Math.random().toString(36).slice(2, 8)}`,
          ...(dashboards
            ? {
                selection: {
                  guidance: true,
                  folders: [],
                  templates: [],
                  notes: [],
                  dashboards,
                },
              }
            : {}),
        },
      });
      const job = ((await applied.json()) as { transferId: string }).transferId;
      return (await (await call(`/portability/transfers/${job}`)).json()) as {
        status: string;
        notebookId: string;
      };
    };
    expect(uploadKey).toBeTruthy();

    const whole = await back();
    expect(whole.status).toBe('ready');
    expect(await names(whole.notebookId)).toEqual(['Resumo']);

    // In: the archive offers Resumo, and choosing none of its dashboards brings none.
    const none = await back([]);
    expect(none.status).toBe('ready');
    expect(await names(none.notebookId)).toEqual([]);
  });

  it('stays behind when its table is already gone, and the transfer still ends', async () => {
    const notebookId = await seedNotebook();
    await createExpenses(notebookId);
    await call(`/knowledge/notebooks/${notebookId}/dashboards`, {
      method: 'POST',
      body: { name: 'Gastos', definition: dashboardOver('expenses') },
    });
    await call(`/knowledge/notebooks/${notebookId}/tables/expenses`, { method: 'DELETE' });
    const job = await transfer(notebookId);
    expect(job.status).toBe('ready');
    expect(await names(job.notebookId)).toEqual([]);
  });
});
