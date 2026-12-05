// @vitest-environment happy-dom
/**
 * The controls above a shelf (#600): cards or a list, the order and its
 * direction, each choice kept in the browser for its page, so a page opens as
 * it was left after a reload or signing out and in again.
 */

import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { ShelfPage } from '../lib/shelf-order';
import type {
  ShelfControls as ShelfControlsType,
  useShelfChoice as UseShelfChoiceType,
} from './ShelfControls';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let ShelfControls: typeof ShelfControlsType;
let useShelfChoice: typeof UseShelfChoiceType;
let host: HTMLDivElement;
let root: Root;

beforeAll(async () => {
  await (await import('../../i18n')).default.changeLanguage('en_US');
  ({ ShelfControls, useShelfChoice } = await import('./ShelfControls'));
}, 30_000);

function Shelf({ page }: { page: ShelfPage }) {
  const [choice, setChoice] = useShelfChoice(page);
  return (
    <>
      <ShelfControls page={page} choice={choice} onChange={setChoice} />
      <output>{JSON.stringify(choice)}</output>
    </>
  );
}

async function mount(page: ShelfPage): Promise<void> {
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
  await act(async () => root.render(<Shelf page={page} />));
}

function shown(): { view: string; order: string; reversed: boolean } {
  return JSON.parse(host.querySelector('output')!.textContent!);
}

function remembered(): Record<string, unknown> {
  return JSON.parse(localStorage.getItem('memorysmith.preferences') ?? '{}').state?.shelves ?? {};
}

beforeEach(() => localStorage.clear());

afterEach(() => {
  act(() => root.unmount());
  document.body.innerHTML = '';
});

describe('the controls of a shelf', () => {
  it('switch to the list, order and reverse, and the browser keeps it for the page', async () => {
    await mount('notebooks');
    expect(shown()).toEqual({ view: 'cards', order: 'name', reversed: false });

    const list = [...host.querySelectorAll('[role="radio"]')].find((each) =>
      each.textContent?.includes('List'),
    ) as HTMLButtonElement;
    await act(async () => list.click());
    const select = host.querySelector('select')!;
    await act(async () => {
      select.value = 'notes';
      select.dispatchEvent(new Event('change', { bubbles: true }));
    });
    expect(host.textContent).toContain('Most first');
    const direction = host.querySelector('.shelf-direction') as HTMLButtonElement;
    await act(async () => direction.click());

    expect(shown()).toEqual({ view: 'list', order: 'notes', reversed: true });
    expect(direction.getAttribute('aria-pressed')).toBe('true');
    expect(host.textContent).toContain('Fewest first');
    expect(remembered()['notebooks']).toEqual({ view: 'list', order: 'notes', reversed: true });
  });

  it('offers on Community only what its catalog orders by', async () => {
    await mount('community');
    const offered = [...host.querySelectorAll('option')].map((option) => option.value);
    expect(offered).toEqual(['name', 'updated', 'created']);
    expect(shown().order).toBe('updated');
  });
});
