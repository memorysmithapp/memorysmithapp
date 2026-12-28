import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

const css = readFileSync(new URL('../../styles.css', import.meta.url), 'utf8');

/** What a rule of the stylesheet declares, by its whole selector. */
const rule = (selector: string) => {
  const start = css.search(new RegExp(`^${selector.replaceAll('.', '\\.')} \\{`, 'm'));
  expect(start, selector).toBeGreaterThan(-1);
  return css.slice(start, css.indexOf('}', start));
};

/**
 * A name too long for its place ends in an ellipsis, which takes a box that
 * clips. On a line as tall as the letter that box also clips the tail of a g,
 * a p or a ç.
 */
describe('the names the menu and the trail shorten', () => {
  it.each(['.nav-row', '.sidebar-fold', '.tree-folder a', '.notebook-breadcrumb'])(
    'leaves room under the line of %s for the tail of a letter',
    (selector) => {
      const height = Number(/line-height: ([\d.]+);/.exec(rule(selector))?.[1]);
      expect(height).toBeGreaterThanOrEqual(1.4);
    },
  );
});
