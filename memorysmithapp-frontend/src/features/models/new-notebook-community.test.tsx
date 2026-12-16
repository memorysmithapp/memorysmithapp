// @vitest-environment happy-dom
/**
 * The models New notebook offers (#432): the person's own, the shared ones and
 * the community's, the last one only on an installation that serves the
 * community. One with it off offers no Community tab and never asks the catalog.
 */

import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { MemoryRouter } from 'react-router-dom';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { FromModel as FromModelType } from './NewNotebookDialog';
import { queryKeys } from '../../shared/api/query-keys';
import { loadTestConfig } from '../../shared/config/runtime-config.fixture';

const api = vi.hoisted(() => ({
  searchCatalogPage: vi.fn(async () => ({ models: [], next: null, total: 0 })),
  listModels: vi.fn(async () => []),
}));

vi.mock('../../shared/api/source', () => ({
  searchCatalogPage: api.searchCatalogPage,
  listModels: api.listModels,
}));

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let FromModel: typeof FromModelType;
let host: HTMLDivElement;
let root: Root;

beforeAll(async () => {
  await (await import('../../i18n')).default.changeLanguage('en_US');
  ({ FromModel } = await import('./NewNotebookDialog'));
}, 30_000);

beforeEach(() => {
  api.searchCatalogPage.mockClear();
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
});

afterEach(async () => {
  act(() => root.unmount());
  document.body.innerHTML = '';
  await loadTestConfig(true);
});

/** Opens the picker of the model, for a person with no model of their own. */
async function picker(): Promise<string[]> {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  client.setQueryData(queryKeys.models(), []);
  await act(async () => {
    root.render(
      <QueryClientProvider client={client}>
        <MemoryRouter>
          <FromModel onClose={() => {}} />
        </MemoryRouter>
      </QueryClientProvider>,
    );
  });
  const choose = [...host.querySelectorAll('button')].find(
    (button) => button.textContent === 'Choose model',
  );
  await act(async () => {
    choose?.click();
  });
  return [...host.querySelectorAll('[role="tab"]')].map((tab) => tab.textContent ?? '');
}

describe('the models New notebook offers', () => {
  it("include the community's where the installation serves it", async () => {
    await loadTestConfig(true);
    const tabs = await picker();
    expect(tabs.some((tab) => tab.startsWith('Community'))).toBe(true);
    // A person with no model starts where there are some: the community.
    expect(api.searchCatalogPage).toHaveBeenCalled();
  });

  it('are only the ones the person reads where the community is off', async () => {
    await loadTestConfig(false);
    const tabs = await picker();
    expect(tabs.some((tab) => tab.startsWith('Mine'))).toBe(true);
    expect(tabs.some((tab) => tab.startsWith('Shared with me'))).toBe(true);
    expect(tabs.some((tab) => tab.startsWith('Community'))).toBe(false);
    expect(api.searchCatalogPage).not.toHaveBeenCalled();
  });
});
