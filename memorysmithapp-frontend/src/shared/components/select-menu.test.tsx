/**
 * One value chosen from a short list (#631, #642), rendered to static markup:
 * what the button says, a value none of the options holds included, and a
 * choice that cannot be changed.
 */

import { describe, expect, it } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { SelectMenu } from './SelectMenu';

const OPTIONS = [
  { value: 'pt-BR', label: 'Português' },
  { value: 'en', label: 'English' },
];

describe('a select in the look of the product (#642)', () => {
  it('says the option chosen', () => {
    const html = renderToStaticMarkup(
      <SelectMenu label="Language" value="en" options={OPTIONS} onChange={() => {}} />,
    );
    expect(html).toContain('English');
    expect(html).not.toContain('is-placeholder');
    expect(html).toContain('aria-label="Language"');
  });

  it('says its placeholder while the value is none of the options', () => {
    const html = renderToStaticMarkup(
      <SelectMenu value="" placeholder="Choose one" options={OPTIONS} onChange={() => {}} />,
    );
    expect(html).toContain('is-placeholder');
    expect(html).toContain('Choose one');
    expect(html).not.toContain('Português');
  });

  it('falls back on the first option when it has no placeholder', () => {
    const html = renderToStaticMarkup(
      <SelectMenu value="" options={OPTIONS} onChange={() => {}} />,
    );
    expect(html).toContain('Português');
  });

  it('cannot be opened when disabled', () => {
    const html = renderToStaticMarkup(
      <SelectMenu value="en" disabled options={OPTIONS} onChange={() => {}} />,
    );
    expect(html).toMatch(/<button[^>]*disabled=""/);
    expect(html).not.toContain('role="listbox"');
  });
});
