/**
 * The item of a notebook model (#373): a part of the Context in a notebook that
 * is one, its first, and absent from any other. Rendered to static markup from data the cache
 * already holds.
 */

import { describe, expect, it, vi } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { MemoryRouter } from 'react-router-dom';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { queryKeys } from '../../shared/api/query-keys';
import { NotebookNav } from './NotebookNav';

vi.mock('../../shared/api/source', () => ({ getModel: vi.fn() }));

const NOTEBOOK = '01J8X2K9QZ3M4N5P6R7S8T9V0A';

function menu(model: unknown, at = '/'): string {
  const client = new QueryClient({ defaultOptions: { queries: { staleTime: Infinity } } });
  client.setQueryData(queryKeys.model(NOTEBOOK), model);
  return renderToStaticMarkup(
    <QueryClientProvider client={client}>
      <MemoryRouter initialEntries={[at]}>
        <NotebookNav notebookId={NOTEBOOK} />
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

const hrefs = (html: string) => [...html.matchAll(/href="([^"]+)"/g)].map((match) => match[1]);

describe('the item of a notebook model', () => {
  it('is the first part of the Context in a notebook that is a model', () => {
    const shown = hrefs(menu({ objective: 'x', parameters: [] }));
    // The overview of the notebook first (#417), then its Context, whose first
    // part is the model.
    expect(shown[0]).toMatch(new RegExp(`${NOTEBOOK.toLowerCase()}$`, 'i'));
    expect(shown[1]).toMatch(/\/context$/);
    expect(shown[2]).toMatch(/\/model$/);
  });

  it('is absent from a notebook that is not one', () => {
    expect(hrefs(menu(null)).some((href) => /\/model$/.test(href ?? ''))).toBe(false);
  });
});

describe('the page the menu marks as open', () => {
  const root = `/notebooks/${NOTEBOOK.toLowerCase()}`;
  const marked = (at: string) =>
    [...menu(null, at).matchAll(/<a [^>]*aria-current="page"[^>]*>/g)].flatMap(([link]) =>
      hrefs(link),
    );

  it.each([
    ['', ''],
    // Read whole is chosen, and marked, over its content (#745).
    ['/read', null],
    ['/graph', '/graph'],
  ])('at %s of the notebook is %s', (at, page) => {
    expect(marked(root + at)).toEqual(page === null ? [] : [root + page]);
  });
});
