// @vitest-environment happy-dom
/**
 * The About page says which assistants MemorySmith knows, from the list the
 * connector's consent page reads (#708): each tab names the addresses the page
 * expects of its assistant.
 */

import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type * as RuntimeConfig from '../../shared/config/runtime-config';

vi.mock('../../shared/config/runtime-config', async (original) => ({
  ...(await original<typeof RuntimeConfig>()),
  loadedRuntimeConfig: () => ({
    connectorOrigin: 'https://mcp.example.test',
    uploadsOrigin: null,
  }),
  communityOn: () => true,
}));
vi.mock('../../shared/api/backend', () => ({ recordWelcomeSeen: vi.fn() }));

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let AboutPage: () => React.JSX.Element;
let host: HTMLDivElement;
let root: Root;

beforeAll(async () => {
  await (await import('../../i18n')).default.changeLanguage('en_US');
  ({ AboutPage } = await import('./AboutPage'));
}, 30_000);

beforeEach(() => {
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
});

afterEach(() => {
  act(() => root.unmount());
  document.body.innerHTML = '';
});

async function tab(name: string): Promise<string> {
  const button = [...host.querySelectorAll<HTMLButtonElement>('[role="tab"]')].find(
    (candidate) => candidate.textContent === name,
  );
  await act(async () => button?.click());
  return host.querySelector('#about-clients-panel')?.textContent ?? '';
}

describe('the assistants MemorySmith knows (#708)', () => {
  it('names, in each tab, the addresses the connector expects of its assistant', async () => {
    await act(async () => {
      root.render(
        <MemoryRouter>
          <AboutPage />
        </MemoryRouter>,
      );
    });
    expect(await tab('In Claude')).toContain(
      "MemorySmith knows Claude. When you allow it, the connector's page confirms it in green if it is published at claude.ai and sends its access to claude.ai.",
    );
    expect(await tab('In Grok')).toContain(
      'published at grok.com and sends its access to grok.com or console.x.ai',
    );
    // Muse's document is the one this environment's connector publishes.
    expect(await tab('In Muse')).toContain(
      'published at mcp.example.test and sends its access to agent.meta.ai',
    );
  });
});
