import { describe, expect, it } from 'vitest';
import { ganttScale } from './gantt-scale';

const at = (date: string) => Date.parse(`${date}T00:00:00Z`);
// November 2026 to April 2027: six months, the span of #383.
const SPAN = { from: at('2026-11-01'), to: at('2027-04-30') };

describe('the scale of a Gantt (#383)', () => {
  it('labels every month where the width holds them, with the year where it changes', () => {
    const scale = ganttScale({ ...SPAN, locale: 'pt-BR', widthPx: 900 });
    expect(scale.map((month) => month.label)).toEqual([
      'nov. de 2026',
      'dez.',
      'jan. de 2027',
      'fev.',
      'mar.',
      'abr.',
    ]);
    expect(scale[0]?.left).toBe(0);
  });

  it('keeps a tick for every month and a label on as many as a narrow column holds', () => {
    const scale = ganttScale({ ...SPAN, locale: 'pt-BR', widthPx: 160 });
    expect(scale).toHaveLength(6);
    const labelled = scale.filter((month) => month.label !== null);
    expect(labelled.length).toBeLessThan(6);
    expect(labelled.length).toBeGreaterThan(0);
    // A year that changes on a month left unlabelled is said on the next one shown.
    expect(labelled.map((month) => month.label)).toContain('nov. de 2026');
    expect(labelled.some((month) => month.label?.endsWith('2027'))).toBe(true);
  });

  it('labels every month while the width is not measured yet', () => {
    const scale = ganttScale({ ...SPAN, locale: 'en-US', widthPx: 0 });
    expect(scale.map((month) => month.label)).toEqual([
      'Nov 2026',
      'Dec',
      'Jan 2027',
      'Feb',
      'Mar',
      'Apr',
    ]);
  });

  it('writes the year whole, so a Gantt spanning decades names it unambiguously (#715)', () => {
    // The aging windows of a cellar, 2022 to 2050: "Feb 49" read as a day.
    const scale = ganttScale({
      from: at('2022-01-01'),
      to: at('2050-12-31'),
      locale: 'en-US',
      widthPx: 600,
    });
    const labels = scale.flatMap((month) => (month.label ? [month.label] : []));
    expect(labels[0]).toBe('Jan 2022');
    expect(labels.length).toBeGreaterThan(1);
    // Every label of a scale this long changes year, so every one says it in four digits.
    for (const label of labels) expect(label).toMatch(/ \d{4}$/);
    expect(
      ganttScale({ from: at('2049-01-01'), to: at('2049-03-15'), locale: 'pt-BR', widthPx: 900 })
        .map((month) => month.label)
        .filter(Boolean),
    ).toEqual(['jan. de 2049', 'fev.', 'mar.']);
  });

  it('draws nothing for a span of no length', () => {
    expect(ganttScale({ from: 5, to: 5, locale: 'pt-BR', widthPx: 300 })).toEqual([]);
  });
});
