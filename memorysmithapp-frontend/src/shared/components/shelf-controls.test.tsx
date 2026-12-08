// @vitest-environment happy-dom
/**
 * The controls above a shelf (#600): cards or a list, the order and its
 * direction, each choice kept in the browser for its page, so a page opens as
 * it was left after a reload or signing out and in again.
 */

import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { SHELF_ORDERS, type ShelfOrder, type ShelfPage } from '../lib/shelf-order';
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
    await act(async () => host.querySelector<HTMLButtonElement>('.select-menu-button')!.click());
    // The list is the product's own, rounded and in the theme (#631).
    expect(host.querySelector('[role="listbox"]')).not.toBeNull();
    await act(async () => {
      host
        .querySelector('[role="option"][data-value="notes"]')!
        .dispatchEvent(new MouseEvent('mousedown', { bubbles: true }));
    });
    expect(host.querySelector('[role="listbox"]')).toBeNull();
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
    await act(async () => host.querySelector<HTMLButtonElement>('.select-menu-button')!.click());
    const offered = [...host.querySelectorAll<HTMLElement>('[role="option"]')].map(
      (option) => option.dataset['value'],
    );
    expect(offered).toEqual(['name', 'updated', 'created']);
    expect(shown().order).toBe('updated');
  });
});

describe('the list of one value (#631)', () => {
  it('opens by the arrows, moves, takes with Enter, and closes with Esc', async () => {
    await mount('models');
    // The store of the preferences outlives a test, so the start is read.
    const start = shown().order;
    const next = SHELF_ORDERS.models[SHELF_ORDERS.models.indexOf(start as ShelfOrder) + 1] ?? start;
    const button = host.querySelector<HTMLButtonElement>('.select-menu-button')!;
    const key = (name: string) =>
      act(async () => {
        button.dispatchEvent(new KeyboardEvent('keydown', { key: name, bubbles: true }));
      });
    await key('ArrowDown');
    expect(button.getAttribute('aria-expanded')).toBe('true');
    await key('ArrowDown');
    await key('Enter');
    expect(button.getAttribute('aria-expanded')).toBe('false');
    expect(shown().order).toBe(next);
    await key('ArrowDown');
    await key('Escape');
    expect(host.querySelector('[role="listbox"]')).toBeNull();
    expect(shown().order).toBe(next);
  });
});
