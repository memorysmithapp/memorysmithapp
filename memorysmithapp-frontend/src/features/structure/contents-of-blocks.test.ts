import { expect, it } from 'vitest';
import { contentsOfBlocksAlone } from './style-settings';

it.each([
  ['none', null, null],
  [
    'the root',
    { headings: { depth: 2 } },
    { headings: { depth: 2 }, screen: 'none', print: 'none' },
  ],
  [
    'the lists of the screen over the root',
    { headings: { depth: 2 }, tables: {}, screen: { headings: { title: 'On screen' } } },
    { headings: { depth: 2, title: 'On screen' }, screen: 'none', print: 'none' },
  ],
])('keeps for a block of a note what the notebook says: %s (#745)', (_name, given, kept) => {
  expect(contentsOfBlocksAlone(given, 'screen')).toEqual(kept);
});

it('takes the choices of the medium drawn (#746)', () => {
  const given = { headings: {}, screen: { tables: {} }, print: { figures: {} } };
  expect(contentsOfBlocksAlone(given, 'print')).toEqual({
    figures: {},
    screen: 'none',
    print: 'none',
  });
});
