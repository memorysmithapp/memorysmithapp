// @vitest-environment happy-dom
/**
 * What the page of one note and the page of several lay on paper alike (#746):
 * the paper theme, the scale of the sheet on a narrow screen and the tables.
 */

import { act, createRef } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { drawnTooLarge, LARGEST_PRINT } from './print-notes';
import type * as Sheet from './sheet';
import type * as Preferences from '../../shared/store/preferences';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let sheet: typeof Sheet;
let preferences: typeof Preferences;

beforeAll(async () => {
  sheet = await import('./sheet');
  preferences = await import('../../shared/store/preferences');
});

afterEach(() => vi.unstubAllGlobals());

/** A table `width` pixels wide in a room of `room`, whatever the font size. */
function tableOf(width: number, room: number) {
  const root = document.createElement('div');
  root.innerHTML = '<div><table></table></div>';
  const table = root.querySelector('table')!;
  Object.defineProperty(table, 'scrollWidth', { get: () => width });
  Object.defineProperty(table.parentElement, 'clientWidth', { get: () => room });
  return { root, table };
}

describe('the sheet of a printed page', () => {
  it('turns the paper theme on while the page is open, and gives it back', () => {
    const root = createRoot(document.createElement('div'));
    function Page() {
      sheet.usePaper();
      return null;
    }
    act(() => root.render(<Page />));
    expect(preferences.usePreferences.getState().paper).toBe(true);
    act(() => root.unmount());
    expect(preferences.usePreferences.getState().paper).toBe(false);
  });

  it.each([
    ['portrait', (400 - 16) / ((210 * 96) / 25.4)],
    ['landscape', (400 - 16) / ((297 * 96) / 25.4)],
  ] as const)('scales a %s sheet down to a narrow screen', (orientation, expected) => {
    vi.stubGlobal(
      'ResizeObserver',
      class {
        observe() {}
        disconnect() {}
      },
    );
    const area = createRef<HTMLDivElement>();
    let scale = 0;
    function Page() {
      scale = sheet.useSheetScale(area, orientation);
      return (
        <div
          ref={(element) => {
            if (!element) return;
            Object.defineProperty(element, 'clientWidth', { value: 400, configurable: true });
            area.current = element;
          }}
        />
      );
    }
    const root = createRoot(document.createElement('div'));
    act(() => root.render(<Page />));
    expect(scale).toBeCloseTo(expected, 5);
    act(() => root.unmount());
  });

  it('leaves a table that fits as it is', () => {
    const { root, table } = tableOf(500, 600);
    sheet.fitTables(root, 'shrink');
    expect(table.style.fontSize).toBe('');
    expect(table.className).toBe('');
  });

  it('shrinks a table to the floor, then wraps and breaks what still does not fit', () => {
    const { root, table } = tableOf(2000, 500);
    sheet.fitTables(root, 'shrink');
    expect(table.style.fontSize).toBe('60%');
    expect(table.classList.contains('is-wrapped')).toBe(true);
    expect(table.classList.contains('is-broken')).toBe(true);
  });

  it('never shrinks a table of a notebook that wraps them', () => {
    const { root, table } = tableOf(900, 500);
    sheet.fitTables(root, 'wrap');
    expect(table.style.fontSize).toBe('');
    expect(table.classList.contains('is-broken')).toBe(true);
  });
});

describe('drawnTooLarge (#746)', () => {
  const drawn = (html: string) => {
    const source = document.createElement('div');
    source.innerHTML = html;
    return drawnTooLarge(source);
  };

  it('counts what is read on the page, and not the stylesheet of a diagram', () => {
    const much = 'a'.repeat(2 * LARGEST_PRINT.bytes + 1);
    expect(drawn(`<p>${much}</p>`)).toBe(true);
    expect(drawn(`<div><style>${much}</style><p>One.</p></div>`)).toBe(false);
  });
});
