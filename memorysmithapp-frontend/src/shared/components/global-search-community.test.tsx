// @vitest-environment happy-dom
/**
 * The search of the header finds community models (#418) only on an
 * installation that serves the community: one with it off never asks the
 * catalog, and neither its field nor its results name the community.
 */

import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { MemoryRouter } from 'react-router-dom';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { GlobalSearch as GlobalSearchType } from './GlobalSearch';
import { loadTestConfig } from '../config/runtime-config.fixture';

const api = vi.hoisted(() => ({
  searchCatalog: vi.fn(async () => [
    { publicId: 'p1', name: 'Assemblies of a condominium', author: 'Ana' },
  ]),
}));

vi.mock('../api/source', () => ({
  searchCatalog: api.searchCatalog,
  listNotebooks: vi.fn(async () => []),
  listModels: vi.fn(async () => []),
  getNotebookStructure: vi.fn(async () => null),
  searchNotes: vi.fn(async () => ({ hits: [], terms: [] })),
}));

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

/** A little more than the search waits for the typing to stop. */
const SETTLED_MS = 300;

let GlobalSearch: typeof GlobalSearchType;
let host: HTMLDivElement;
let root: Root;

beforeAll(async () => {
  await (await import('../../i18n')).default.changeLanguage('en_US');
  ({ GlobalSearch } = await import('./GlobalSearch'));
}, 30_000);

beforeEach(() => {
  api.searchCatalog.mockClear();
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
});

afterEach(async () => {
  act(() => root.unmount());
  document.body.innerHTML = '';
  await loadTestConfig(true);
});

/** Types in the field and waits for the search to settle; answers the field. */
async function search(text: string): Promise<HTMLInputElement> {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  await act(async () => {
    root.render(
      <QueryClientProvider client={client}>
        <MemoryRouter>
          <GlobalSearch />
        </MemoryRouter>
      </QueryClientProvider>,
    );
  });
  const field = host.querySelector<HTMLInputElement>('input[type="search"]')!;
  await act(async () => {
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!;
    setter.call(field, text);
    field.dispatchEvent(new Event('input', { bubbles: true }));
  });
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, SETTLED_MS));
  });
  // What the catalog answered is drawn on the turn after it arrives.
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
  return field;
}

describe('the search of the header', () => {
  it('finds community models where the installation serves the community', async () => {
    await loadTestConfig(true);
    const field = await search('assemblies');
    expect(field.placeholder).toBe('Find notebooks, models and community models…');
    expect(api.searchCatalog).toHaveBeenCalled();
    expect(host.textContent).toContain('Assemblies of a condominium');
    expect(host.querySelector('[aria-label="Community"]')).not.toBeNull();
  });

  it('neither asks the catalog nor names the community where it is off', async () => {
    await loadTestConfig(false);
    const field = await search('assemblies');
    expect(field.placeholder).toBe('Find notebooks and models…');
    expect(api.searchCatalog).not.toHaveBeenCalled();
    expect(host.textContent).not.toContain('Assemblies of a condominium');
    expect(host.querySelector('[aria-label="Community"]')).toBeNull();
    expect(host.textContent).toContain('Nothing has that name.');
  });
});
