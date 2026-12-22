// @vitest-environment happy-dom
/**
 * Sharing a notebook with another member of the organization (#707,
 * RN-ACC-050): a member of the enterprise subscription picks the person from
 * the members the server finds from two letters typed (#738), by name or
 * e-mail, never themself, and may still type any
 * e-mail; anybody else types the e-mail as before, and the members are never
 * asked for.
 */

import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { EnterpriseMemberDto } from '@memorysmithapp/contracts';
import { useLiveSession, type LiveSession } from '../../shared/auth/session';
import type { ShareDialog as Dialog } from './ShareDialog';

const NOTEBOOK = { id: '01J8X2K9QZ3M4N5P6R7S8T9V0A', name: 'Normas' };

const MEMBERS: EnterpriseMemberDto[] = [
  { userId: 'u-ana', email: 'ana@example.com', name: 'Ana' },
  { userId: 'u-bea', email: 'bea@example.com', name: 'Beatriz Araújo' },
  { userId: 'u-cai', email: 'caio@example.com', name: 'Caio' },
];

const fold = (text: string) => text.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase();

/** The server's search (#738): every word in the name or the e-mail. */
async function searched(ask: { q?: string; limit?: number }) {
  const words = fold(ask.q ?? '')
    .split(/\s+/)
    .filter(Boolean);
  const members = MEMBERS.filter((member) =>
    words.every((word) => fold(`${member.name ?? ''} ${member.email}`).includes(word)),
  );
  return { members: members.slice(0, ask.limit ?? 50), next: null };
}

const api = vi.hoisted(() => ({
  members: vi.fn(),
  faces: vi.fn(),
  shares: vi.fn(),
  model: vi.fn(),
  share: vi.fn(),
}));
vi.mock('../../shared/api/source', () => ({
  listEnterpriseMembers: api.members,
  listEnterpriseMemberFaces: api.faces,
  listNotebookShares: api.shares,
  getModel: api.model,
  shareNotebook: api.share,
  changeShareProfile: vi.fn(),
  revokeShare: vi.fn(),
}));

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let ShareDialog: typeof Dialog;
let host: HTMLDivElement;
let root: Root;

beforeAll(async () => {
  await (await import('../../i18n')).default.changeLanguage('en_US');
  ({ ShareDialog } = await import('./ShareDialog'));
}, 30_000);

beforeEach(() => {
  api.members.mockReset().mockImplementation(searched);
  api.faces.mockReset().mockResolvedValue([]);
  api.shares.mockReset().mockResolvedValue([]);
  api.model.mockReset().mockResolvedValue(null);
  api.share.mockReset().mockResolvedValue(undefined);
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
});

afterEach(() => {
  act(() => root.unmount());
  useLiveSession.setState({ session: null });
  document.body.innerHTML = '';
});

async function settle(): Promise<void> {
  for (let tries = 0; tries < 10; tries++) {
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 5));
    });
  }
}

async function mount(inEnterprise: boolean): Promise<HTMLInputElement> {
  useLiveSession.setState({
    session: { userId: 'u-ana', inEnterprise } as unknown as LiveSession,
  });
  await act(async () => {
    root.render(
      <QueryClientProvider
        client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}
      >
        <ShareDialog notebook={NOTEBOOK} open onClose={() => undefined} />
      </QueryClientProvider>,
    );
  });
  await settle();
  return host.querySelector<HTMLInputElement>('input[type="email"]')!;
}

async function type(input: HTMLInputElement, text: string): Promise<void> {
  await act(async () => {
    input.focus();
    input.dispatchEvent(new FocusEvent('focusin', { bubbles: true }));
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!;
    setter.call(input, text);
    input.dispatchEvent(new Event('input', { bubbles: true }));
  });
  // The server is asked once typing rests.
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 320));
  });
  await settle();
}

async function key(input: HTMLInputElement, name: string): Promise<void> {
  await act(async () => {
    input.dispatchEvent(new KeyboardEvent('keydown', { key: name, bubbles: true }));
  });
}

const options = () =>
  [...host.querySelectorAll('[role="option"]')].map(
    (each) => each.querySelector('.share-member-name')?.textContent,
  );

describe('sharing a notebook, inside the enterprise subscription', () => {
  it('offers the other members, narrowed by what is typed, and never the person sharing', async () => {
    const input = await mount(true);
    expect(input.getAttribute('role')).toBe('combobox');
    // Nothing is asked, nor offered, before two letters (#738).
    await type(input, '');
    await type(input, 'b');
    expect(options()).toEqual([]);
    expect(api.members).not.toHaveBeenCalled();
    await type(input, 'example');
    expect(options()).toEqual(['Beatriz Araújo', 'Caio']);
    expect(api.members).toHaveBeenLastCalledWith({ q: 'example', limit: 21 });
    await type(input, 'araujo');
    expect(options()).toEqual(['Beatriz Araújo']);
    await type(input, 'ana');
    expect(options()).toEqual([]);
    expect(host.querySelector('[role="listbox"]')).toBeNull();
  });

  it('writes the e-mail of the member clicked, and shares with it', async () => {
    const input = await mount(true);
    await type(input, 'bea');
    const option = host.querySelector<HTMLElement>('[role="option"]')!;
    await act(async () => {
      option.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, cancelable: true }));
    });
    expect(input.value).toBe('bea@example.com');
    expect(host.querySelector('[role="listbox"]')).toBeNull();
    await act(async () => {
      input.form!.requestSubmit();
    });
    await settle();
    expect(api.share).toHaveBeenCalledWith(NOTEBOOK.id, 'bea@example.com', 'reader', false);
  });

  it('takes the member lit by the arrows with Enter, without sending the form', async () => {
    const input = await mount(true);
    await type(input, 'example');
    await key(input, 'ArrowDown');
    await key(input, 'ArrowDown');
    expect(input.getAttribute('aria-activedescendant')).toBeTruthy();
    await key(input, 'Enter');
    expect(input.value).toBe('caio@example.com');
    expect(api.share).not.toHaveBeenCalled();
  });

  it('still shares with an e-mail typed that no member holds', async () => {
    const input = await mount(true);
    await type(input, 'someone@elsewhere.example');
    expect(options()).toEqual([]);
    await act(async () => {
      input.form!.requestSubmit();
    });
    await settle();
    expect(api.share).toHaveBeenCalledWith(
      NOTEBOOK.id,
      'someone@elsewhere.example',
      'reader',
      false,
    );
  });
});

describe('sharing a notebook, outside the enterprise subscription', () => {
  it('asks for an e-mail as before, and never for the members', async () => {
    const input = await mount(false);
    await type(input, 'bea');
    expect(input.getAttribute('role')).toBeNull();
    expect(host.querySelector('[role="listbox"]')).toBeNull();
    expect(api.members).not.toHaveBeenCalled();
  });
});
