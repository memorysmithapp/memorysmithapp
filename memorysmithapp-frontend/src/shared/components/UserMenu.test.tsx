// @vitest-environment happy-dom
/**
 * The user menu calls the same hooks with a person and without (#576): React
 * keys a hook's state by its position, and a menu that called one more hook
 * once the session arrived threw "Rendered more hooks than during the previous
 * render", taking the tree down with it. Rendered in a DOM, under one tree,
 * first with no session and then with one, and back.
 */

import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, describe, expect, it, vi } from 'vitest';
import '../../i18n';
import { useLiveSession, type LiveSession } from '../auth/session';
import { UserMenu } from './UserMenu';

vi.mock('../auth/gravatar', () => ({ gravatarDisplayName: vi.fn(async () => null) }));

const ANA = {
  userId: 'u-ana',
  email: 'ana@example.com',
  name: 'Ana',
  isPlatformAdmin: false,
  subscriptionState: 'active',
  subscriptionType: 'individual',
  subscriptionQuota: '500MB',
  subscriptionQuotaBytes: 524_288_000,
  usedBytes: 0,
  subscriptionStatus: 'active',
  role: 'OWNER',
  subscriptions: [],
  welcomeSeen: true,
  avatar: { source: 'initials' },
  picture: null,
  federated: false,
} as unknown as LiveSession;

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

afterEach(() => {
  useLiveSession.setState({ session: null });
  document.body.innerHTML = '';
});

describe('the user menu', () => {
  it('renders with no session, then with one, then without again, under the same tree', () => {
    const errors = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const host = document.createElement('div');
    document.body.append(host);
    const root = createRoot(host);
    const render = () =>
      act(() =>
        root.render(
          <MemoryRouter>
            <UserMenu />
          </MemoryRouter>,
        ),
      );

    useLiveSession.setState({ session: null });
    render();
    expect(host.querySelector('.user-menu')).toBeNull();

    act(() => useLiveSession.setState({ session: ANA }));
    expect(host.querySelector('.user-menu')).not.toBeNull();
    expect(host.querySelector('.user-menu-trigger')).not.toBeNull();

    act(() => useLiveSession.setState({ session: null }));
    expect(host.querySelector('.user-menu')).toBeNull();

    act(() => root.unmount());
    expect(errors).not.toHaveBeenCalled();
    errors.mockRestore();
  });
});
