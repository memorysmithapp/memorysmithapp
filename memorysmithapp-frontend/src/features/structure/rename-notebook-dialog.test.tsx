// @vitest-environment happy-dom
/**
 * The rename of a notebook opened from its own address, before the shelf was
 * ever read: a refused name is still said as the notebook that holds it is
 * called, and not as it was typed (#594).
 */

import { act, createRef } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { ApiError } from '../../shared/api/error-mapper';
import type { RenameNotebookDialog as Dialog } from './RenameNotebook';

const OWN = '01J8X2K9QZ3M4N5P6R7S8T9V0A';
const HOLDER = '01J8X2K9QZ3M4N5P6R7S8T9V0B';

const api = vi.hoisted(() => ({ rename: vi.fn(), list: vi.fn() }));
vi.mock('../../shared/api/source', () => ({
  renameNotebook: api.rename,
  listNotebooks: api.list,
}));

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let RenameNotebookDialog: typeof Dialog;
let host: HTMLDivElement;
let root: Root;

beforeAll(async () => {
  await (await import('../../i18n')).default.changeLanguage('en_US');
  ({ RenameNotebookDialog } = await import('./RenameNotebook'));
}, 30_000);

beforeEach(() => {
  api.rename.mockReset().mockRejectedValue(
    new ApiError('CONFLICT', 'A notebook with this slug already exists', 409, {
      code: 'ALREADY_EXISTS',
      notebookId: HOLDER,
    }),
  );
  api.list.mockReset().mockResolvedValue([
    { id: OWN, name: 'Astronomia Amadora' },
    { id: HOLDER, name: 'Direito Imobiliário' },
  ]);
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
});

afterEach(() => {
  act(() => root.unmount());
  document.body.innerHTML = '';
});

describe('renaming a notebook opened from its own address', () => {
  it('names the holder of a taken name as it is called, reading the shelf it never read (#594)', async () => {
    await act(async () => {
      root.render(
        <QueryClientProvider client={new QueryClient()}>
          <RenameNotebookDialog
            open
            onClose={() => undefined}
            notebook={{ id: OWN, name: 'Astronomia Amadora' }}
            returnFocus={createRef<HTMLElement>()}
          />
        </QueryClientProvider>,
      );
    });
    const input = document.querySelector<HTMLInputElement>('input')!;
    await act(async () => {
      const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!;
      setter.call(input, 'DIREITO IMOBILIARIO');
      input.dispatchEvent(new Event('input', { bubbles: true }));
    });
    await act(async () => {
      input.form!.requestSubmit();
    });
    for (let tries = 0; tries < 50 && !document.body.textContent?.includes('already'); tries++) {
      await act(async () => {
        await new Promise((resolve) => setTimeout(resolve, 10));
      });
    }
    expect(api.list).toHaveBeenCalled();
    expect(document.body.textContent).toContain(
      'You already have a notebook named “Direito Imobiliário”.',
    );
  });
});
