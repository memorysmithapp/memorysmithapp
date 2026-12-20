// @vitest-environment happy-dom
/**
 * What the components of a dashboard draw, as the example notebooks of the
 * staging cycle showed them wrong (#713, #717, #718): the bar of a table's
 * smallest value, a line diving to zero where there is no data, a combo's
 * second axis unformatted, and a donut's labels cut and its decimals in en-US.
 */

import { describe, expect, it } from 'vitest';
import { chartOption, ruleStyle, type ChartInput } from './components';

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
    series: Array<{ label: { formatter: (mark: { name: string }) => string } }>;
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
  });
});
