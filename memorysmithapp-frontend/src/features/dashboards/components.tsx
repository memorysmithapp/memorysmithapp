import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Link } from 'react-router-dom';
import * as echarts from 'echarts/core';
import {
  BarChart,
  FunnelChart,
  GaugeChart,
  HeatmapChart,
  LineChart,
  PieChart,
  ScatterChart,
  TreemapChart,
} from 'echarts/charts';
import {
  CalendarComponent,
  GridComponent,
  LegendComponent,
  TooltipComponent,
  VisualMapComponent,
} from 'echarts/components';
import { SVGRenderer } from 'echarts/renderers';
import { NoteContent } from '../../shared/components/NoteContent';
import { ListPager } from '../../shared/components/ListPager';
import { queryKeys } from '../../shared/api/query-keys';
import { ganttScale } from './gantt-scale';
import { wbsLines, wbsTree } from './wbs';
import { cellTooltip, labelledTooltip, pointTooltip } from './tooltip-text';
import { PALETTE_TOKENS } from '../../shared/lib/palette';

echarts.use([
  BarChart,
  FunnelChart,
  GaugeChart,
  HeatmapChart,
  LineChart,
  PieChart,
  ScatterChart,
  TreemapChart,
  CalendarComponent,
  GridComponent,
  LegendComponent,
  TooltipComponent,
  VisualMapComponent,
  SVGRenderer,
]);

/** A component of the definition, as the API answers it. */
export interface ComponentDefinition {
  id: string;
  type: string;
  title?: string;
  slot?: string;
  grid?: { x: number; y: number; w: number; h: number };
  source?: { table: string | null; where?: string; group?: string; measures?: string[] };
  options: Record<string, unknown>;
}

type Groups = Array<{ key: string | null; values: Array<number | string | null> }>;
type Rows = Array<{ rowId: string; values: Record<string, unknown> }>;
/** The columns of rows, each with the values its `enum` allows, in their order, when it has one (#714). */
type Columns = Array<{ name: string; type: string; enum?: string[] }>;

/**
 * Where a row leads, when a row is a note: a component drawn from
 * `system-notes` leads to the note each row is (#524). Absent, a row leads
 * nowhere, as a row of any other table.
 */
export type NoteOf = ((rowId: string) => string) | undefined;

/** The text of a row, leading to its note when it is one. */
function Led({ to, children }: { to: string | undefined; children: React.ReactNode }) {
  return to ? <Link to={to}>{children}</Link> : <>{children}</>;
}

/**
 * The colours of a chart, from the one list of the product (#641), the graph's
 * too, in its order: the blue, the orange and the green of the logo first.
 * Read when the chart is drawn, so they follow light and dark.
 */
function palette(): string[] {
  const style = getComputedStyle(document.documentElement);
  return PALETTE_TOKENS.map((name) => style.getPropertyValue(name).trim()).filter(
    (value) => value.length > 0,
  );
}

function token(name: string): string {
  return getComputedStyle(document.documentElement).getPropertyValue(name).trim();
}

/** A value in the format the component asks, in the reader's language. */
export function formatValue(
  value: unknown,
  options: Record<string, unknown>,
  locale: string,
): string {
  if (value === null || value === undefined || value === '') return '—';
  const number = typeof value === 'number' ? value : Number(value);
  if (!Number.isFinite(number)) return String(value);
  const decimals = typeof options['decimals'] === 'number' ? options['decimals'] : undefined;
  const digits =
    decimals === undefined
      ? {}
      : { minimumFractionDigits: decimals, maximumFractionDigits: decimals };
  switch (options['format']) {
    case 'currency':
      return new Intl.NumberFormat(locale, {
        style: 'currency',
        currency: typeof options['currency'] === 'string' ? options['currency'] : 'BRL',
        ...digits,
      }).format(number);
    case 'percent':
      return new Intl.NumberFormat(locale, { style: 'percent', ...digits }).format(number / 100);
    default:
      return new Intl.NumberFormat(locale, { maximumFractionDigits: 2, ...digits }).format(number);
  }
}

/**
 * The options a measure is formatted with (#726): its own \`format\`,
 * \`currency\` and \`decimals\` in \`options.formats\`, keyed by the measure as
 * \`options.names\` is, over the component's.
 */
export function measureOptions(
  options: Record<string, unknown>,
  measure: string | undefined,
): Record<string, unknown> {
  const formats = options['formats'];
  if (measure === undefined || formats === null || typeof formats !== 'object') return options;
  const own = (formats as Record<string, unknown>)[measure];
  if (own === null || typeof own !== 'object' || Array.isArray(own)) return options;
  return { ...options, ...(own as Record<string, unknown>) };
}

/** What a legend says of a measure: the name the agent gave, or the column measured. */
export function measureName(
  measure: string,
  options: Record<string, unknown>,
  count: string,
): string {
  const names = options['names'] as Record<string, string> | undefined;
  if (names?.[measure]) return names[measure];
  const column = /^\w+\((.*)\)$/.exec(measure)?.[1];
  return column || count;
}

/** What a table's column is headed with: the name the agent gave it, or the column's own (#527). */
export function columnHeading(column: string, options: Record<string, unknown>): string {
  const names = options['names'];
  if (names === null || typeof names !== 'object' || Array.isArray(names)) return column;
  const heading = (names as Record<string, unknown>)[column];
  return typeof heading === 'string' && heading.length > 0 ? heading : column;
}

export function Kpi({
  data,
  options,
  locale,
}: {
  data: { value?: unknown; compared?: unknown };
  options: Record<string, unknown>;
  locale: string;
}) {
  const { t } = useTranslation();
  const value = typeof data.value === 'number' ? data.value : Number(data.value ?? NaN);
  const compared = typeof data.compared === 'number' ? data.compared : Number(data.compared ?? NaN);
  const change =
    Number.isFinite(value) && Number.isFinite(compared) && compared !== 0
      ? (value - compared) / Math.abs(compared)
      : null;
  const goal = typeof options['goal'] === 'number' ? options['goal'] : null;
  return (
    <div className="dash-kpi">
      <span className="dash-kpi-value">{formatValue(data.value, options, locale)}</span>
      {change !== null ? (
        <span className={`dash-kpi-change ${change >= 0 ? 'is-up' : 'is-down'}`}>
          {change >= 0 ? '▲' : '▼'}{' '}
          {new Intl.NumberFormat(locale, { style: 'percent', maximumFractionDigits: 1 }).format(
            Math.abs(change),
          )}{' '}
          <span className="dash-kpi-against">{t('dashboards.compared')}</span>
        </span>
      ) : null}
      {goal !== null && Number.isFinite(value) ? (
        <span className="dash-kpi-goal">
          <span className="dash-kpi-track">
            <span
              className="dash-kpi-fill"
              style={{ width: `${Math.max(0, Math.min(100, (value / goal) * 100))}%` }}
            />
          </span>
          {t('dashboards.ofGoal', { goal: formatValue(goal, options, locale) })}
        </span>
      ) : null}
    </div>
  );
}

/**
 * The groups of a chart in the order they are drawn. They come in the order
 * the server answers — the column's `enum`, or the definition's
 * `options.order` (#724) — and a funnel with neither reads from the largest
 * stage down, whatever order the groups came in.
 */
export function drawnGroups(type: string, groups: Groups, ordered: boolean): Groups {
  return type === 'funnel' && !ordered
    ? [...groups].sort((a, b) => Number(b.values[0] ?? 0) - Number(a.values[0] ?? 0))
    : groups;
}

export function Chart({
  type,
  groups,
  ordered = false,
  measures,
  options,
  locale,
  still = false,
  selected = null,
  onMark,
}: {
  /** Whether the groups come in an order of their column or of the definition (#724). */
  ordered?: boolean;
  /** Drawn for an image, where nothing may be moving when it is taken. */
  still?: boolean;
  /** The group of the mark clicked on this chart (#369), the others drawn faint. */
  selected?: string | null;
  /** A mark clicked, by its group; nothing is clickable without it. */
  onMark?: ((key: string) => void) | undefined;
  type: string;
  groups: Groups;
  measures: string[];
  options: Record<string, unknown>;
  locale: string;
}) {
  const { t } = useTranslation();
  const drawn = useMemo(() => drawnGroups(type, groups, ordered), [type, groups, ordered]);
  // Kept from one render to the next, so a read that brings the same groups
  // builds the same option and leaves the chart alone (#489).
  const keys = useMemo(() => drawn.map((group) => group.key ?? t('dashboards.none')), [drawn, t]);
  const option = useMemo(
    () => chartOption({ type, groups, drawn, keys, measures, options, locale, still, selected, t }),
    [type, groups, drawn, measures, options, locale, keys, still, selected, t],
  );

  if (groups.length === 0) return <p className="dash-empty">{t('dashboards.noRows')}</p>;
  return (
    <Plot
      option={option}
      label={measures.join(', ')}
      onClick={
        onMark
          ? (index) => {
              const key = drawn[index]?.key;
              if (key !== null && key !== undefined) onMark(key);
            }
          : undefined
      }
    />
  );
}

/** What a chart's option is built from: the chart's type, its groups and how the component formats them. */
export interface ChartInput {
  type: string;
  groups: Groups;
  /** The groups in the order they are drawn. */
  drawn: Groups;
  /** The name of each group drawn. */
  keys: string[];
  measures: string[];
  options: Record<string, unknown>;
  locale: string;
  still: boolean;
  selected: string | null;
  t: (key: string) => string;
}

/**
 * The value a chart draws for a measure: `null` where the group has none, so a
 * line leaves a gap there instead of diving to zero (#717).
 */
export function drawnValue(value: number | string | null | undefined): number | null {
  if (value === null || value === undefined || value === '') return null;
  const number = Number(value);
  return Number.isFinite(number) ? number : null;
}

/** The share of a slice in the reader's language (#718): "16,6%" in pt-BR, "16.6%" in en-US. */
export function shareText(value: number, whole: number, locale: string): string {
  return new Intl.NumberFormat(locale, { style: 'percent', maximumFractionDigits: 1 }).format(
    whole ? value / whole : 0,
  );
}

/** The ECharts option of a chart drawn from groups. */
export function chartOption(input: ChartInput): Record<string, unknown> {
  const { type, groups, drawn, keys, measures, options, locale, still, selected, t } = input;
  const colors = palette();
  const text = token('--text-soft');
  const border = token('--border');
  // Each measure in its own format, or the component's (#726).
  const formatOf = (measure: string | undefined) => {
    const own = measureOptions(options, measure);
    return (value: unknown) => formatValue(value, own, locale);
  };
  const format = formatOf(measures[0]);
  const faint = (index: number) =>
    selected !== null && drawn[index]?.key !== selected ? { itemStyle: { opacity: 0.3 } } : {};
  const legend =
    options['legend'] !== false && (measures.length > 1 || type === 'pie' || type === 'donut');
  if (type === 'pie' || type === 'donut') {
    // The share of each slice, in the reader's language, where ECharts' own
    // `{d}` writes it with a point in every language (#718).
    const values = drawn.map((group) => Number(group.values[0] ?? 0));
    const whole = values.reduce((sum, value) => sum + value, 0);
    const shares = new Map(
      keys.map((key, index) => [key, shareText(values[index] ?? 0, whole, locale)]),
    );
    const named = (name: string) => `${name}: ${shares.get(name) ?? ''}`;
    return {
      animation: !still,
      color: colors,
      tooltip: { trigger: 'item', valueFormatter: format },
      // The legend names each slice with its share, so the name is read whole
      // however narrow the card is; around the slices, where a name was cut to
      // "assistent…" at four or five units wide, only the share is written (#718).
      legend: legend
        ? { type: 'scroll', bottom: 0, textStyle: { color: text }, formatter: named }
        : undefined,
      series: [
        {
          type: 'pie',
          radius: type === 'donut' ? ['48%', '72%'] : '72%',
          center: ['50%', legend ? '44%' : '50%'],
          label: {
            show: options['labels'] !== false,
            color: text,
            // With no legend the label carries the name, broken onto lines rather
            // than cut; a share alone is never broken, which in a narrow card split
            // "16,7%" at its comma into two lines drawn over each other (#718).
            overflow: legend ? 'none' : 'break',
            // Each label is aligned to the card's edge, inside it: left where it
            // fell, a share beside a slice near the edge began 12 px from it and
            // was cut, "16,7⁹" (#718).
            alignTo: 'edge',
            edgeDistance: 8,
            formatter: (mark: { name: string }) =>
              legend ? (shares.get(mark.name) ?? '') : named(mark.name),
          },
          data: values.map((value, index) => ({
            name: keys[index],
            value,
            ...faint(index),
          })),
        },
      ],
    };
  }
  if (type === 'funnel') {
    return {
      animation: !still,
      color: colors,
      tooltip: { trigger: 'item', valueFormatter: format },
      legend: options['legend'] === false ? undefined : { bottom: 0, textStyle: { color: text } },
      series: [
        {
          type: 'funnel',
          left: '8%',
          right: '8%',
          top: 8,
          bottom: options['legend'] === false ? 8 : 36,
          sort: 'none',
          label: { show: options['labels'] !== false, color: text },
          data: drawn.map((group, index) => ({
            name: keys[index],
            value: Number(group.values[0] ?? 0),
            ...faint(index),
          })),
        },
      ],
    };
  }
  if (type === 'treemap') {
    return {
      animation: !still,
      color: colors,
      tooltip: { valueFormatter: format },
      series: [
        {
          type: 'treemap',
          roam: false,
          nodeClick: false,
          breadcrumb: { show: false },
          top: 0,
          bottom: 0,
          left: 0,
          right: 0,
          label: {
            show: options['labels'] !== false,
            lineHeight: 18,
            formatter: (mark: { name: string; value: number }) =>
              `${mark.name}\n${format(mark.value)}`,
          },
          data: drawn.map((group, index) => ({
            name: keys[index],
            value: Number(group.values[0] ?? 0),
            itemStyle: {
              color: colors[index % Math.max(1, colors.length)],
              ...(faint(index).itemStyle ?? {}),
            },
          })),
        },
      ],
    };
  }
  if (type === 'calendar') {
    const days = drawn.flatMap((group) => (group.key ? [group.key] : [])).sort();
    const values = drawn.map((group) => Number(group.values[0] ?? 0));
    return {
      animation: false,
      tooltip: {
        formatter: (mark: { value: [string, number] }) =>
          labelledTooltip(mark.value[0], format(mark.value[1])),
      },
      visualMap: {
        show: false,
        min: Math.min(...values),
        max: Math.max(...values),
        inRange: { color: [border, colors[0]] },
      },
      calendar: {
        range: [days[0], days[days.length - 1]],
        top: 28,
        left: 36,
        right: 8,
        bottom: 8,
        cellSize: ['auto', 'auto'],
        splitLine: { show: false },
        itemStyle: { borderColor: token('--surface'), color: 'transparent' },
        dayLabel: {
          color: text,
          firstDay: 1,
          nameMap: [0, 1, 2, 3, 4, 5, 6].map((day) =>
            new Intl.DateTimeFormat(locale, { weekday: 'narrow', timeZone: 'UTC' }).format(
              Date.UTC(2023, 0, 1 + day),
            ),
          ),
        },
        monthLabel: {
          color: text,
          nameMap: [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11].map((month) =>
            new Intl.DateTimeFormat(locale, { month: 'short', timeZone: 'UTC' }).format(
              Date.UTC(2023, month, 1),
            ),
          ),
        },
        yearLabel: { show: false },
      },
      series: [
        {
          type: 'heatmap',
          coordinateSystem: 'calendar',
          data: drawn.map((group) => [group.key, Number(group.values[0] ?? 0)]),
        },
      ],
    };
  }
  if (type === 'waterfall') {
    // Each bar starts where the last ended, on an invisible bar under it.
    let running = 0;
    const steps = drawn.map((group) => {
      const value = Number(group.values[0] ?? 0);
      const from = running;
      running += value;
      return { value, base: Math.min(from, running) };
    });
    const closed = options['total'] === true;
    const names = closed ? [...keys, t('dashboards.total')] : keys;
    const barOf = (kept: (value: number) => boolean) => [
      ...steps.map((step, index) =>
        kept(step.value)
          ? { value: Math.abs(step.value), ...faint(index) }
          : { value: 0, itemStyle: { opacity: 0 } },
      ),
      ...(closed ? [{ value: 0, itemStyle: { opacity: 0 } }] : []),
    ];
    return {
      animation: !still,
      tooltip: {
        trigger: 'item',
        formatter: (mark: { dataIndex: number; name: string }) =>
          labelledTooltip(mark.name, format(steps[mark.dataIndex]?.value ?? running)),
      },
      grid: { left: 8, right: 16, top: 16, bottom: 8, containLabel: true },
      xAxis: {
        type: 'category',
        data: names,
        // Each step is a part of the sentence, so none of them is skipped.
        axisLabel: { color: text, interval: 0 },
        axisLine: { lineStyle: { color: border } },
      },
      yAxis: {
        type: 'value',
        axisLabel: { color: text, formatter: (value: number) => format(value) },
        splitLine: { lineStyle: { color: border } },
      },
      series: [
        {
          type: 'bar',
          stack: 'flow',
          silent: true,
          itemStyle: { color: 'transparent' },
          data: [...steps.map((step) => step.base), ...(closed ? [0] : [])],
        },
        {
          type: 'bar',
          stack: 'flow',
          itemStyle: { color: colors[0] },
          label: {
            show: options['labels'] === true,
            color: text,
            formatter: (mark: { value: number }) => (mark.value ? format(mark.value) : ''),
          },
          data: barOf((value) => value >= 0),
        },
        {
          type: 'bar',
          stack: 'flow',
          itemStyle: { color: colors[1] },
          data: barOf((value) => value < 0),
        },
        ...(closed
          ? [
              {
                type: 'bar',
                stack: 'flow',
                itemStyle: { color: colors[2] },
                data: [...steps.map(() => 0), Math.max(running, 0)],
              },
            ]
          : []),
      ],
    };
  }
  const lines =
    type === 'combo'
      ? Array.isArray(options['lines'])
        ? (options['lines'] as string[])
        : measures.slice(-1)
      : [];
  const horizontal = type === 'bar' && options['horizontal'] === true;
  const percent = type === 'bar' && options['percent'] === true;
  const stacked = options['stacked'] === true || percent;
  const totals = groups.map((group) =>
    group.values.reduce<number>((sum, value) => sum + Number(value ?? 0), 0),
  );
  const category = {
    type: 'category',
    data: keys,
    axisLabel: { color: text },
    axisLine: { lineStyle: { color: border } },
  };
  const share = (value: number | null) => (value === null ? '—' : shareText(value, 100, locale));
  // An axis is formatted as the first measure it carries: a combo's left one as
  // its bars, its right one as its lines (#726).
  const bars = measures.filter((measure) => !lines.includes(measure));
  const axisFormat = formatOf(bars[0] ?? measures[0]);
  const lineFormat = formatOf(lines[0]);
  const values = {
    type: 'value',
    axisLabel: {
      color: text,
      formatter: percent ? '{value}%' : (value: number) => axisFormat(value),
    },
    splitLine: { lineStyle: { color: border } },
    ...(percent ? { max: 100 } : {}),
  };
  return {
    color: colors,
    tooltip: { trigger: 'axis', valueFormatter: percent ? share : format },
    legend: legend ? { bottom: 0, textStyle: { color: text } } : undefined,
    grid: { left: 8, right: 16, top: 16, bottom: legend ? 36 : 8, containLabel: true },
    xAxis: horizontal ? values : category,
    // The lines of a combo measure something else, on an axis of their own.
    yAxis: horizontal
      ? category
      : type === 'combo'
        ? [
            values,
            {
              type: 'value',
              // Formatted as the lines it carries, a currency as a currency (#717, #726).
              axisLabel: { color: text, formatter: (value: number) => lineFormat(value) },
              splitLine: { show: false },
            },
          ]
        : values,
    series: measures.map((measure, index) => ({
      name: measureName(measure, options, t('dashboards.count')),
      type: type === 'bar' || (type === 'combo' && !lines.includes(measure)) ? 'bar' : 'line',
      ...(lines.includes(measure) ? { yAxisIndex: 1 } : {}),
      smooth: options['smooth'] === true,
      ...(type === 'area' ? { areaStyle: { opacity: 0.25 } } : {}),
      ...(stacked ? { stack: 'all' } : {}),
      // Its tooltip and its labels in its own format (#726).
      tooltip: { valueFormatter: percent ? share : formatOf(measure) },
      label: {
        show: options['labels'] === true,
        color: text,
        formatter: (mark: { value: number | null }) =>
          percent ? share(mark.value) : formatOf(measure)(mark.value),
      },
      data: groups.map((group, at) => {
        const value = drawnValue(group.values[index]);
        return {
          value:
            value === null
              ? null
              : percent
                ? totals[at]
                  ? (value / (totals[at] as number)) * 100
                  : 0
                : value,
          ...faint(at),
        };
      }),
    })),
  };
}

/**
 * A chart that draws what it is given (#489). It is created once, when it is
 * mounted, and a new option updates it in place: a read that brings new values
 * moves the marks from the old values to the new ones, and one that brings the
 * same values changes nothing. Creating it again on each read drew every chart
 * from zero, and the dashboard blinked each time it was read.
 */
function Plot({
  option,
  label,
  onClick,
}: {
  option: object;
  label: string;
  /** A mark clicked, by the index of its datum; nothing is clickable without it. */
  onClick?: ((index: number) => void) | undefined;
}) {
  const host = useRef<HTMLDivElement>(null);
  const chart = useRef<echarts.ECharts | null>(null);
  const clicked = useRef(onClick);
  clicked.current = onClick;
  useEffect(() => {
    if (!host.current) return undefined;
    const drawn = echarts.init(host.current, undefined, { renderer: 'svg' });
    chart.current = drawn;
    drawn.on('click', (mark) => clicked.current?.(mark.dataIndex));
    const resize = new ResizeObserver(() => drawn.resize());
    resize.observe(host.current);
    return () => {
      resize.disconnect();
      drawn.dispose();
      chart.current = null;
    };
  }, []);
  useEffect(() => {
    // Merged by position, so each series keeps its marks and moves them to the
    // new values; replacing the series would draw them from zero again. A
    // component draws as many series on every read, by its definition.
    chart.current?.setOption(option as echarts.EChartsCoreOption);
  }, [option]);
  return <div ref={host} className="dash-chart" role="img" aria-label={label} />;
}

/** A gauge (#370): one measure against its goal. */
export function Gauge({
  value,
  options,
  locale,
  still,
}: {
  value: unknown;
  options: Record<string, unknown>;
  locale: string;
  still: boolean;
}) {
  const { t } = useTranslation();
  const goal = Number(options['goal']);
  const reached = Number(value ?? 0);
  const option = useMemo(() => {
    const text = token('--text-soft');
    return {
      animation: !still,
      series: [
        {
          type: 'gauge',
          min: 0,
          max: goal,
          radius: '95%',
          center: ['50%', '62%'],
          startAngle: 200,
          endAngle: -20,
          pointer: { show: false },
          axisTick: { show: false },
          splitLine: { show: false },
          axisLabel: { show: false },
          progress: { show: true, roundCap: true, width: 14, itemStyle: { color: palette()[0] } },
          axisLine: { roundCap: true, lineStyle: { width: 14, color: [[1, token('--track')]] } },
          detail: {
            valueAnimation: false,
            offsetCenter: [0, 0],
            fontSize: 22,
            color: token('--text'),
            formatter: () => formatValue(reached, options, locale),
          },
          title: { offsetCenter: [0, '38%'], color: text, fontSize: 12 },
          data: [
            {
              value: Math.min(reached, goal),
              name: t('dashboards.ofGoal', { goal: formatValue(goal, options, locale) }),
            },
          ],
        },
      ],
    };
  }, [goal, reached, options, locale, still, t]);
  return <Plot option={option} label={t('dashboards.ofGoal', { goal: String(goal) })} />;
}

/** A scatter (#370): a point per row, coloured by a column when the table has one. */
export function Scatter({
  rows,
  options,
  locale,
  still,
}: {
  rows: Rows;
  options: Record<string, unknown>;
  locale: string;
  still: boolean;
}) {
  const { t } = useTranslation();
  const option = useMemo(() => {
    const [x, y] = [String(options['x']), String(options['y'])];
    const text = token('--text-soft');
    const border = token('--border');
    const colorColumn = typeof options['color'] === 'string' ? options['color'] : null;
    const sizes = options['size']
      ? rows.map((row) => Number(row.values[String(options['size'])] ?? 0))
      : [];
    const largest = Math.max(1, ...sizes);
    const series = new Map<string, Array<{ name: string; value: number[] }>>();
    rows.forEach((row, index) => {
      const key = colorColumn ? String(row.values[colorColumn] ?? t('dashboards.none')) : '';
      const label = options['label'] ? String(row.values[String(options['label'])] ?? '') : '';
      const points = series.get(key) ?? [];
      points.push({
        name: label,
        value: [
          Number(row.values[x] ?? 0),
          Number(row.values[y] ?? 0),
          sizes[index] !== undefined ? 8 + ((sizes[index] as number) / largest) * 28 : 12,
        ],
      });
      series.set(key, points);
    });
    const axis = (name: string) => ({
      type: 'value',
      name,
      nameTextStyle: { color: text },
      axisLabel: {
        color: text,
        formatter: (value: number) => formatValue(value, options, locale),
      },
      splitLine: { lineStyle: { color: border } },
      scale: true,
    });
    return {
      animation: !still,
      color: palette(),
      tooltip: {
        formatter: (mark: { name: string; value: number[] }) =>
          pointTooltip(
            mark.name,
            { name: x, value: formatValue(mark.value[0], options, locale) },
            { name: y, value: formatValue(mark.value[1], options, locale) },
          ),
      },
      legend: colorColumn ? { bottom: 0, textStyle: { color: text } } : undefined,
      grid: { left: 8, right: 24, top: 24, bottom: colorColumn ? 36 : 8, containLabel: true },
      xAxis: axis(x),
      yAxis: axis(y),
      series: [...series].map(([name, data]) => ({
        name,
        type: 'scatter',
        data,
        symbolSize: (value: number[]) => value[2],
      })),
    };
  }, [rows, options, locale, still, t]);
  if (rows.length === 0) return <p className="dash-empty">{t('dashboards.noRows')}</p>;
  return <Plot option={option} label={`${String(options['x'])}, ${String(options['y'])}`} />;
}

/** What a heatmap draws: the matrix the server added up. */
export interface HeatmapData {
  columns?: Array<string | null>;
  rows?: Array<{ key: string | null; cells: Array<number | string | null> }>;
}

/**
 * The ECharts option of a heatmap (#370). Its rows and columns come in the
 * order the server answers — the enum of their column, or the order the
 * definition lists — the first row on top, where ECharts draws a category
 * axis from the bottom up; each cell writes its value, and a legend under the
 * matrix says what a shade means (#716).
 */
export function heatmapOption(input: {
  data: HeatmapData;
  options: Record<string, unknown>;
  locale: string;
  still: boolean;
  none: string;
}): Record<string, unknown> {
  const { data, options, locale, still, none } = input;
  const text = token('--text-soft');
  const format = (value: unknown) => formatValue(value, options, locale);
  const columns = (data.columns ?? []).map((column) => column ?? none);
  const rows = data.rows ?? [];
  const cells = rows.flatMap((row, y) =>
    row.cells.flatMap((cell, x) => (cell === null ? [] : [[x, y, Number(cell)] as const])),
  );
  const values = cells.map((cell) => cell[2]);
  const min = Math.min(0, ...values);
  const max = Math.max(1, ...values);
  // A dark cell writes its value in the colour drawn on the accent, a light one in the text's.
  const onDark = token('--on-accent');
  const onLight = token('--text');
  const labels = options['labels'] !== false;
  return {
    animation: !still,
    tooltip: {
      formatter: (mark: { value: number[] }) =>
        cellTooltip(
          rows[mark.value[1] as number]?.key ?? '',
          columns[mark.value[0] as number] ?? '',
          formatValue(mark.value[2], options, locale),
        ),
    },
    grid: { left: 8, right: 8, top: 8, bottom: 40, containLabel: true },
    xAxis: { type: 'category', data: columns, axisLabel: { color: text } },
    yAxis: {
      type: 'category',
      inverse: true,
      data: rows.map((row) => row.key ?? none),
      axisLabel: { color: text },
    },
    visualMap: {
      show: true,
      orient: 'horizontal',
      left: 'center',
      bottom: 0,
      itemWidth: 10,
      itemHeight: 120,
      calculable: false,
      text: [format(max), format(min)],
      textStyle: { color: text },
      min,
      max,
      inRange: { color: [token('--track'), palette()[0]] },
    },
    series: [
      {
        type: 'heatmap',
        label: { show: labels, formatter: (mark: { value: number[] }) => format(mark.value[2]) },
        data: cells.map(([x, y, value]) => ({
          value: [x, y, value],
          label: { color: (value - min) / (max - min || 1) > 0.5 ? onDark : onLight },
        })),
      },
    ],
  };
}

/** A heatmap (#370): a matrix in colour, from what the matrix adds up. */
export function Heatmap({
  data,
  options,
  locale,
  still,
}: {
  data: HeatmapData;
  options: Record<string, unknown>;
  locale: string;
  still: boolean;
}) {
  const { t } = useTranslation();
  const option = useMemo(
    () => heatmapOption({ data, options, locale, still, none: t('dashboards.none') }),
    [data, options, locale, still, t],
  );
  if ((data.rows ?? []).length === 0) return <p className="dash-empty">{t('dashboards.noRows')}</p>;
  return <Plot option={option} label={t('dashboards.total')} />;
}

/** A timeline (#370): the events of a table in the order they happen. */
export function Timeline({
  rows,
  options,
  locale,
  noteOf,
}: {
  rows: Rows;
  options: Record<string, unknown>;
  locale: string;
  noteOf?: NoteOf;
}) {
  const { t } = useTranslation();
  const date = String(options['date']);
  const ordered = rows
    .filter((row) => typeof row.values[date] === 'string')
    .sort((a, b) => String(a.values[date]).localeCompare(String(b.values[date])));
  if (ordered.length === 0) return <p className="dash-empty">{t('dashboards.noRows')}</p>;
  const day = new Intl.DateTimeFormat(locale, { dateStyle: 'medium', timeZone: 'UTC' });
  return (
    <ol className="dash-timeline">
      {ordered.map((row) => {
        const when = String(row.values[date]);
        const detail = options['detail'] ? row.values[String(options['detail'])] : undefined;
        const group = options['group'] ? row.values[String(options['group'])] : undefined;
        return (
          <li key={row.rowId} className="dash-timeline-item">
            <time dateTime={when}>
              {day.format(new Date(when.length === 10 ? `${when}T00:00:00Z` : when))}
            </time>
            <span className="dash-timeline-title">
              <Led to={noteOf?.(row.rowId)}>
                {String(row.values[String(options['title'])] ?? '')}
              </Led>
            </span>
            {group !== undefined ? <span className="dash-card-mark">{String(group)}</span> : null}
            {detail !== undefined ? (
              <span className="dash-card-detail">{String(detail)}</span>
            ) : null}
          </li>
        );
      })}
    </ol>
  );
}

/**
 * The formatting a table component asks of a number column: a bar, a colour
 * scale or icons. A bar is as long as its value from zero, against the column's
 * largest, so the smallest value still draws one and only a zero draws none;
 * from the column's minimum, the smallest drew nothing, as if it were empty
 * (#713). A scale and icons place a value between the column's least and most.
 */
export function ruleStyle(
  rule: Record<string, unknown>,
  value: number,
  min: number,
  max: number,
): { style?: React.CSSProperties; icon?: string } {
  if (rule['kind'] === 'bar') {
    const reach = Math.max(Math.abs(min), Math.abs(max));
    const length = reach === 0 ? 0 : (Math.abs(value) / reach) * 100;
    return {
      style: {
        backgroundImage: `linear-gradient(90deg, var(--chart-bar) ${length}%, transparent ${length}%)`,
      },
    };
  }
  if (rule['kind'] !== 'scale' && rule['kind'] !== 'icons') return {};
  const share = max === min ? 1 : (value - min) / (max - min);
  if (rule['kind'] === 'scale') {
    return {
      style: {
        backgroundColor: `color-mix(in srgb, var(--seq-evergreen) ${Math.round(share * 45)}%, transparent)`,
      },
    };
  }
  return { icon: share >= 2 / 3 ? '▲' : share <= 1 / 3 ? '▼' : '●' };
}

export function RowsTable({
  columns,
  rows,
  total,
  options,
  page,
  onPage,
  locale,
  noteOf,
}: {
  columns: Columns;
  rows: Rows;
  total: number;
  options: Record<string, unknown>;
  page: number;
  onPage: (page: number) => void;
  locale: string;
  noteOf?: NoteOf;
}) {
  const { t } = useTranslation();
  const rules = Array.isArray(options['rules'])
    ? (options['rules'] as Array<Record<string, unknown>>)
    : [];
  const size = typeof options['pageSize'] === 'number' ? Math.min(100, options['pageSize']) : 10;
  // A column written plain shows its numbers with no digit grouping, a year as 2023 (#719).
  const plain = new Set(
    rules.filter((rule) => rule['kind'] === 'plain').map((rule) => String(rule['column'])),
  );
  const ranges = new Map(
    rules
      .filter((rule) => rule['kind'] !== 'plain')
      .map((rule) => {
        const values = rows
          .map((row) => Number(row.values[String(rule['column'])]))
          .filter(Number.isFinite);
        return [
          String(rule['column']),
          { min: Math.min(...values), max: Math.max(...values), rule },
        ] as const;
      }),
  );
  const pages = Math.max(1, Math.ceil(total / size));
  if (total === 0) return <p className="dash-empty">{t('dashboards.noRows')}</p>;
  return (
    <>
      <div className="tables-grid-scroll">
        <table className="tables-grid">
          <thead>
            <tr>
              {columns.map((column) => (
                <th
                  key={column.name}
                  scope="col"
                  className={numeric(column) ? 'is-numeric' : undefined}
                >
                  {columnHeading(column.name, options)}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {rows.map((row) => (
              <tr key={row.rowId}>
                {columns.map((column, index) => {
                  const value = row.values[column.name];
                  const range = ranges.get(column.name);
                  const styled =
                    range && typeof value === 'number'
                      ? ruleStyle(range.rule, value, range.min, range.max)
                      : {};
                  return (
                    <td
                      key={column.name}
                      className={numeric(column) ? 'is-numeric' : undefined}
                      style={styled.style}
                    >
                      {styled.icon ? <span className="dash-rule-icon">{styled.icon} </span> : null}
                      <Led to={index === 0 ? noteOf?.(row.rowId) : undefined}>
                        {cellText(column, value, locale, t, plain.has(column.name))}
                      </Led>
                    </td>
                  );
                })}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <ListPager page={page} pages={pages} total={total} size={size} onPage={onPage} />
    </>
  );
}

function numeric(column: { type: string }): boolean {
  return column.type === 'number' || column.type === 'integer';
}

/** A cell of a table component in the reader's language; `plain`, a number with no digit grouping (#719). */
export function cellText(
  column: { type: string },
  value: unknown,
  locale: string,
  t: (key: string) => string,
  plain = false,
): string {
  if (value === undefined || value === null) return '';
  if (numeric(column) && typeof value === 'number')
    return new Intl.NumberFormat(locale, {
      maximumFractionDigits: 20,
      useGrouping: !plain,
    }).format(value);
  if (column.type === 'boolean') return value === true ? t('tables.true') : t('tables.false');
  if (column.type === 'date' && typeof value === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(value)) {
    return new Intl.DateTimeFormat(locale, { timeZone: 'UTC' }).format(
      new Date(`${value}T00:00:00Z`),
    );
  }
  return Array.isArray(value) ? value.join(', ') : String(value);
}

/**
 * A Gantt (#368): a bar per row from its start to its end, filled as far as
 * its progress, against the months it spans; rows sharing a group stay together.
 */
export function Gantt({
  rows,
  options,
  locale,
}: {
  rows: Rows;
  options: Record<string, unknown>;
  locale: string;
}) {
  const { t } = useTranslation();
  // The width the scale is drawn at decides how many months keep a label (#383).
  // Measured whenever the scale appears, which is only once there are rows.
  const [scaleWidth, setScaleWidth] = useState(0);
  const observer = useRef<ResizeObserver | null>(null);
  const scaleRef = useCallback((element: HTMLDivElement | null) => {
    observer.current?.disconnect();
    observer.current = null;
    if (!element) return;
    setScaleWidth(element.getBoundingClientRect().width);
    if (typeof ResizeObserver === 'undefined') return;
    observer.current = new ResizeObserver(([entry]) => {
      if (entry) setScaleWidth(entry.contentRect.width);
    });
    observer.current.observe(element);
  }, []);
  const at = (value: unknown) =>
    typeof value === 'string'
      ? Date.parse(value.length === 10 ? `${value}T00:00:00Z` : value)
      : NaN;
  const items = rows
    .map((row) => ({
      id: row.rowId,
      title: String(row.values[String(options['title'])] ?? ''),
      start: at(row.values[String(options['start'])]),
      end: at(row.values[String(options['end'])]),
      progress: options['progress'] ? Number(row.values[String(options['progress'])] ?? 0) : null,
      group: options['group'] ? String(row.values[String(options['group'])] ?? '') : '',
    }))
    .filter((item) => Number.isFinite(item.start) && Number.isFinite(item.end))
    .sort((a, b) => a.group.localeCompare(b.group) || a.start - b.start);
  if (items.length === 0) return <p className="dash-empty">{t('dashboards.noRows')}</p>;
  const from = Math.min(...items.map((item) => item.start));
  const to = Math.max(...items.map((item) => Math.max(item.end, item.start))) + 86_400_000;
  const span = to - from;
  const months = ganttScale({ from, to, locale, widthPx: scaleWidth });
  const day = new Intl.DateTimeFormat(locale, { dateStyle: 'short', timeZone: 'UTC' });
  return (
    <div className="dash-gantt">
      <div className="dash-gantt-scale" aria-hidden="true" ref={scaleRef}>
        {months.map((month) => (
          <span key={month.at} style={{ left: `${month.left}%` }}>
            {month.label}
          </span>
        ))}
      </div>
      <ul>
        {items.map((item) => {
          const left = ((item.start - from) / span) * 100;
          const width = Math.max(0.8, ((item.end + 86_400_000 - item.start) / span) * 100);
          return (
            <li key={item.id} className="dash-gantt-row">
              <span className="dash-gantt-title" title={item.title}>
                {item.group ? <span className="dash-gantt-group">{item.group} · </span> : null}
                {item.title}
              </span>
              <span className="dash-gantt-track">
                <span
                  className="dash-gantt-bar"
                  style={{ left: `${left}%`, width: `${width}%` }}
                  title={`${day.format(item.start)} – ${day.format(item.end)}`}
                >
                  {item.progress !== null ? (
                    <span
                      className="dash-gantt-done"
                      style={{ width: `${Math.max(0, Math.min(100, item.progress))}%` }}
                    />
                  ) : null}
                </span>
              </span>
            </li>
          );
        })}
      </ul>
    </div>
  );
}

/** A WBS tree (#369): each row under its parent, its progress rolled up from its children. */
export function Wbs({ rows, options }: { rows: Rows; options: Record<string, unknown> }) {
  const { t } = useTranslation();
  const lines = wbsLines(wbsTree(rows, options));
  if (lines.length === 0) return <p className="dash-empty">{t('dashboards.noRows')}</p>;
  return (
    <ul className="dash-wbs">
      {lines.map((line) => (
        <li
          key={line.id}
          className={`dash-wbs-row${line.children.length > 0 ? ' is-parent' : ''}`}
          style={{ paddingLeft: `${line.depth * 1.25}rem` }}
        >
          <span className="dash-wbs-code">{line.code}</span>
          <span className="dash-wbs-title" title={line.title}>
            {line.title}
          </span>
          {line.progress !== null ? (
            <span className="dash-wbs-progress">
              <span className="dash-kpi-track">
                <span
                  className="dash-kpi-fill"
                  style={{ width: `${Math.max(0, Math.min(100, line.progress))}%` }}
                />
              </span>
              <span className="dash-wbs-percent">{Math.round(line.progress)}%</span>
            </span>
          ) : null}
        </li>
      ))}
    </ul>
  );
}

/** A matrix (#369): rows by columns, with what each row and column adds up to. */
export function Matrix({
  data,
  options,
  locale,
}: {
  data: {
    columns?: Array<string | null>;
    rows?: Array<{
      key: string | null;
      cells: Array<number | string | null>;
      total: number | string | null;
    }>;
    totals?: Array<number | string | null>;
    grand?: number | string | null;
  };
  options: Record<string, unknown>;
  locale: string;
}) {
  const { t } = useTranslation();
  const columns = data.columns ?? [];
  const rows = data.rows ?? [];
  const totals = options['totals'] !== false;
  const value = (cell: unknown) => formatValue(cell, options, locale);
  if (rows.length === 0) return <p className="dash-empty">{t('dashboards.noRows')}</p>;
  return (
    <div className="tables-grid-scroll">
      <table className="tables-grid dash-matrix">
        <thead>
          <tr>
            <th scope="col" />
            {columns.map((column) => (
              <th key={column ?? ''} scope="col" className="is-numeric">
                {column ?? t('dashboards.none')}
              </th>
            ))}
            {totals ? (
              <th scope="col" className="is-numeric">
                {t('dashboards.total')}
              </th>
            ) : null}
          </tr>
        </thead>
        <tbody>
          {rows.map((row) => (
            <tr key={row.key ?? ''}>
              <th scope="row">{row.key ?? t('dashboards.none')}</th>
              {row.cells.map((cell, index) => (
                <td key={columns[index] ?? ''} className="is-numeric">
                  {value(cell)}
                </td>
              ))}
              {totals ? <td className="is-numeric is-total">{value(row.total)}</td> : null}
            </tr>
          ))}
        </tbody>
        {totals ? (
          <tfoot>
            <tr>
              <th scope="row">{t('dashboards.total')}</th>
              {(data.totals ?? []).map((cell, index) => (
                <td key={columns[index] ?? ''} className="is-numeric is-total">
                  {value(cell)}
                </td>
              ))}
              <td className="is-numeric is-total">{value(data.grand)}</td>
            </tr>
          </tfoot>
        ) : null}
      </table>
    </div>
  );
}

/**
 * The lanes of a Kanban, in order (#714): those the definition names in
 * `options.lanes`, or else every value of the column's `enum`, a lane even with
 * no card; then the values outside them, in the enum's order and then as they
 * first appear, so a value the enum does not hold comes last.
 */
export function kanbanLanes(input: {
  /** The lane of each row, in the order of the rows. */
  values: readonly string[];
  named: readonly string[];
  allowed: readonly string[] | null;
}): string[] {
  const allowed = input.allowed ?? [];
  const lanes = input.named.length > 0 ? [...input.named] : [...allowed];
  const rest = [...new Set(input.values)].filter((value) => !lanes.includes(value));
  const rank = (value: string) => {
    const at = allowed.indexOf(value);
    return at === -1 ? allowed.length : at;
  };
  return [...lanes, ...rest.sort((a, b) => rank(a) - rank(b))];
}

/** A Kanban (#368): a lane per value of a column, a card per row, in the order of its lanes. */
export function Kanban({
  rows,
  columns,
  total,
  options,
  noteOf,
}: {
  rows: Rows;
  columns: Columns;
  total: number;
  options: Record<string, unknown>;
  noteOf?: NoteOf;
}) {
  const { t } = useTranslation();
  const written = String(options['lane']);
  // The column as the table names it, however the definition wrote its case.
  const column =
    columns.find((each) => each.name === written) ??
    columns.find((each) => each.name.toLowerCase() === written.toLowerCase());
  const lane = column?.name ?? written;
  const named = Array.isArray(options['lanes']) ? (options['lanes'] as unknown[]).map(String) : [];
  const lanes = kanbanLanes({
    values: rows.map((row) => String(row.values[lane] ?? t('dashboards.none'))),
    named,
    allowed: column?.type === 'string' ? (column.enum ?? null) : null,
  });
  const colors = palette();
  const colorColumn = typeof options['color'] === 'string' ? options['color'] : null;
  const shades = new Map<string, string>();
  return (
    <div className="dash-kanban">
      {lanes.map((name) => {
        const cards = rows.filter(
          (row) => String(row.values[lane] ?? t('dashboards.none')) === name,
        );
        return (
          <section key={name} className="dash-lane" aria-label={name}>
            <h3 className="dash-lane-head">
              {name} <span className="dash-lane-count">{cards.length}</span>
            </h3>
            <ul>
              {cards.map((row) => {
                const mark = colorColumn ? String(row.values[colorColumn] ?? '') : '';
                if (mark && !shades.has(mark))
                  shades.set(mark, colors[shades.size % Math.max(1, colors.length)] ?? '');
                return (
                  <li
                    key={row.rowId}
                    className="dash-card"
                    style={mark ? { borderLeftColor: shades.get(mark) } : undefined}
                  >
                    <span className="dash-card-title">
                      <Led to={noteOf?.(row.rowId)}>
                        {String(row.values[String(options['card'])] ?? '')}
                      </Led>
                    </span>
                    {options['detail'] ? (
                      <span className="dash-card-detail">
                        {String(row.values[String(options['detail'])] ?? '')}
                      </span>
                    ) : null}
                    {mark ? <span className="dash-card-mark">{mark}</span> : null}
                  </li>
                );
              })}
            </ul>
          </section>
        );
      })}
      {total > rows.length ? (
        <p className="dash-empty">{t('dashboards.moreRows', { count: total - rows.length })}</p>
      ) : null}
    </div>
  );
}

export function TextBlock({ notebookId, markdown }: { notebookId: string; markdown: string }) {
  return (
    <NoteContent
      raw={markdown}
      notebookId={notebookId}
      baseRevision={null}
      writable={false}
      write={() => Promise.reject(new Error('A dashboard writes nothing.'))}
      invalidates={queryKeys.notebookDashboards(notebookId)}
      actions={false}
    />
  );
}
