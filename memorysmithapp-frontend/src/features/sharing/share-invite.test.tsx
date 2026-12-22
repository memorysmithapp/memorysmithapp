// @vitest-environment happy-dom
/**
 * Sharing with an e-mail that has no subscription, in the open edition (#741,
 * RN-SUB-037): the dialog says so and asks, sends the invitation only on a
 * yes, and lists who was invited; the enterprise edition asks nothing.
 */

import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { afterEach, beforeAll, beforeEach, expect, it, vi } from 'vitest';
import { ApiError } from '../../shared/api/error-mapper';
import { useLiveSession, type LiveSession } from '../../shared/auth/session';
import type { ShareDialog as Dialog } from './ShareDialog';

const NOTEBOOK = { id: '01J8X2K9QZ3M4N5P6R7S8T9V0A', name: 'Adega' };
const refusal = (reason: string) => new ApiError('CONFLICT', reason, 409, { reason });

const api = vi.hoisted(() => ({
  invitations: vi.fn(),
  share: vi.fn(),
  resend: vi.fn(),
  cancel: vi.fn(),
}));
vi.mock('../../shared/api/source', () => ({
  listEnterpriseMembers: vi.fn(),
  listEnterpriseMemberFaces: vi.fn(),
  listNotebookShares: async () => [],
  getModel: async () => null,
  shareNotebook: api.share,
  changeShareProfile: vi.fn(),
  revokeShare: vi.fn(),
  listNotebookInvitations: api.invitations,
  resendInvitation: api.resend,
  cancelInvitation: api.cancel,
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
  for (const each of Object.values(api)) each.mockReset().mockResolvedValue(undefined);
  api.invitations.mockResolvedValue([]);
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

async function opened(edition: 'open' | 'enterprise' = 'open'): Promise<void> {
  useLiveSession.setState({ session: { userId: 'u', edition } as unknown as LiveSession });
  await act(async () =>
    root.render(
      <QueryClientProvider client={new QueryClient()}>
        <ShareDialog notebook={NOTEBOOK} open onClose={() => undefined} />
      </QueryClientProvider>,
    ),
  );
  await settle();
}

async function click(word: string): Promise<void> {
  const button = [...document.querySelectorAll('button')].find(
    (each) => each.textContent?.trim() === word,
  );
  if (!button) throw new Error(`No button says ${word}`);
  await act(async () => button.click());
  await settle();
}

async function type(email: string): Promise<void> {
  const input = document.querySelector<HTMLInputElement>('.share-form input');
  if (!input) throw new Error('No field for the e-mail');
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set?.call(input, email);
    input.dispatchEvent(new Event('input', { bubbles: true }));
  });
}

it('asks before inviting, and sends nothing on a no', async () => {
  api.share.mockRejectedValue(refusal('NO_SUBSCRIPTION'));
  await opened();
  await type('bia@example.com');
  await click('Share');
  expect(document.body.textContent).toContain(
    'bia@example.com has no MemorySmith subscription yet.',
  );
  await click('Not now');
  expect(document.querySelector('.share-invite')).toBeNull();
  expect(api.share).toHaveBeenCalledTimes(1);
});

it('invites on a yes, in the language of the interface', async () => {
  api.share.mockRejectedValueOnce(refusal('NO_SUBSCRIPTION'));
  await opened();
  await type('bia@example.com');
  await click('Share');
  await click('Invite');
  expect(api.share).toHaveBeenLastCalledWith(
    NOTEBOOK.id,
    'bia@example.com',
    'reader',
    false,
    'en_US',
  );
  expect(document.body.textContent).toContain('Invitation sent to bia@example.com.');
});

it('says why an e-mail is not invited', async () => {
  api.share.mockRejectedValue(refusal('DAILY_EMAILS'));
  await opened();
  await type('bia@example.com');
  await click('Share');
  expect(document.querySelector('.share-failure')?.textContent).toContain("today's limit");
});

it('lists who was invited, sends again and cancels', async () => {
  api.invitations.mockResolvedValue([
    {
      invitee: 'abc',
      email: 'bia@example.com',
      profile: 'reader',
      invitedAt: '2026-12-22T10:00:00.000Z',
      expiresAt: '2026-12-29T10:00:00.000Z',
      expired: false,
    },
  ]);
  await opened();
  expect(document.querySelector('.share-people')?.textContent).toContain('Invited');
  await click('Send again');
  expect(api.resend).toHaveBeenCalledWith(NOTEBOOK.id, 'abc', 'en_US');
  await click('Cancel invitation');
  expect(api.cancel).toHaveBeenCalledWith(NOTEBOOK.id, 'abc');
});

it('asks for no invitation in the enterprise edition', async () => {
  await opened('enterprise');
  expect(api.invitations).not.toHaveBeenCalled();
});
