// @vitest-environment happy-dom
/**
 * The tags of a notebook, written from its card (#601): whoever administers
 * it writes its own and their personal ones; a reader of a shared notebook
 * reads its own and writes only theirs. Saving writes only what changed.
 */

import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi, type Mock } from 'vitest';
import type { TagsDialog as TagsDialogType, TagsForm as TagsFormType } from './TagsDialog';
import type { useCommunityTags as UseCommunityTags } from './tags';
import { loadTestConfig } from '../../shared/config/runtime-config.fixture';

const NOTEBOOK = { id: '01J8X2K9QZ3M4N5P6R7S8T9V0A', name: 'Cálculo I', tags: ['semester:1'] };

const api = vi.hoisted(() => ({
  own: vi.fn(),
  personal: vi.fn(),
  community: vi.fn(),
  listCommunity: vi.fn(async () => []),
}));

vi.mock('../../shared/api/source', () => ({
  setNotebookTags: api.own,
  setPersonalTags: api.personal,
  setCommunityTags: api.community,
  listPersonalTags: vi.fn(async () => []),
  listCommunityTags: api.listCommunity,
}));

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let TagsForm: typeof TagsFormType;
let TagsDialog: typeof TagsDialogType;
let useCommunityTags: typeof UseCommunityTags;
let host: HTMLDivElement;
let root: Root;
let client: QueryClient;
let done: Mock<() => void>;

beforeAll(async () => {
  await (await import('../../i18n')).default.changeLanguage('en_US');
  ({ TagsForm, TagsDialog } = await import('./TagsDialog'));
  ({ useCommunityTags } = await import('./tags'));
}, 30_000);

beforeEach(() => {
  api.own.mockReset().mockImplementation(async (_id: string, tags: string[]) => tags);
  api.personal.mockReset().mockImplementation(async (_id: string, tags: string[]) => tags);
  api.community.mockReset().mockImplementation(async (_id: string, tags: string[]) => tags);
  api.listCommunity.mockClear();
  done = vi.fn();
  client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
});

afterEach(() => {
  act(() => root.unmount());
  document.body.innerHTML = '';
});

async function mount(administers: boolean, community = false): Promise<void> {
  await act(async () => {
    root.render(
      <QueryClientProvider client={client}>
        <TagsForm
          notebook={NOTEBOOK}
          administers={administers}
          onDone={done}
          community={community}
        />
      </QueryClientProvider>,
    );
  });
}

async function type(id: string, value: string): Promise<void> {
  const input = host.querySelector<HTMLInputElement>(`#${CSS.escape(id)}`)!;
  await act(async () => {
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!;
    setter.call(input, value);
    input.dispatchEvent(new Event('input', { bubbles: true }));
  });
  await act(async () => {
    input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
  });
}

async function save(): Promise<void> {
  await act(async () => {
    host
      .querySelector('form')!
      .dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
  });
}

describe('the tags of a notebook', () => {
  it('lets whoever administers it add to its own tags, and writes nothing else', async () => {
    await mount(true);
    await type(`notebook-tags-${NOTEBOOK.id}`, 'Calculus');
    await save();
    expect(api.own).toHaveBeenCalledWith(NOTEBOOK.id, ['semester:1', 'Calculus']);
    expect(api.personal).not.toHaveBeenCalled();
    expect(done).toHaveBeenCalled();
  });

  it('lets a reader write only their own, drawn apart, and refuses what is no tag', async () => {
    await mount(false);
    // Its own tags are read, with nowhere to write them.
    expect(host.querySelector(`#notebook-tags-${NOTEBOOK.id}`)).toBeNull();
    expect(host.textContent).toContain('semester:1');
    await type(`personal-tags-${NOTEBOOK.id}`, 'a:b:c');
    expect(host.querySelector('[role="alert"]')?.textContent).toContain('one colon');
    await type(`personal-tags-${NOTEBOOK.id}`, 'college');
    await save();
    expect(api.personal).toHaveBeenCalledWith(NOTEBOOK.id, ['college']);
    expect(api.own).not.toHaveBeenCalled();
    expect(client.getQueryData(['personal-tags'])).toEqual([
      { notebookId: NOTEBOOK.id, tags: ['college'] },
    ]);
  });

  it("keeps the person's own tags on somebody else's community model by its public identifier (#653)", async () => {
    await mount(false, true);
    expect(host.querySelector(`#notebook-tags-${NOTEBOOK.id}`)).toBeNull();
    expect(host.textContent).toContain('semester:1');
    await type(`personal-tags-${NOTEBOOK.id}`, 'to-read');
    await save();
    expect(api.community).toHaveBeenCalledWith(NOTEBOOK.id, ['to-read']);
    expect(api.personal).not.toHaveBeenCalled();
    expect(api.own).not.toHaveBeenCalled();
    expect(client.getQueryData(['community-tags'])).toEqual([
      { publicId: NOTEBOOK.id, tags: ['to-read'] },
    ]);
  });
});

describe("the person's tags on community models, on an installation", () => {
  afterEach(async () => {
    await loadTestConfig(true);
  });

  function Reader() {
    const tags = useCommunityTags();
    return <p>{tags.size}</p>;
  }

  async function mountCommunity(): Promise<void> {
    await act(async () => {
      root.render(
        <QueryClientProvider client={client}>
          <Reader />
          <TagsDialog
            open
            onClose={done}
            notebook={NOTEBOOK}
            administers={false}
            returnFocus={{ current: null }}
            community
          />
        </QueryClientProvider>,
      );
    });
  }

  it('that serves the community, are read and written', async () => {
    await loadTestConfig(true);
    await mountCommunity();
    expect(api.listCommunity).toHaveBeenCalled();
    expect(document.querySelector(`#personal-tags-${NOTEBOOK.id}`)).not.toBeNull();
  });

  it('with its community off, are neither read nor offered to write', async () => {
    await loadTestConfig(false);
    await mountCommunity();
    expect(api.listCommunity).not.toHaveBeenCalled();
    expect(document.querySelector(`#personal-tags-${NOTEBOOK.id}`)).toBeNull();
  });
});
