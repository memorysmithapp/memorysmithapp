// @vitest-environment happy-dom
/**
 * A malformed escape in the address of a link names the link as written, and
 * a page that throws anyway is answered inside the frame, never with the
 * router's bare error (#694).
 */

import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { createMemoryRouter, Outlet, RouterProvider } from 'react-router-dom';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { linkTargetOf } from '../features/note/LinkTargetPage';
import { RouteError } from './NotFound';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

beforeAll(async () => {
  await (await import('../i18n')).default.changeLanguage('en_US');
}, 30_000);

afterEach(() => {
  document.body.innerHTML = '';
  vi.restoreAllMocks();
});

describe('the target of a link in an address', () => {
  it('is decoded as it was encoded', () => {
    expect(linkTargetOf('Ma%C3%A7%C3%A3')).toBe('Maçã');
    expect(linkTargetOf('100%25')).toBe('100%');
  });

  it.each(['%E0%A4', '%', '%ZZ', 'Facet%'])(
    'is the name as written when %s does not decode',
    (target) => {
      expect(() => linkTargetOf(target)).not.toThrow();
      expect(linkTargetOf(target)).toBe(target);
    },
  );
});

describe('a page that throws', () => {
  it('is answered inside the frame, which stays', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const Broken = () => {
      throw new URIError('URI malformed');
    };
    const router = createMemoryRouter(
      [
        {
          element: (
            <div>
              <nav>The menu</nav>
              <Outlet />
            </div>
          ),
          children: [
            { errorElement: <RouteError />, children: [{ path: '/', element: <Broken /> }] },
          ],
        },
      ],
      { initialEntries: ['/'] },
    );
    const container = document.createElement('div');
    document.body.append(container);
    await act(async () => {
      createRoot(container).render(<RouterProvider router={router} />);
    });
    expect(container.textContent).toContain('The menu');
    expect(container.textContent).toContain('Something went wrong.');
    expect(container.textContent).not.toContain('Unexpected Application Error');
  });

  it('is how every page in the frame of the application is answered', async () => {
    const { router } = await import('./router');
    type Node = {
      element?: { type?: { name?: string } };
      errorElement?: unknown;
      children?: Node[];
    };
    const find = (nodes: Node[]): Node | undefined =>
      nodes
        .flatMap((node) => [node, ...(node.children ? [find(node.children)] : [])])
        .find((node) => node?.element?.type?.name === 'AppShell');
    const shell = find(router.routes as Node[]);
    expect(shell?.children).toHaveLength(1);
    expect(shell?.children?.[0]?.errorElement).toBeDefined();
  });
});
