// @vitest-environment happy-dom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { MemoryRouter, useLocation } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import '../../i18n';
import { TableRowDialog } from './TableRowDialog';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const NOTE = '/notebooks/a/notes/b';
let host: HTMLDivElement;
let root: Root;
beforeEach(() => {
  host = document.body.appendChild(document.createElement('div'));
  root = createRoot(host);
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
});

const Where = () => <output>{useLocation().pathname}</output>;
async function choose(onFollow?: (address: string) => void) {
  const onClose = vi.fn();
  await act(async () =>
    root.render(
      <MemoryRouter>
        <TableRowDialog
          table="system-notes"
          fields={[]}
          note={NOTE}
          onClose={onClose}
          onFollow={onFollow}
        />
        <Where />
      </MemoryRouter>,
    ),
  );
  const link = document.querySelector(`a[href="${NOTE}"]`)!;
  await act(async () => {
    link.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, button: 0 }));
    await new Promise((done) => setTimeout(done, 5));
  });
  expect(onClose).toHaveBeenCalledOnce();
}

describe('the note a row of a table leads to', () => {
  it('opens on its page', async () => {
    await choose();
    expect(host.querySelector('output')?.textContent).toBe(NOTE);
  });

  it('is handed to the page that takes it in its own hands (#745)', async () => {
    const onFollow = vi.fn();
    await choose(onFollow);
    expect(onFollow).toHaveBeenCalledWith(NOTE);
    expect(host.querySelector('output')?.textContent).toBe('/');
  });
});
