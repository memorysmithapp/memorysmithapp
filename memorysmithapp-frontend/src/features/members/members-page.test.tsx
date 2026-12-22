// @vitest-environment happy-dom
/**
 * The Members page (#707, RN-ACC-050): a member of the enterprise subscription
 * reads the members of the organization, each with face, name and e-mail, and
 * themself marked, fifty at a time and searched on the server, the faces asked
 * apart (#738); and the page says when there is nobody, or when it could not
 * read them.
 */

import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { EnterpriseMemberDto } from '@memorysmithapp/contracts';
import { ApiError } from '../../shared/api/error-mapper';
import { useLiveSession, type LiveSession } from '../../shared/auth/session';

const MEMBERS: EnterpriseMemberDto[] = [
  { userId: 'u-ana', email: 'ana@example.com', name: 'Ana' },
  { userId: 'u-bea', email: 'bea@example.com', name: 'Beatriz' },
  { userId: 'u-x', email: 'carlos@example.com', name: null },
];

const FACES = [
  { userId: 'u-bea', picture: 'data:image/png;base64,AAAA', avatarSource: 'upload' },
  { userId: 'u-ana', picture: null, avatarSource: 'initials' },
];

const api = vi.hoisted(() => ({ members: vi.fn(), faces: vi.fn() }));
vi.mock('../../shared/api/source', () => ({
  listEnterpriseMembers: api.members,
  listEnterpriseMemberFaces: api.faces,
}));

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let MembersPage: () => React.JSX.Element;
let host: HTMLDivElement;
let root: Root;

beforeAll(async () => {
  await (await import('../../i18n')).default.changeLanguage('en_US');
  ({ MembersPage } = await import('./MembersPage'));
}, 30_000);

beforeEach(() => {
  api.faces.mockReset().mockResolvedValue(FACES);
  useLiveSession.setState({
    session: { userId: 'u-ana', inEnterprise: true } as unknown as LiveSession,
  });
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
});

afterEach(() => {
  act(() => root.unmount());
  useLiveSession.setState({ session: null });
  document.body.innerHTML = '';
});

async function mount(): Promise<void> {
  await act(async () => {
    root.render(
      <QueryClientProvider
        client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}
      >
        <MembersPage />
      </QueryClientProvider>,
    );
  });
  for (let tries = 0; tries < 50 && !host.querySelector('.member-row, .hint, .status'); tries++) {
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 10));
    });
  }
}

async function settle(done: () => boolean): Promise<void> {
  for (let tries = 0; tries < 100 && !done(); tries++) {
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 10));
    });
  }
}

async function type(input: HTMLInputElement, text: string): Promise<void> {
  await act(async () => {
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set;
    setter?.call(input, text);
    input.dispatchEvent(new Event('input', { bubbles: true }));
  });
}

describe('the Members page', () => {
  it('lists every member by name, with their face and e-mail, and marks the person reading', async () => {
    api.members.mockReset().mockResolvedValue({ members: MEMBERS, next: null });
    await mount();
    await settle(() => host.querySelector('img.avatar') !== null);
    const rows = [...host.querySelectorAll('.member-row')];
    expect(rows.map((row) => row.querySelector('.member-email')?.textContent)).toEqual([
      'ana@example.com',
      'bea@example.com',
      'carlos@example.com',
    ]);
    expect(rows[0]?.textContent).toContain('you');
    expect(rows[1]?.textContent).not.toContain('you');
    // The picture a member uploaded, and the initials of one who has none.
    expect(rows[1]?.querySelector('img.avatar')?.getAttribute('src')).toBe(
      'data:image/png;base64,AAAA',
    );
    expect(rows[0]?.querySelector('.avatar-initials')?.textContent).toBe('A');
    // A member with no name is called by their e-mail.
    expect(rows[2]?.querySelector('.member-name')?.textContent).toContain('carlos@example.com');
    expect(host.querySelector('.shelf-count')?.textContent).toBe('3');
    // Fifty a page, and the faces of the page in one request, apart.
    expect(api.members).toHaveBeenCalledWith({ limit: 50 });
    expect(api.faces).toHaveBeenCalledWith(['u-ana', 'u-bea', 'u-x']);
  });

  it('reads the next page on request, and searches the server from two letters (#738)', async () => {
    api.members
      .mockReset()
      .mockImplementation(async (ask: { q?: string; cursor?: string }) =>
        ask.q
          ? { members: [MEMBERS[2]], next: null }
          : ask.cursor
            ? { members: [MEMBERS[2]], next: null }
            : { members: MEMBERS.slice(0, 2), next: 'c1' },
      );
    await mount();
    expect(host.querySelector('.shelf-count')).toBeNull();
    const next = [...host.querySelectorAll('.tables-grid-pages button')].at(
      -1,
    ) as HTMLButtonElement;
    await act(async () => next.click());
    await settle(() => host.querySelectorAll('.member-row').length === 1);
    expect(api.members).toHaveBeenCalledWith({ cursor: 'c1', limit: 50 });

    const search = host.querySelector('input[type="search"]') as HTMLInputElement;
    await type(search, 'c');
    await type(search, 'ca');
    await settle(() => api.members.mock.calls.some(([ask]) => ask.q === 'ca'));
    expect(api.members.mock.calls.some(([ask]) => ask.q === 'c')).toBe(false);
  });

  it('says when nobody of the organization signed in yet', async () => {
    api.members.mockReset().mockResolvedValue({ members: [], next: null });
    await mount();
    expect(host.querySelector('.hint')?.textContent).toBe(
      'Nobody of your organization has signed in yet.',
    );
  });

  it('says why it could not read them, as every screen does', async () => {
    api.members
      .mockReset()
      .mockRejectedValue(new ApiError('FORBIDDEN', 'suspended', 403, { status: 'suspended' }));
    await mount();
    expect(host.querySelector('.status[role="alert"]')?.textContent).not.toBe('');
    expect(host.querySelector('.member-row')).toBeNull();
  });
});
