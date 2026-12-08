// @vitest-environment happy-dom
/**
 * The filter of a shelf by tags as a field of chips (#631): a tag the shelf
 * carries is chosen from the list, a filter is written in the field, what is
 * no filter is refused, and with no tag on the shelf the list says how to
 * give one.
 */

import { act, useState } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { TagFilter as TagFilterType } from './TagFilter';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let TagFilter: typeof TagFilterType;
let host: HTMLDivElement;
let root: Root;

beforeAll(async () => {
  await (await import('../../i18n')).default.changeLanguage('en_US');
  ({ TagFilter } = await import('./TagFilter'));
}, 30_000);

function Shelf({ suggestions }: { suggestions: string[] }) {
  const [filters, setFilters] = useState<string[]>([]);
  return (
    <>
      <TagFilter filters={filters} suggestions={suggestions} onChange={setFilters} />
      <output>{JSON.stringify(filters)}</output>
    </>
  );
}

async function mount(suggestions: string[]): Promise<void> {
  await act(async () => root.render(<Shelf suggestions={suggestions} />));
}

const field = () => host.querySelector<HTMLInputElement>('input[role="combobox"]')!;
const chosen = (): string[] => JSON.parse(host.querySelector('output')!.textContent!);
const lines = () => [...host.querySelectorAll('[role="option"]')].map((each) => each.textContent);

async function type(text: string): Promise<void> {
  const input = field();
  await act(async () => input.focus());
  const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!;
  await act(async () => {
    setter.call(input, text);
    input.dispatchEvent(new Event('input', { bubbles: true }));
  });
}

async function press(key: string): Promise<void> {
  await act(async () => {
    field().dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true }));
  });
}

beforeEach(() => {
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
});

afterEach(() => {
  act(() => root.unmount());
  document.body.innerHTML = '';
});

describe('the tag filter of a shelf', () => {
  it('offers the tags the shelf carries, and a choice sits in the field as a chip', async () => {
    await mount(['semester:1', 'college']);
    await act(async () => field().focus());
    expect(lines()).toEqual(['semester:1', 'college']);
    const college = [...host.querySelectorAll('[role="option"]')][1]!;
    await act(async () => {
      college.dispatchEvent(new MouseEvent('mousedown', { bubbles: true }));
    });
    expect(chosen()).toEqual(['college']);
    expect(host.querySelector('.chip-select-chip')?.textContent).toBe('college');
  });

  it('takes a filter written in the field, a key alone included, offered first', async () => {
    await mount(['semester:1']);
    await type('semester:');
    expect(lines()[0]).toBe('Filter by “semester:”');
    expect(lines()).toContain('semester:1');
    await press('Enter');
    expect(chosen()).toEqual(['semester:']);
    expect(field().value).toBe('');
  });

  it('refuses what is no filter, keeps the words, and says why', async () => {
    await mount(['semester:1']);
    await type('a,b');
    await press('Enter');
    expect(chosen()).toEqual([]);
    expect(field().value).toBe('a,b');
    expect(field().getAttribute('aria-invalid')).toBe('true');
    expect(host.querySelector('[role="alert"]')?.textContent).toContain('That is no tag');
  });

  it('says how to give a tag when no notebook of the shelf has one', async () => {
    await mount([]);
    await act(async () => field().focus());
    expect(host.querySelector('.chip-select-empty')?.textContent).toContain(
      'No notebook has a tag yet',
    );
  });
});
