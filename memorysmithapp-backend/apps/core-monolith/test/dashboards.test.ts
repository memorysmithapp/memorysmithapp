/**
 * The Dashboards of a notebook, end to end over HTTP (#368): a definition
 * checked against the tables it draws from, data computed from them each time
 * it is read under the periods chosen, and a table renamed or deleted
 * afterwards said in place of the components that drew from it.
 */

import { beforeEach, describe, expect, it } from 'vitest';
import { dashboardDataSchema, notebookDashboardSchema } from '@memorysmithapp/contracts';
import { buildTestApp } from './wiring.js';

type App = ReturnType<typeof buildTestApp>;
let harness: App;
let notebookId: string;
const TOKEN = 'token-owner';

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

beforeEach(async () => {
  harness = buildTestApp();
  harness.verifier.issue(TOKEN, { sub: 'user-owner', email: 'owner@example.com' });
  const created = await call('/access/subscriptions', { method: 'POST', body: {} });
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
  notebookId = (
    (await (
      await call('/knowledge/notebooks', {
        method: 'POST',
        body: { name: 'Casa', description: 'A casa' },
      })
    ).json()) as {
      notebookId: string;
    }
  ).notebookId;
  await call(`/knowledge/notebooks/${notebookId}/tables`, {
    method: 'POST',
    body: {
      name: 'gastos',
      schema: {
        type: 'object',
        properties: {
          data: { type: 'string', format: 'date' },
          categoria: { type: 'string' },
          valor: { type: 'number' },
          status: { type: 'string', enum: ['pendente', 'pago'] },
        },
      },
    },
  });
  await call(`/knowledge/notebooks/${notebookId}/tables/gastos/rows`, {
    method: 'POST',
    body: {
      rows: [
        { data: '2026-09-30', categoria: 'casa', valor: 2000, status: 'pago' },
        { data: '2026-10-01', categoria: 'mercado', valor: 120.5, status: 'pago' },
        { data: '2026-10-15', categoria: 'saúde', valor: 30, status: 'pendente' },
        { data: '2026-10-20', categoria: 'mercado', valor: 79.5, status: 'pendente' },
      ],
    },
  });
});

const DEFINITION = {
  layout: 'header-two-columns',
  refreshSeconds: 60,
  filters: [{ id: 'periodo', type: 'period', column: 'data', label: 'Mês', default: '2026-10' }],
  components: [
    {
      id: 'total',
      type: 'kpi',
      slot: 'header',
      title: 'Gasto',
      source: { table: 'gastos', measure: 'sum(valor)' },
    },
    {
      id: 'categorias',
      type: 'pie',
      slot: 'left',
      source: { table: 'gastos', group: 'categoria', measures: ['sum(valor)'] },
    },
    {
      id: 'contas',
      type: 'kanban',
      slot: 'right',
      source: { table: 'gastos' },
      options: { lane: 'status', card: 'categoria' },
    },
    { id: 'nota', type: 'text', slot: 'footer', options: { markdown: 'Os gastos do **mês**.' } },
  ],
};

const dashboards = () => `/knowledge/notebooks/${notebookId}/dashboards`;
const data = async (name: string, filters: Record<string, string | null> = {}) =>
  dashboardDataSchema.parse(
    await (
      await call(`${dashboards()}/${encodeURIComponent(name)}/data`, {
        method: 'POST',
        body: { filters },
      })
    ).json(),
  );

describe('a dashboard of a notebook', () => {
  it('is defined against its tables and answers each component from them, under the period chosen', async () => {
    const created = await call(dashboards(), {
      method: 'POST',
      body: { name: 'Mês', definition: DEFINITION },
    });
    expect(created.status).toBe(201);
    const dashboard = notebookDashboardSchema.parse(await created.json());
    expect(
      (dashboard.definition['components'] as Array<{ source?: { table: string } }>)[0]?.source
        ?.table,
    ).toBe('gastos');

    const october = await data('Mês');
    expect(october.components[0]).toMatchObject({
      id: 'total',
      status: 'ok',
      kind: 'value',
      value: 230,
    });
    expect(october.components[1]).toMatchObject({
      id: 'categorias',
      kind: 'groups',
      groups: [
        { key: 'mercado', values: [200] },
        { key: 'saúde', values: [30] },
      ],
    });
    expect(october.components[2]).toMatchObject({ id: 'contas', kind: 'rows', total: 3 });
    expect(october.components[3]).toMatchObject({ id: 'nota', kind: 'text' });

    const everything = await data('Mês', { periodo: null });
    expect(everything.components[0]).toMatchObject({ value: 2230 });
  });

  it('refuses a definition naming what its table cannot answer, naming it', async () => {
    const refused = async (component: Record<string, unknown>) => {
      const answer = await call(dashboards(), {
        method: 'POST',
        body: { name: 'Errado', definition: { components: [component] } },
      });
      expect(answer.status).toBe(400);
      return ((await answer.json()) as { message: string }).message;
    };
    expect(
      await refused({ type: 'kpi', source: { table: 'vendas', measure: 'count()' } }),
    ).toContain('"vendas"');
    expect(
      await refused({
        type: 'bar',
        source: { table: 'gastos', group: 'loja', measures: ['count()'] },
      }),
    ).toContain('"loja"');
    expect(await refused({ type: 'radar', source: { table: 'gastos' } })).toContain('kpi, pie');
    expect(
      await refused({
        type: 'kanban',
        source: { table: 'gastos' },
        options: { lane: 'status', card: 'nome' },
      }),
    ).toContain('"nome"');
    // A measure that is not a text is named as it was written (#382).
    const object = await refused({
      type: 'kpi',
      source: { table: 'gastos', measure: { op: 'count' } },
    });
    expect(object).toContain('{"op":"count"}');
    expect(object).not.toContain('[object Object]');
    expect(
      await refused({
        type: 'bar',
        source: { table: 'gastos', group: 'categoria', measures: [3] },
      }),
    ).toContain('writes 3 as a measure: a measure is a text');
  });

  it('heads the columns of a table as the agent names them, and points a heading misplaced to options.names (#527)', async () => {
    const table = (options: Record<string, unknown>) => ({
      components: [{ id: 'linhas', type: 'table', source: { table: 'gastos' }, options }],
    });
    const created = await call(dashboards(), {
      method: 'POST',
      body: {
        name: 'Contas',
        definition: table({
          columns: ['Categoria', 'valor', 'status'],
          names: { categoria: ' Categoria do gasto ', Status: 'Situação' },
        }),
      },
    });
    expect(created.status).toBe(201);
    const kept = notebookDashboardSchema.parse(await created.json());
    // Kept by the column's own name, trimmed, so the heading finds its column.
    expect(
      (kept.definition['components'] as Array<{ options: Record<string, unknown> }>)[0]?.options[
        'names'
      ],
    ).toEqual({ categoria: 'Categoria do gasto', status: 'Situação' });
    // The table is untouched: its rows keep the columns' own names.
    const read = await data('Contas');
    expect(read.components[0]).toMatchObject({
      kind: 'rows',
      columns: [
        { name: 'categoria', type: 'string' },
        { name: 'valor', type: 'number' },
        { name: 'status', type: 'string' },
      ],
    });

    const refused = async (options: Record<string, unknown>) => {
      const answer = await call(dashboards(), {
        method: 'POST',
        body: { name: 'Errado', definition: table(options) },
      });
      expect(answer.status).toBe(400);
      return ((await answer.json()) as { message: string }).message;
    };
    const misplaced = await refused({ columns: [{ column: 'categoria', label: 'Categoria' }] });
    expect(misplaced).toContain('options.names');
    expect(misplaced).not.toContain('[object Object]');
    expect(await refused({ columns: ['valor'], names: { categoria: 'Categoria' } })).toContain(
      'not a column it shows',
    );
    expect(await refused({ names: { loja: 'Loja' } })).toContain('"loja"');
    expect(await refused({ names: { valor: '' } })).toContain('a text of up to 120');
    expect(await refused({ names: ['Categoria'] })).toContain('options.names');
  });

  it('keeps drawing a table renamed, and says in place of its components when it is gone', async () => {
    await call(dashboards(), { method: 'POST', body: { name: 'Mês', definition: DEFINITION } });
    await call(`/knowledge/notebooks/${notebookId}/tables/gastos`, {
      method: 'PATCH',
      body: { changes: [{ op: 'rename-table', to: 'despesas' }] },
    });
    const renamed = await data('Mês');
    expect(renamed.components[0]).toMatchObject({ status: 'ok', value: 230 });
    expect(
      (renamed.dashboard.definition['components'] as Array<{ source?: { table: string } }>)[0]
        ?.source?.table,
    ).toBe('despesas');

    await call(`/knowledge/notebooks/${notebookId}/tables/despesas`, { method: 'DELETE' });
    const gone = await data('Mês');
    expect(gone.components.map((component) => component.status)).toEqual([
      'missing-table',
      'missing-table',
      'missing-table',
      'ok',
    ]);
  });

  it('is changed whole and deleted for good', async () => {
    await call(dashboards(), { method: 'POST', body: { name: 'Mês', definition: DEFINITION } });
    const changed = await call(`${dashboards()}/${encodeURIComponent('Mês')}`, {
      method: 'PATCH',
      body: { name: 'Outubro' },
    });
    expect(changed.status).toBe(200);
    expect((await call(`${dashboards()}/Outubro`)).status).toBe(200);
    expect((await call(`${dashboards()}/Outubro`, { method: 'DELETE' })).status).toBe(204);
    expect((await call(`${dashboards()}/Outubro`)).status).toBe(404);
  });

  describe('the components of the second batch (#369)', () => {
    const SECOND = {
      layout: 'one-column',
      components: [
        {
          id: 'pivo',
          type: 'matrix',
          source: { table: 'gastos', group: 'categoria', measures: ['sum(valor)'] },
          options: { across: 'data:month' },
        },
        {
          id: 'combo',
          type: 'combo',
          source: {
            table: 'gastos',
            group: 'categoria',
            measures: ['sum(valor)', 'count()'],
          },
          options: { lines: ['count()'] },
        },
        {
          id: 'fluxo',
          type: 'waterfall',
          source: { table: 'gastos', group: 'data:month', measures: ['sum(valor)'] },
          options: { total: true },
        },
        {
          id: 'etapas',
          type: 'funnel',
          source: { table: 'gastos', group: 'status', measures: ['count()'] },
        },
        {
          id: 'arvore',
          type: 'wbs',
          source: { table: 'gastos' },
          options: { code: 'categoria', title: 'status', progress: 'valor' },
        },
        { id: 'linhas', type: 'table', source: { table: 'gastos' } },
        {
          id: 'total',
          type: 'kpi',
          source: { table: 'gastos', measure: 'sum(valor)' },
        },
      ],
    };
    const create = () =>
      call(dashboards(), { method: 'POST', body: { name: 'Segundo', definition: SECOND } });
    const read = async (cross: { component: string; key: string } | null) =>
      dashboardDataSchema.parse(
        await (
          await call(`${dashboards()}/Segundo/data`, { method: 'POST', body: { cross } })
        ).json(),
      ).components;
    const byId = (components: Array<{ id: string }>, id: string) =>
      components.find((each) => each.id === id) as Record<string, unknown>;

    it('adds a matrix up by row and by column, with its totals', async () => {
      expect((await create()).status).toBe(201);
      const matrix = byId(await read(null), 'pivo');
      expect(matrix['kind']).toBe('matrix');
      expect(matrix['columns']).toEqual(['2026-09', '2026-10']);
      expect(matrix['totals']).toEqual([2000, 230]);
      expect(matrix['grand']).toBe(2230);
      const rows = matrix['rows'] as Array<{ key: string; cells: unknown[]; total: unknown }>;
      expect(rows.find((row) => row.key === 'mercado')).toEqual({
        key: 'mercado',
        cells: [null, 200],
        total: 200,
      });
    });

    it('narrows the other components by a mark clicked, and leaves the chart whole', async () => {
      await create();
      const crossed = await read({ component: 'etapas', key: 'pendente' });
      expect(byId(crossed, 'total')['value']).toBe(109.5);
      expect(byId(crossed, 'linhas')['total']).toBe(2);
      expect((byId(crossed, 'etapas')['groups'] as unknown[]).length).toBe(2);
      const cleared = await read(null);
      expect(byId(cleared, 'total')['value']).toBe(2230);
    });

    it('narrows by the period a chart groups by', async () => {
      await create();
      const crossed = await read({ component: 'fluxo', key: '2026-09' });
      expect(byId(crossed, 'total')['value']).toBe(2000);
    });

    it('refuses what the new components need and were not given', async () => {
      const refused = async (component: Record<string, unknown>) => {
        const answer = await call(dashboards(), {
          method: 'POST',
          body: { name: 'Errado', definition: { components: [component] } },
        });
        expect(answer.status).toBe(400);
        return JSON.stringify(await answer.json());
      };
      const source = { table: 'gastos', group: 'categoria', measures: ['sum(valor)'] };
      expect(await refused({ id: 'a', type: 'matrix', source })).toContain('options.across');
      expect(await refused({ id: 'a', type: 'combo', source })).toContain('two measures');
      expect(
        await refused({ id: 'a', type: 'wbs', source: { table: 'gastos' }, options: {} }),
      ).toContain('outline code');
      expect(
        await refused({
          id: 'a',
          type: 'waterfall',
          source: { ...source, measures: ['sum(valor)', 'count()'] },
        }),
      ).toContain('one measure');
    });
  });

  describe('the components of the third batch (#370)', () => {
    it('draws them from the tables, and refuses what each one needs', async () => {
      const source = { table: 'gastos' };
      const created = await call(dashboards(), {
        method: 'POST',
        body: {
          name: 'Terceiro',
          definition: {
            components: [
              {
                id: 'areas',
                type: 'treemap',
                source: { ...source, group: 'categoria', measures: ['sum(valor)'] },
              },
              {
                id: 'pontos',
                type: 'scatter',
                source,
                options: { x: 'valor', y: 'valor', color: 'status', label: 'categoria' },
              },
              {
                id: 'calor',
                type: 'heatmap',
                source: { ...source, group: 'categoria', measures: ['sum(valor)'] },
                options: { across: 'data:month' },
              },
              {
                id: 'dias',
                type: 'calendar',
                source: { ...source, group: 'data:day', measures: ['sum(valor)'] },
              },
              {
                id: 'meta',
                type: 'gauge',
                source: { ...source, measure: 'sum(valor)' },
                options: { goal: 5000 },
              },
              {
                id: 'fatos',
                type: 'timeline',
                source,
                options: { date: 'data', title: 'categoria', detail: 'status' },
              },
            ],
          },
        },
      });
      expect(created.status).toBe(201);
      const read = await data('Terceiro');
      const kinds = Object.fromEntries(read.components.map((each) => [each.id, each.kind]));
      expect(kinds).toEqual({
        areas: 'groups',
        pontos: 'rows',
        calor: 'matrix',
        dias: 'groups',
        meta: 'value',
        fatos: 'rows',
      });

      const refused = async (component: Record<string, unknown>) => {
        const answer = await call(dashboards(), {
          method: 'POST',
          body: { name: 'Errado', definition: { components: [component] } },
        });
        expect(answer.status).toBe(400);
        return JSON.stringify(await answer.json());
      };
      expect(
        await refused({ id: 'a', type: 'gauge', source: { ...source, measure: 'count()' } }),
      ).toContain('options.goal');
      expect(
        await refused({
          id: 'a',
          type: 'calendar',
          source: { ...source, group: 'data:month', measures: ['count()'] },
        }),
      ).toContain('by day');
      expect(
        await refused({ id: 'a', type: 'scatter', source, options: { x: 'status', y: 'valor' } }),
      ).toContain('numbers');
      expect(
        await refused({
          id: 'a',
          type: 'timeline',
          source,
          options: { date: 'status', title: 'status' },
        }),
      ).toContain('not a date');
      expect(
        await refused({
          id: 'a',
          type: 'bar',
          source: { ...source, group: 'status', measures: ['count()'] },
          options: { names: { 'sum(valor)': 'Valor' } },
        }),
      ).toContain('options.names');
    });
  });

  describe('what the examples of the staging cycle found (#714, #716, #719, #720)', () => {
    const refused = async (component: Record<string, unknown>) => {
      const answer = await call(dashboards(), {
        method: 'POST',
        body: { name: 'Errado', definition: { components: [component] } },
      });
      expect(answer.status).toBe(400);
      return ((await answer.json()) as { message: string }).message;
    };

    it('tells a component that draws rows the enum of each column, in its order (#714)', async () => {
      await call(dashboards(), { method: 'POST', body: { name: 'Mês', definition: DEFINITION } });
      const kanban = (await data('Mês')).components[2] as Record<string, unknown>;
      const columns = kanban['columns'] as Array<{ name: string; enum?: string[] }>;
      expect(columns.find((column) => column.name === 'status')?.enum).toEqual([
        'pendente',
        'pago',
      ]);
      expect(columns.find((column) => column.name === 'categoria')).not.toHaveProperty('enum');
    });

    it("orders a heatmap's rows by the enum of their column, and by the order the definition lists (#716)", async () => {
      const heatmap = (options: Record<string, unknown>) => ({
        id: 'calor',
        type: 'heatmap',
        source: { table: 'gastos', group: 'status', measures: ['sum(valor)'] },
        options: { across: 'categoria', ...options },
      });
      const created = await call(dashboards(), {
        method: 'POST',
        body: {
          name: 'Calor',
          definition: {
            components: [
              heatmap({}),
              { ...heatmap({ rowOrder: ['pago'], columnOrder: ['saúde'] }), id: 'listado' },
            ],
          },
        },
      });
      expect(created.status).toBe(201);
      const read = await data('Calor');
      const [byEnum, listed] = read.components as Array<Record<string, unknown>>;
      const keys = (matrix: Record<string, unknown> | undefined) =>
        (matrix?.['rows'] as Array<{ key: string }>).map((row) => row.key);
      // The enum says pendente, pago, where the alphabet says pago, pendente.
      expect(keys(byEnum)).toEqual(['pendente', 'pago']);
      expect(byEnum?.['columns']).toEqual(['casa', 'mercado', 'saúde']);
      const pendente = (byEnum?.['rows'] as Array<{ key: string; cells: unknown[] }>)[0];
      expect(pendente).toMatchObject({ key: 'pendente', cells: [null, 79.5, 30], total: 109.5 });
      // What the definition lists comes first; the rest keeps its order.
      expect(keys(listed)).toEqual(['pago', 'pendente']);
      expect(listed?.['columns']).toEqual(['saúde', 'casa', 'mercado']);

      expect(await refused(heatmap({ rowOrder: 'pago, pendente' }))).toContain('options.rowOrder');
      expect(await refused(heatmap({ columnOrder: [1, 2] }))).toContain('options.columnOrder');
    });

    it('formats a number column plain, with no digit grouping (#719)', async () => {
      const created = await call(dashboards(), {
        method: 'POST',
        body: {
          name: 'Safras',
          definition: {
            components: [
              {
                type: 'table',
                source: { table: 'gastos' },
                options: { rules: [{ column: 'valor', kind: 'plain' }] },
              },
            ],
          },
        },
      });
      expect(created.status).toBe(201);
      expect(
        await refused({
          type: 'table',
          source: { table: 'gastos' },
          options: { rules: [{ column: 'valor', kind: 'year' }] },
        }),
      ).toContain('plain');
      expect(
        await refused({
          type: 'table',
          source: { table: 'gastos' },
          options: { rules: [{ column: 'categoria', kind: 'plain' }] },
        }),
      ).toContain('not a number column');
    });

    it('refuses a sort in a form the table does not read, naming the form it reads (#720)', async () => {
      const table = (sort: unknown) => ({
        type: 'table',
        source: { table: 'gastos' },
        options: { sort },
      });
      const text = await refused(table('valor desc'));
      expect(text).toContain('[{ "column": "valor", "direction": "desc" }]');
      expect(text).toContain('"valor desc"');
      expect(await refused(table({ column: 'valor', direction: 'desc' }))).toContain(
        'options.sort, a list',
      );
      expect(await refused(table([{ column: 'valor', direction: 'down' }]))).toContain(
        'asc or desc',
      );
      expect(await refused(table([{ column: 'valor' }]))).toContain('asc or desc');
      expect(await refused(table([{ column: 'loja', direction: 'asc' }]))).toContain('"loja"');

      const created = await call(dashboards(), {
        method: 'POST',
        body: {
          name: 'Ordenada',
          definition: { components: [table([{ column: 'valor', direction: 'desc' }])] },
        },
      });
      expect(created.status).toBe(201);
      const sorted = (await data('Ordenada', { periodo: null })).components[0];
      const rows = (sorted?.['rows'] as Array<{ values: { valor: number } }>).map(
        (row) => row.values.valor,
      );
      expect(rows).toEqual([2000, 120.5, 79.5, 30]);
    });
  });

  describe('the order of the groups and the format of each measure (#724, #725, #726)', () => {
    const refused = async (component: Record<string, unknown>) => {
      const answer = await call(dashboards(), {
        method: 'POST',
        body: { name: 'Errado', definition: { components: [component] } },
      });
      expect(answer.status).toBe(400);
      return ((await answer.json()) as { message: string }).message;
    };
    const keys = (component: Record<string, unknown> | undefined) =>
      (component?.['groups'] as Array<{ key: string | null }>).map((group) => group.key);

    it("draws a chart's groups in the order of the column's enum, or of options.order, no value last (#724)", async () => {
      await call(`/knowledge/notebooks/${notebookId}/tables/gastos/rows`, {
        method: 'POST',
        body: { rows: [{ data: '2026-10-25', valor: 10, status: 'pago' }] },
      });
      const chart = (id: string, type: string, group: string, options = {}) => ({
        id,
        type,
        source: { table: 'gastos', group, measures: ['sum(valor)'] },
        options,
      });
      const created = await call(dashboards(), {
        method: 'POST',
        body: {
          name: 'Ordem',
          definition: {
            components: [
              chart('situacao', 'bar', 'status'),
              chart('funil', 'funnel', 'status'),
              chart('categorias', 'pie', 'categoria'),
              chart('listadas', 'bar', 'categoria', { order: ['saúde', 'mercado'] }),
            ],
          },
        },
      });
      expect(created.status).toBe(201);
      const [situacao, funil, categorias, listadas] = (await data('Ordem')).components;
      // The enum says pendente, pago, where the alphabet says pago, pendente.
      expect(keys(situacao)).toEqual(['pendente', 'pago']);
      expect(situacao?.['ordered']).toBe(true);
      expect(funil?.['ordered']).toBe(true);
      // With no enum and no order, the alphabet, and no value last.
      expect(keys(categorias)).toEqual(['casa', 'mercado', 'saúde', null]);
      expect(categorias?.['ordered']).toBe(false);
      // What the definition lists comes first; the rest keeps its order, no value last.
      expect(keys(listadas)).toEqual(['saúde', 'mercado', 'casa', null]);
      expect(listadas?.['ordered']).toBe(true);

      const text = await refused(chart('errado', 'donut', 'categoria', { order: 'saúde, casa' }));
      expect(text).toContain('options.order');
      expect(text).toContain('["high", "medium", "low"]');
      expect(await refused(chart('errado', 'bar', 'categoria', { order: [1, 2] }))).toContain(
        'options.order',
      );
      expect(
        await refused(chart('errado', 'calendar', 'data:day', { order: ['2026-10-01'] })),
      ).toContain('not "order"');
    });

    it("draws a row and a column of a matrix for every value of the column's enum, but those its where refuses (#725)", async () => {
      await call(`/knowledge/notebooks/${notebookId}/tables`, {
        method: 'POST',
        body: {
          name: 'riscos',
          schema: {
            type: 'object',
            properties: {
              probabilidade: { type: 'string', enum: ['baixa', 'media', 'alta'] },
              impacto: { type: 'string', enum: ['baixo', 'medio', 'alto'] },
              status: { type: 'string', enum: ['aberto', 'mitigado', 'fechado'] },
            },
          },
        },
      });
      await call(`/knowledge/notebooks/${notebookId}/tables/riscos/rows`, {
        method: 'POST',
        body: {
          rows: [
            { probabilidade: 'baixa', impacto: 'alto', status: 'aberto' },
            { probabilidade: 'media', impacto: 'baixo', status: 'fechado' },
            { probabilidade: 'media', impacto: 'alto', status: 'aberto' },
          ],
        },
      });
      const matrix = (id: string, type: string, group: string, where?: string) => ({
        id,
        type,
        source: { table: 'riscos', group, measures: ['count()'], ...(where ? { where } : {}) },
        options: { across: 'impacto' },
      });
      const created = await call(dashboards(), {
        method: 'POST',
        body: {
          name: 'Riscos',
          definition: {
            components: [
              matrix('matriz', 'matrix', 'probabilidade'),
              matrix('calor', 'heatmap', 'probabilidade'),
              matrix('abertos', 'matrix', 'status', '-status:fechado'),
              matrix('so-abertos', 'heatmap', 'status', 'status:aberto impacto:alto'),
            ],
          },
        },
      });
      expect(created.status).toBe(201);
      const [matriz, calor, abertos, soAbertos] = (await data('Riscos')).components as Array<
        Record<string, unknown>
      >;
      type Line = { key: string | null; cells: unknown[]; total: unknown };
      const rows = (component: Record<string, unknown> | undefined) =>
        component?.['rows'] as Line[];
      // No risk is likely, alta, and none has a medium impact: both are drawn, empty.
      expect(rows(matriz).map((row) => row.key)).toEqual(['baixa', 'media', 'alta']);
      expect(matriz?.['columns']).toEqual(['baixo', 'medio', 'alto']);
      expect(rows(matriz)[1]).toEqual({ key: 'media', cells: [1, null, 1], total: 2 });
      expect(rows(matriz)[2]).toEqual({ key: 'alta', cells: [null, null, null], total: 0 });
      expect(matriz?.['totals']).toEqual([1, 0, 2]);
      expect(matriz?.['grand']).toBe(3);
      expect(rows(calor).map((row) => row.key)).toEqual(['baixa', 'media', 'alta']);
      expect(calor?.['columns']).toEqual(['baixo', 'medio', 'alto']);
      // What its where filters away on that column stays out; what it does not, comes in empty.
      expect(rows(abertos).map((row) => row.key)).toEqual(['aberto', 'mitigado']);
      expect(rows(soAbertos).map((row) => row.key)).toEqual(['aberto']);
      expect(soAbertos?.['columns']).toEqual(['alto']);
    });

    it('formats each measure of a chart on its own, and refuses a format in another form (#726)', async () => {
      const combo = (formats: unknown) => ({
        id: 'pedidos',
        type: 'combo',
        source: { table: 'gastos', group: 'categoria', measures: ['sum(valor)', 'count()'] },
        options: { format: 'currency', currency: 'BRL', formats },
      });
      const formats = {
        'count()': { format: 'number' },
        'sum(valor)': { format: 'currency', currency: 'USD', decimals: 0 },
      };
      const created = await call(dashboards(), {
        method: 'POST',
        body: { name: 'Pedidos', definition: { components: [combo(formats)] } },
      });
      expect(created.status).toBe(201);
      const kept = notebookDashboardSchema.parse(await created.json());
      const [component] = kept.definition['components'] as Array<{
        options: Record<string, unknown>;
      }>;
      expect(component?.options['formats']).toEqual(formats);

      const malformed = await refused(combo({ 'count()': 'number' }));
      expect(malformed).toContain('options.formats');
      expect(malformed).toContain('{ "count()": { "format": "number" }');
      expect(malformed).toContain('{"count()":"number"}');
      expect(await refused(combo('number'))).toContain('options.formats');
      expect(await refused(combo({ 'count()': { format: 'money' } }))).toContain(
        'number, currency, percent',
      );
      expect(await refused(combo({ 'count()': { decimals: 'two' } }))).toContain('options.formats');
      expect(await refused(combo({ 'count()': { currency: 'reais' } }))).toContain(
        'options.formats',
      );
      expect(await refused(combo({ 'count()': { color: 'red' } }))).toContain('options.formats');
      expect(await refused(combo({ 'avg(valor)': { format: 'number' } }))).toContain(
        'not a measure it draws: sum(valor), count()',
      );
    });
  });
});
