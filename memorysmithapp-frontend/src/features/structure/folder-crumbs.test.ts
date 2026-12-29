import { expect, it } from 'vitest';
import { folder } from '../reading/reading-fixtures';
import { folderCrumbs } from './NotebookBreadcrumb';

const NOTEBOOK = '01J8X2K9QZ3M4N5P6R7S8T9V0A';
const PLANS = '01J8X2K9QZ3M4N5P6R7S8T9VF1';
const home = `/notebooks/${NOTEBOOK.toLowerCase()}`;
const t = ((key: string) => key) as unknown as Parameters<typeof folderCrumbs>[1];

it('leads from a folder back to the page of the folders (#749)', () => {
  expect(folderCrumbs(NOTEBOOK, t, [folder(PLANS, 'Plans')])).toEqual([
    { label: 'structure.folders', to: `${home}/folders` },
    { label: 'Plans', to: `${home}/folders/${PLANS.toLowerCase()}` },
  ]);
  // A folder at the top has only the root over it.
  expect(folderCrumbs(NOTEBOOK, t, [])).toHaveLength(1);
});
