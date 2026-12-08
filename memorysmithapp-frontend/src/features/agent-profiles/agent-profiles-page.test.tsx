// @vitest-environment happy-dom
/**
 * The page of a notebook's agent profiles (#586, RN-KNW-105): each profile a
 * card with its name and description, and the controls to declare, rewrite
 * and delete only for whoever administers the notebook. Rendered to static
 * markup from data the cache already holds.
 */

import { beforeAll, describe, expect, it } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { MemoryRouter, Outlet, Route, Routes } from 'react-router-dom';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { AGENT_PROFILE_LIMIT, type AgentProfileSummaryDto } from '@memorysmithapp/contracts';
import { queryKeys } from '../../shared/api/query-keys';
import type { NotebookStructure } from '../../shared/types/api';

const NOTEBOOK = '01J8X2K9QZ3M4N5P6R7S8T9V0A';
const SMITH: AgentProfileSummaryDto = {
  name: 'Smith',
  description: 'A financial auditor who only reads the entries',
  revision: 'r1',
  updatedAt: '2026-12-03T10:00:00.000Z',
};

let AgentProfilesPage: () => React.JSX.Element;

beforeAll(async () => {
  await (await import('../../i18n')).default.changeLanguage('en_US');
  ({ AgentProfilesPage } = await import('./AgentProfilesPage'));
}, 30_000);

function render(profiles: AgentProfileSummaryDto[], administer: boolean): string {
  const structure = {
    notebook: { id: NOTEBOOK, name: 'Accounts' },
    permissions: { writeContent: true, maintain: true, administer },
    folders: [],
  } as unknown as NotebookStructure;
  const client = new QueryClient();
  client.setQueryData(queryKeys.agentProfiles(NOTEBOOK), profiles);
  return renderToStaticMarkup(
    <QueryClientProvider client={client}>
      <MemoryRouter initialEntries={[`/notebooks/${NOTEBOOK.toLowerCase()}/agent-profiles`]}>
        <Routes>
          <Route path="/notebooks/:notebookId" element={<Outlet context={{ structure }} />}>
            <Route path="agent-profiles" element={<AgentProfilesPage />} />
          </Route>
        </Routes>
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

describe('the agent profiles of a notebook', () => {
  it('shows each profile by its name and description', () => {
    const html = render([SMITH], true);
    expect(html).toContain('Agent profiles');
    expect(html).toContain('<span class="template-card-title">Smith</span>');
    expect(html).toContain('A financial auditor who only reads the entries');
    expect(html).toContain('New agent profile');
  });

  it('declares nothing for whoever does not administer the notebook', () => {
    const html = render([SMITH], false);
    expect(html).toContain('Smith');
    expect(html).not.toContain('New agent profile');
  });

  it('offers a new profile at the right of the bar, as the actions of a note are (#657)', () => {
    const html = render([SMITH], true);
    const bar = html.slice(html.indexOf('notebook-bar-actions'), html.indexOf('</article>'));
    expect(bar.indexOf('New profile')).toBeGreaterThan(-1);
    expect(bar.indexOf('New profile')).toBeLessThan(bar.indexOf('content-pane'));
    expect(html).toContain('title="New agent profile"');
    expect(html).toContain('is-bar');
    expect(html).not.toContain('is-primary');
  });

  it('offers no new profile at the limit, and says why', () => {
    const many = Array.from({ length: AGENT_PROFILE_LIMIT }, (_, at) => ({
      ...SMITH,
      name: `P${at}`,
    }));
    const html = render(many, true);
    expect(html).not.toContain('New profile');
    expect(html).toContain(`A notebook declares at most ${AGENT_PROFILE_LIMIT} agent profiles.`);
  });

  it('says when the notebook declares none', () => {
    expect(render([], true)).toContain('This notebook declares no agent profile yet.');
  });
});
