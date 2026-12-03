// @vitest-environment happy-dom
/**
 * A diagram drawn by mermaid prints as it shows (#585). Its SVG styles its
 * shapes from a `<style>` of its own, every rule under the SVG's id, and
 * reaches its arrowheads by `url(#…)`. When `separateIds` renamed the ids of
 * the printed copy and left those alone, no rule matched and every shape fell
 * back to SVG's default black fill.
 */

import { describe, expect, it } from 'vitest';
import { PRINTED_ID, renamedIds, separateIds } from './paginate';

const SVG = 'http://www.w3.org/2000/svg';

/** An element of the SVG namespace, with its attributes and its children. */
function svgOf(
  tag: string,
  attributes: Record<string, string>,
  ...children: (Element | string)[]
): Element {
  const element = document.createElementNS(SVG, tag);
  for (const [name, value] of Object.entries(attributes)) element.setAttribute(name, value);
  for (const child of children) {
    element.append(typeof child === 'string' ? document.createTextNode(child) : child);
  }
  return element;
}

/** The copy of a note holding a flowchart as mermaid draws it, built the way the page holds it. */
function printedCopy(): DocumentFragment {
  const figure = document.createElement('figure');
  figure.className = 'diagram';
  figure.append(
    svgOf(
      'svg',
      { id: 'mmd-0' },
      svgOf(
        'style',
        {},
        '#mmd-0{font-family:sans-serif;fill:#333;}#mmd-0 .node rect{fill:#ECECFF;stroke:#9370DB;}#mmd-0 .marker{fill:#333333;}',
      ),
      svgOf(
        'defs',
        {},
        svgOf(
          'marker',
          { id: 'mmd-0_flowchart-v2-pointEnd', class: 'marker' },
          svgOf('path', { d: 'M 0 0 L 10 5 L 0 10 z' }),
        ),
      ),
      svgOf(
        'g',
        { class: 'node', id: 'mmd-0-flowchart-A-0' },
        svgOf('rect', { width: '80', height: '40' }),
        svgOf('text', {}, 'Write'),
      ),
      svgOf('path', {
        class: 'flowchart-link',
        'marker-end': 'url(#mmd-0_flowchart-v2-pointEnd)',
        d: 'M 80 20 L 120 20',
      }),
    ),
  );
  const content = document.createDocumentFragment();
  content.append(figure);
  return content;
}

/** The selectors of every rule of a stylesheet. */
function selectorsOf(css: string): string[] {
  return [...css.matchAll(/([^{}]+)\{[^}]*\}/g)].map((rule) => (rule[1] ?? '').trim());
}

describe('a diagram in the printed copy (#585)', () => {
  it('keeps every rule of its stylesheet reaching the shapes it styled', () => {
    const content = printedCopy();
    const before = selectorsOf(content.querySelector('style')?.textContent ?? '');
    expect(before.every((selector) => content.querySelector(selector) !== null)).toBe(true);

    separateIds(content);

    const svg = content.querySelector('svg');
    expect(svg?.id).toBe(`${PRINTED_ID}mmd-0`);
    const after = selectorsOf(content.querySelector('style')?.textContent ?? '');
    expect(after).toHaveLength(before.length);
    for (const selector of after) {
      expect(content.querySelector(selector), selector).not.toBeNull();
    }
    // The node's fill reaches its rect: the rule that paints it is the renamed one.
    expect(content.querySelector(`#${PRINTED_ID}mmd-0 .node rect`)).not.toBeNull();
  });

  it('points its arrows at its renamed markers', () => {
    const content = printedCopy();
    separateIds(content);

    const link = content.querySelector('path.flowchart-link');
    expect(link?.getAttribute('marker-end')).toBe(`url(#${PRINTED_ID}mmd-0_flowchart-v2-pointEnd)`);
    expect(content.getElementById(`${PRINTED_ID}mmd-0_flowchart-v2-pointEnd`)).not.toBeNull();
  });

  it('leaves a colour, and an id the note does not hold, as they were', () => {
    const ids = new Set(['mmd-0']);
    expect(renamedIds('#mmd-0 .node{fill:#fff;stroke:#mmd-9}', ids)).toBe(
      `#${PRINTED_ID}mmd-0 .node{fill:#fff;stroke:#mmd-9}`,
    );
    // A longer id that starts the same is another id.
    expect(renamedIds('#mmd-0-flowchart-A-0{}', ids)).toBe('#mmd-0-flowchart-A-0{}');
  });
});
