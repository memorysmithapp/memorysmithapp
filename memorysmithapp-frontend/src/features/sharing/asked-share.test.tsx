// @vitest-environment happy-dom
/**
 * The link an assistant hands over opens the share dialog filled in (#747,
 * RN-ACC-052), and nothing is shared until the person confirms.
 */

import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { MemoryRouter, useLocation } from 'react-router-dom';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { afterEach, beforeAll, beforeEach, expect, it, vi } from 'vitest';
import { shareLinkFragment } from '@memorysmithapp/contracts';
import type { AskedShare as Asked } from './AskedShare';

const NOTEBOOK = { id: '01J8X2K9QZ3M4N5P6R7S8T9V0A', name: 'Adega' };
const LINK = `/notebooks/${NOTEBOOK.id}#${shareLinkFragment({ email: 'bia@example.com', access: 'content-editor' })}`;

const api = vi.hoisted(() => ({ share: vi.fn() }));
vi.mock('../../shared/api/source', () => ({
  listEnterpriseMembers: vi.fn(),
  listEnterpriseMemberFaces: vi.fn(),
  listNotebookShares: async () => [],
  getModel: async () => null,
  shareNotebook: api.share,
  changeShareProfile: vi.fn(),
  revokeShare: vi.fn(),
  listNotebookInvitations: async () => [],
  resendInvitation: vi.fn(),
  cancelInvitation: vi.fn(),
}));

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let AskedShare: typeof Asked;
let host: HTMLDivElement;
let root: Root;
let address = '';

function Address() {
  const { pathname, hash } = useLocation();
  address = pathname + hash;
  return null;
}

beforeAll(async () => {
  await (await import('../../i18n')).default.changeLanguage('en_US');
  ({ AskedShare } = await import('./AskedShare'));
}, 30_000);

beforeEach(() => {
  api.share.mockReset().mockResolvedValue(undefined);
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
});

afterEach(() => {
  act(() => root.unmount());
  document.body.innerHTML = '';
});

async function settle(): Promise<void> {
  for (let tries = 0; tries < 10; tries++) {
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 5));
    });
  }
}

async function open(at: string, owner = true, notebook = NOTEBOOK): Promise<void> {
  await act(async () =>
    root.render(
      <QueryClientProvider client={new QueryClient()}>
        <MemoryRouter initialEntries={[at]}>
          <Address />
          <AskedShare notebook={notebook} owner={owner} />
        </MemoryRouter>
      </QueryClientProvider>,
    ),
  );
  await settle();
}

const button = (word: string) =>
  [...document.querySelectorAll('button')].find((each) => each.textContent?.trim() === word);

it('opens filled in, says so, shares nothing by itself, and leaves the address clean', async () => {
  await open(LINK);
  expect(document.querySelector<HTMLInputElement>('.share-form input')?.value).toBe(
    'bia@example.com',
  );
  expect(document.body.textContent).toContain('A link filled this in');
  expect(api.share).not.toHaveBeenCalled();
  expect(address).toBe(`/notebooks/${NOTEBOOK.id}`);
});

it('writes the whole e-mail and the access in the text, following what is edited', async () => {
  const long = `bia@${'mail.'.repeat(20)}example.com`;
  await open(
    `/notebooks/${NOTEBOOK.id}#${shareLinkFragment({ email: long, access: 'notebook-editor' })}`,
  );
  const said = () => document.querySelector('.share-asked')?.textContent ?? '';
  expect(said()).toContain(long);
  expect(said()).toContain('Notebook editor');
  const input = document.querySelector<HTMLInputElement>('.share-form input');
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set?.call(
      input,
      'ana@example.com',
    );
    input?.dispatchEvent(new Event('input', { bubbles: true }));
  });
  expect(said()).toContain('ana@example.com');
  expect(said()).not.toContain(long);
});

it('shares what it shows once the person confirms', async () => {
  await open(LINK);
  await act(async () => button('Share')?.click());
  await settle();
  expect(api.share).toHaveBeenCalledTimes(1);
  expect(api.share).toHaveBeenCalledWith(NOTEBOOK.id, 'bia@example.com', 'content-editor', false);
});

it('never says again that nothing was shared, once it was', async () => {
  await open(LINK);
  await act(async () => button('Share')?.click());
  await settle();
  const input = document.querySelector<HTMLInputElement>('.share-form input');
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set?.call(input, 'ana@');
    input?.dispatchEvent(new Event('input', { bubbles: true }));
  });
  expect(document.body.textContent).not.toContain('nothing was shared yet');
});

it('asks once: another notebook and back does not open it again', async () => {
  await open(LINK);
  await open(LINK, true, { id: '01J8X2K9QZ3M4N5P6R7S8T9V0B', name: 'Receitas' });
  expect(document.querySelector('dialog')).toBeNull();
  await open(LINK);
  expect(document.querySelector('dialog')).toBeNull();
});

it('offers nothing to confirm to who does not own the notebook', async () => {
  await open(LINK, false);
  expect(document.querySelector('.share-form')).toBeNull();
  expect(document.body.textContent).toContain('Only the owner of this notebook can share it');
  expect(address).toBe(`/notebooks/${NOTEBOOK.id}`);
});

it('stays closed for any other address, a heading of a note included', async () => {
  await open(`/notebooks/${NOTEBOOK.id}#share-of-the-market`);
  expect(document.querySelector('dialog')).toBeNull();
  expect(address).toContain('#share-of-the-market');
});
