// @vitest-environment happy-dom
/**
 * What the components of a dashboard draw, as the example notebooks of the
 * staging cycle showed them wrong (#713, #714, #716, #717, #718, #719, #724,
 * #726): the bar of a table's smallest value, the order of a Kanban's lanes,
 * a heatmap with no values and upside down, a line diving to zero where there
 * is no data, a combo's second axis unformatted, a donut's labels cut and its
 * decimals in en-US, a year written 2.023, a funnel that ignored the order of
 * its stages, and a count written as a currency beside an amount.
 */

import { describe, expect, it } from 'vitest';
import {
  cellText,
  chartOption,
  drawnGroups,
  heatmapOption,
  kanbanLanes,
  ruleStyle,
  type ChartInput,
} from './components';

const t = (key: string) => key;

/** The length of a rule's bar, in percent of the cell. */
function barLength(value: number, min: number, max: number): number {
  const image = String(ruleStyle({ kind: 'bar' }, value, min, max).style?.backgroundImage);
  return Number(/var\(--chart-bar\) ([\d.]+)%/.exec(image)?.[1]);
}

describe("a table's bar rule (#713)", () => {
  it('draws the smallest value of the column as a bar, as long as its value from zero', () => {
    // The stock of a cellar: 1 bottle drew no bar beside 2 to 5.
    expect(barLength(1, 1, 5)).toBe(20);
    expect(barLength(5, 1, 5)).toBe(100);
    expect(barLength(3, 1, 5)).toBe(60);
  });

  it('draws none for a zero, and a whole bar where every value is the same', () => {
    expect(barLength(0, 0, 4)).toBe(0);
    expect(barLength(2, 2, 2)).toBe(100);
    expect(barLength(0, 0, 0)).toBe(0);
  });

  it('leaves a column written plain unstyled', () => {
    expect(ruleStyle({ kind: 'plain' }, 2023, 2019, 2023)).toEqual({});
  });
});

describe('the lanes of a Kanban (#714)', () => {
  const allowed = ['todo', 'doing', 'review', 'done'];

  it("follow the column's enum, whatever order the rows came in, each value a lane", () => {
    // The first tasks written were done ones, and "done" came first.
    expect(kanbanLanes({ values: ['done', 'done', 'todo', 'doing'], named: [], allowed })).toEqual(
      allowed,
    );
  });

  it('put a value outside the enum last', () => {
    expect(kanbanLanes({ values: ['blocked', 'done', 'todo'], named: [], allowed })).toEqual([
      ...allowed,
      'blocked',
    ]);
  });

  it('follow the lanes the definition names, then the rest by the enum', () => {
    expect(
      kanbanLanes({ values: ['done', 'review', 'todo'], named: ['todo', 'doing'], allowed }),
    ).toEqual(['todo', 'doing', 'review', 'done']);
  });

  it('come as they first appear when the column has no enum', () => {
    expect(kanbanLanes({ values: ['b', 'a', 'b', 'c'], named: [], allowed: null })).toEqual([
      'b',
      'a',
      'c',
    ]);
  });
});

describe('a heatmap (#716)', () => {
  const data = {
    columns: ['low', 'high'],
    rows: [
      { key: 'high', cells: [1, 1200.5] },
      { key: 'medium', cells: [3, null] },
      { key: 'low', cells: [2, 4] },
    ],
  };
  const option = (options: Record<string, unknown> = {}) =>
    heatmapOption({ data, options, locale: 'pt-BR', still: true, none: '—' }) as {
      yAxis: { inverse: boolean; data: string[] };
      visualMap: { show: boolean; text: string[] };
      series: Array<{
        label: { show: boolean; formatter: (mark: { value: number[] }) => string };
        data: Array<{ value: number[] }>;
      }>;
    };

  it('draws its rows in the order it is given, the first on top', () => {
    expect(option().yAxis.data).toEqual(['high', 'medium', 'low']);
    expect(option().yAxis.inverse).toBe(true);
  });

  it("writes each cell's value in the reader's language, and a legend of its scale", () => {
    const drawn = option();
    const series = drawn.series[0];
    expect(series?.label.show).toBe(true);
    expect(series?.label.formatter({ value: [1, 0, 1200.5] })).toBe('1.200,5');
    expect(series?.data).toHaveLength(5);
    expect(drawn.visualMap.show).toBe(true);
    expect(drawn.visualMap.text).toEqual(['1.200,5', '0']);
  });

  it('leaves the values out when the definition says labels: false', () => {
    expect(option({ labels: false }).series[0]?.label.show).toBe(false);
  });
});

function chart(input: Partial<ChartInput> & Pick<ChartInput, 'type' | 'groups' | 'measures'>) {
  const keys = input.groups.map((group) => group.key ?? '—');
  return chartOption({
    drawn: input.groups,
    keys,
    options: {},
    locale: 'en-US',
    still: true,
    selected: null,
    t,
    ...input,
  });
}

describe('a line and a combo (#717)', () => {
  const groups = [
    { key: '2026-10', values: [100, 90] },
    { key: '2026-11', values: [null, 95] },
    { key: '2026-12', values: [120, null] },
  ];

  it('leave a gap where a value is null, never a point at zero', () => {
    const option = chart({ type: 'line', groups, measures: ['sum(spent)', 'sum(budget)'] }) as {
      series: Array<{ data: Array<{ value: number | null }> }>;
    };
    expect(option.series[0]?.data.map((point) => point.value)).toEqual([100, null, 120]);
    expect(option.series[1]?.data.map((point) => point.value)).toEqual([90, 95, null]);
  });

  it("format a combo's secondary axis as its series is", () => {
    const option = chart({
      type: 'combo',
      groups,
      measures: ['sum(spent)', 'sum(budget)'],
      options: { format: 'currency', currency: 'BRL' },
      locale: 'pt-BR',
    }) as { yAxis: Array<{ axisLabel: { formatter: (value: number) => string } }> };
    const [primary, secondary] = option.yAxis;
    expect(secondary?.axisLabel.formatter(1500)).toBe(primary?.axisLabel.formatter(1500));
    expect(secondary?.axisLabel.formatter(1500)).toMatch(/^R\$\s1\.500,00$/);
  });
});

describe("a donut's labels (#718)", () => {
  const groups = [
    { key: 'open', values: [1] },
    { key: 'assistente', values: [2] },
    { key: 'n', values: [3] },
  ];
  type Pie = {
    legend: { type: string; formatter: (name: string) => string } | undefined;
    series: Array<{
      label: { overflow: string; alignTo: string; formatter: (mark: { name: string }) => string };
    }>;
  };

  it("name each slice whole with its share in the legend, in the reader's language", () => {
    const option = chart({
      type: 'donut',
      groups,
      measures: ['count()'],
      locale: 'pt-BR',
    }) as Pie;
    expect(option.legend?.type).toBe('scroll');
    expect(option.legend?.formatter('open')).toBe('open: 16,7%');
    expect(option.legend?.formatter('assistente')).toBe('assistente: 33,3%');
    // Around the slice, only the share, which no width cuts.
    expect(option.series[0]?.label.formatter({ name: 'n' })).toBe('50%');
    // Never broken at its comma in a narrow card, as "16" over "7%".
    expect(option.series[0]?.label.overflow).toBe('none');
    // Kept inside the card, never begun at its edge and cut there.
    expect(option.series[0]?.label.alignTo).toBe('edge');
  });

  it('write its decimals with a point in en-US', () => {
    const option = chart({ type: 'pie', groups, measures: ['count()'] }) as Pie;
    expect(option.legend?.formatter('open')).toBe('open: 16.7%');
  });

  it('carry the name on the slice when the legend is off', () => {
    const option = chart({
      type: 'donut',
      groups,
      measures: ['count()'],
      options: { legend: false },
      locale: 'pt-BR',
    }) as Pie;
    expect(option.legend).toBeUndefined();
    expect(option.series[0]?.label.formatter({ name: 'open' })).toBe('open: 16,7%');
    expect(option.series[0]?.label.overflow).toBe('break');
  });
});

describe('a number column of a table (#719)', () => {
  const integer = { type: 'integer' };

  it("is grouped in the reader's language", () => {
    expect(cellText(integer, 2023, 'pt-BR', t)).toBe('2.023');
    expect(cellText(integer, 2023, 'en-US', t)).toBe('2,023');
  });

  it('is written with no grouping when the component writes it plain, as a year', () => {
    expect(cellText(integer, 2023, 'pt-BR', t, true)).toBe('2023');
    expect(cellText(integer, 2023, 'en-US', t, true)).toBe('2023');
    expect(cellText({ type: 'number' }, 12345.5, 'pt-BR', t, true)).toBe('12345,5');
  });
});

describe("the order of a chart's groups (#724)", () => {
  const groups = [
    { key: 'lead', values: [10] },
    { key: 'qualified', values: [40] },
    { key: 'won', values: [5] },
  ];

  it('is the order the server answers, the enum of the column or the one the definition lists', () => {
    expect(drawnGroups('bar', groups, true).map((group) => group.key)).toEqual([
      'lead',
      'qualified',
      'won',
    ]);
    expect(drawnGroups('funnel', groups, true).map((group) => group.key)).toEqual([
      'lead',
      'qualified',
      'won',
    ]);
  });

  it('draws a funnel with neither from the largest stage down', () => {
    expect(drawnGroups('funnel', groups, false).map((group) => group.key)).toEqual([
      'qualified',
      'lead',
      'won',
    ]);
    expect(drawnGroups('bar', groups, false)).toBe(groups);
  });
});

describe('the format of each measure (#726)', () => {
  const groups = [
    { key: '2026-10', values: [1500, 12] },
    { key: '2026-11', values: [2400.5, 20] },
  ];
  type Plotted = {
    yAxis: Array<{ axisLabel: { formatter: (value: number) => string } }>;
    series: Array<{
      tooltip: { valueFormatter: (value: number) => string };
      label: { formatter: (mark: { value: number }) => string };
    }>;
  };
  const combo = (options: Record<string, unknown>) =>
    chart({
      type: 'combo',
      groups,
      measures: ['sum(valor)', 'count()'],
      options: { format: 'currency', currency: 'BRL', ...options },
      locale: 'pt-BR',
    }) as Plotted;

  it("draws a combo's left axis in the format of its bars and its right one in that of its lines", () => {
    const option = combo({ formats: { 'count()': { format: 'number' } } });
    const [left, right] = option.yAxis;
    expect(left?.axisLabel.formatter(1500)).toMatch(/^R\$\s1\.500,00$/);
    // Twelve orders, not "R$ 12,00".
    expect(right?.axisLabel.formatter(12)).toBe('12');
  });

  it('writes the tooltip and the label of each measure in its own format', () => {
    const [amount, orders] = combo({
      formats: { 'count()': { format: 'number' }, 'sum(valor)': { decimals: 0 } },
    }).series;
    expect(amount?.tooltip.valueFormatter(2400.5)).toMatch(/^R\$\s2\.401$/);
    expect(amount?.label.formatter({ value: 1500 })).toMatch(/^R\$\s1\.500$/);
    expect(orders?.tooltip.valueFormatter(20)).toBe('20');
    expect(orders?.label.formatter({ value: 12 })).toBe('12');
  });

  it("formats a measure not listed in the component's format", () => {
    const [amount, orders] = combo({ formats: { 'count()': { format: 'number' } } }).series;
    expect(amount?.tooltip.valueFormatter(1500)).toMatch(/^R\$\s1\.500,00$/);
    expect(orders?.tooltip.valueFormatter(12)).toBe('12');
    const [plain] = combo({}).series;
    expect(plain?.tooltip.valueFormatter(1500)).toMatch(/^R\$\s1\.500,00$/);
  });

  it('formats a chart of one measure in the format of that measure', () => {
    const option = chart({
      type: 'treemap',
      groups: [{ key: 'a', values: [3] }],
      measures: ['count()'],
      options: { format: 'currency', formats: { 'count()': { format: 'number' } } },
      locale: 'pt-BR',
    }) as { tooltip: { valueFormatter: (value: number) => string } };
    expect(option.tooltip.valueFormatter(3)).toBe('3');
  });
});
