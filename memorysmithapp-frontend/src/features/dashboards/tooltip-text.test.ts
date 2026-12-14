/**
 * A tooltip shows the text of a table and of the dashboard's options as text, never as
 * markup.
 */

import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { cellTooltip, escapeTooltip, labelledTooltip, pointTooltip } from './tooltip-text';

const markup = '<img src=x onerror="alert(1)">';
const shown = '&lt;img src=x onerror=&quot;alert(1)&quot;&gt;';

describe('the text of a tooltip', () => {
  it('escapes every character that could open markup or an attribute', () => {
    expect(escapeTooltip(`a & b < c > d " e ' f`)).toBe('a &amp; b &lt; c &gt; d &quot; e &#39; f');
    expect(escapeTooltip(null)).toBe('');
    expect(escapeTooltip(undefined)).toBe('');
    expect(escapeTooltip(12.5)).toBe('12.5');
  });

  it('shows a calendar day or a waterfall step as text', () => {
    expect(labelledTooltip(markup, markup)).toBe(`${shown}: ${shown}`);
    expect(labelledTooltip('Receita', 'R$ 10,00')).toBe('Receita: R$ 10,00');
  });

  it('shows a scatter point as text, keeping only its own line breaks', () => {
    const tooltip = pointTooltip(
      markup,
      { name: markup, value: '1' },
      { name: 'y', value: markup },
    );
    expect(tooltip).toBe(`${shown}<br/>${shown}: 1<br/>y: ${shown}`);
    expect(tooltip.match(/</g)).toHaveLength(2);
    expect(pointTooltip('', { name: 'x', value: '1' }, { name: 'y', value: '2' })).toBe(
      'x: 1<br/>y: 2',
    );
  });

  it('shows a heatmap cell as text', () => {
    expect(cellTooltip(markup, markup, '3')).toBe(`${shown} · ${shown}: 3`);
  });
});

describe('the charts of a dashboard', () => {
  it('build every tooltip of their own through the functions that escape it', () => {
    // A formatter that returns a template literal would put a value into the page as
    // HTML again; the tooltips ECharts builds itself (`valueFormatter`) escape theirs.
    const source = readFileSync(new URL('./components.tsx', import.meta.url), 'utf8');
    const tooltips = [...source.matchAll(/tooltip: \{/g)].map((m) => {
      let depth = 0;
      for (let at = (m.index ?? 0) + m[0].length - 1; at < source.length; at += 1) {
        if (source[at] === '{') depth += 1;
        if (source[at] === '}') depth -= 1;
        if (depth === 0) return source.slice(m.index, at + 1);
      }
      return source.slice(m.index);
    });
    expect(tooltips.length).toBeGreaterThan(0);
    for (const tooltip of tooltips) {
      if (!/(?<!value)formatter:/.test(tooltip)) continue;
      expect(tooltip).toMatch(/=>\s*(labelledTooltip|pointTooltip|cellTooltip)\(/);
      expect(tooltip).not.toContain('`');
    }
  });
});
