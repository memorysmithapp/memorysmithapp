// @vitest-environment happy-dom
/**
 * The parts of the Context fold, and the browser remembers it (#748).
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { MemoryRouter, useNavigate, type NavigateFunction } from 'react-router-dom';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { queryKeys } from '../../shared/api/query-keys';
import { foldersAddress, guidanceAddress, notebookAddress } from '../../shared/api/note-address';
import { usePreferences } from '../../shared/store/preferences';
import { NotebookNav } from './NotebookNav';

vi.mock('../../shared/api/source', () => ({ getModel: vi.fn() }));

const NOTEBOOK = '01J8X2K9QZ3M4N5P6R7S8T9V0A';
const OTHER = '01J8X2K9QZ3M4N5P6R7S8T9V0B';
const KEPT = 'memorysmith.preferences';

let root: Root | null = null;
let container: HTMLElement;
let navigate: NavigateFunction;

/** Hands the test the way to move inside the page, with no reload. */
function Mover() {
  navigate = useNavigate();
  return null;
}
const goTo = (address: string) => act(async () => navigate(address));

/** The menu as a page just loaded draws it: only what the browser keeps is left. */
async function load(notebookId: string, address = notebookAddress(notebookId)): Promise<void> {
  await act(async () => root?.unmount());
  const kept = localStorage.getItem(KEPT);
  usePreferences.setState(usePreferences.getInitialState(), true);
  if (kept) localStorage.setItem(KEPT, kept);
  await usePreferences.persist.rehydrate();
  const client = new QueryClient({ defaultOptions: { queries: { staleTime: Infinity } } });
  client.setQueryData(queryKeys.model(notebookId), null);
  root = createRoot(container);
  await act(async () =>
    root?.render(
      <QueryClientProvider client={client}>
        <MemoryRouter initialEntries={[address]}>
          <Mover />
          <NotebookNav notebookId={notebookId} />
        </MemoryRouter>
      </QueryClientProvider>,
    ),
  );
}

const shown = () => container.querySelector('#notebook-nav-parts') !== null;
const fold = () =>
  act(async () => container.querySelector<HTMLButtonElement>('button.nav-fold')?.click());

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  localStorage.clear();
  usePreferences.setState(usePreferences.getInitialState(), true);
  localStorage.clear();
  container = document.createElement('div');
  document.body.append(container);
});

afterEach(async () => {
  await act(async () => root?.unmount());
  root = null;
  container.remove();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe('the parts of the Context', () => {
  it('start open for whoever never folded them', async () => {
    await load(NOTEBOOK);
    expect(shown()).toBe(true);
  });

  it('stay folded after a reload, in this notebook and in another', async () => {
    await load(NOTEBOOK);
    await fold();
    expect(shown()).toBe(false);
    await load(NOTEBOOK);
    expect(shown()).toBe(false);
    await load(OTHER);
    expect(shown()).toBe(false);
  });

  it('stay open after a reload once opened again', async () => {
    await load(NOTEBOOK);
    await fold();
    await fold();
    await load(NOTEBOOK);
    expect(shown()).toBe(true);
  });

  it('are shown by arriving at one of them, which changes nothing of what is remembered', async () => {
    await load(NOTEBOOK);
    await fold();
    await load(NOTEBOOK, guidanceAddress(NOTEBOOK));
    expect(shown()).toBe(true);
    await load(NOTEBOOK);
    expect(shown()).toBe(false);
  });

  it('open on arriving at one of them and fold again on leaving, with no reload', async () => {
    await load(NOTEBOOK);
    await fold();
    await goTo(guidanceAddress(NOTEBOOK));
    expect(shown()).toBe(true);
    await goTo(notebookAddress(NOTEBOOK));
    expect(shown()).toBe(false);
  });

  it('open again on going from one of them, where they were folded, to another', async () => {
    await load(NOTEBOOK, guidanceAddress(NOTEBOOK));
    await fold();
    expect(shown()).toBe(false);
    await goTo(foldersAddress(NOTEBOOK));
    expect(shown()).toBe(true);
  });

  it('still fold when the browser refuses to keep anything', async () => {
    await load(NOTEBOOK);
    // The refusal reaches the page as an error of its own, which is not the subject.
    const refused = (event: Event) => event.preventDefault();
    window.addEventListener('error', refused);
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new Error('QuotaExceededError');
    });
    try {
      await fold();
    } catch {
      /* the refusal */
    }
    window.removeEventListener('error', refused);
    expect(shown()).toBe(false);
  });
});
