/**
 * A note links to a dashboard of its notebook (§5.10, #721).
 *
 * `[[dashboard:Name]]` that no note answers leads to the dashboard of that
 * name, compared with case folded, opened on the Dashboards page of the
 * notebook under the name it carries; a name no dashboard carries is drawn as
 * pending, in the words of a pending dashboard. Rendered to static markup, as
 * the other reading-surface cases are, with the dashboards already read.
 */

import { beforeAll, describe, expect, it, vi } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { MemoryRouter } from 'react-router-dom';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { queryKeys } from '../api/query-keys';
import type { dashboardAddressIn } from '../api/dashboard-link';

const NOTEBOOK = '01J8X2K9QZ3M4N5P6R7S8T9V0A';

function memoryStorage(): Storage {
  const map = new Map<string, string>();
  return {
    get length() {
      return map.size;
    },
    clear: () => map.clear(),
    getItem: (key: string) => map.get(key) ?? null,
    key: (index: number) => [...map.keys()][index] ?? null,
    removeItem: (key: string) => void map.delete(key),
    setItem: (key: string, value: string) => void map.set(key, value),
  } as Storage;
}

vi.stubGlobal('localStorage', memoryStorage());
vi.stubGlobal('matchMedia', () => ({
  matches: false,
  addEventListener: () => undefined,
  removeEventListener: () => undefined,
}));

const NOTE =
  '---\nname: Índice\n---\n' +
  'The figures are in [[dashboard:painel da adega|the cellar’s dashboard]], ' +
  'the harvest in [[dashboard:Painel da Vinícola]].\n';

let render: (dashboards: Array<{ name: string }> | null) => string;
let addressIn: typeof dashboardAddressIn;

const LOADING_THE_PIPELINE_MS = 30_000;

beforeAll(async () => {
  // In English, whatever the language of the machine running the suite.
  (await import('../../i18n')).setLocale('en_US');
  const module = await import('./NoteContent');
  const { NoteContent } = module;
  addressIn = (await import('../api/dashboard-link')).dashboardAddressIn;

  render = (dashboards) => {
    const client = new QueryClient();
    if (dashboards) client.setQueryData(queryKeys.notebookDashboards(NOTEBOOK), dashboards);
    return renderToStaticMarkup(
      <QueryClientProvider client={client}>
        <MemoryRouter>
          <NoteContent
            raw={NOTE}
            notebookId={NOTEBOOK}
            baseRevision="rev-1"
            writable={false}
            write={() => Promise.resolve('rev-2')}
            invalidates={queryKeys.note(NOTEBOOK, null)}
          />
        </MemoryRouter>
      </QueryClientProvider>,
    );
  };
}, LOADING_THE_PIPELINE_MS);

const CELLAR = `/notebooks/${NOTEBOOK.toLowerCase()}/dashboards?dashboard=Painel%20da%20Adega`;
const PENDING_DASHBOARD = 'Pending link: the notebook keeps no dashboard of this name yet.';

describe('a link to a dashboard of the notebook (§5.10, #721)', () => {
  it('opens the dashboard it names, under the name it carries, with the text written', () => {
    const html = render([{ name: 'Painel da Adega' }]);
    expect(html).toContain(`href="${CELLAR}"`);
    expect(html).toContain('the cellar’s dashboard');
  });

  it('draws a name no dashboard carries as pending, in its own words', () => {
    const html = render([{ name: 'Painel da Adega' }]);
    expect(html).toContain(PENDING_DASHBOARD);
    expect(html).toContain('Painel da Vinícola');
  });

  it('is an ordinary link until the dashboards are read', () => {
    const html = render(null);
    expect(html).not.toContain(CELLAR);
    expect(html).not.toContain(PENDING_DASHBOARD);
  });

  it('compares the name after NFC with case folded', () => {
    const address = addressIn(NOTEBOOK, [{ name: 'Painel da Adega' }]);
    expect(address('PAINEL DA ADEGA')).toBe(CELLAR);
    expect(address('Painel da Vinícola')).toBeNull();
  });
});

describe('the pending links of a notebook beside its dashboards (§5.10, #721)', () => {
  it('leaves out a link to a dashboard the notebook keeps, and keeps the rest', async () => {
    const { pendingBeyondDashboards } = await import('../api/dashboard-link');
    const pending = [
      { targetName: 'dashboard:PAINEL DA ADEGA', dashboard: 'PAINEL DA ADEGA' },
      { targetName: 'dashboard:Painel da Vinícola', dashboard: 'Painel da Vinícola' },
      { targetName: 'Safra 2026' },
    ];
    expect(
      pendingBeyondDashboards(pending, [{ name: 'Painel da Adega' }]).map(
        (link) => link.targetName,
      ),
    ).toEqual(['dashboard:Painel da Vinícola', 'Safra 2026']);
    // Until the dashboards are read, nothing is taken out.
    expect(pendingBeyondDashboards(pending, undefined)).toHaveLength(3);
  });
});
