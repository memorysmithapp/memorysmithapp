/**
 * The decisions of the Home screen (#198) that a screen would only show one
 * of: the order of the notebooks, the drawing each one gets, and how the
 * space of the subscription is split and grouped.
 */

import { describe, expect, it } from 'vitest';
import type { SubscriptionUsageDto } from '@memorysmithapp/contracts';
import type { NotebookSummary } from '../../shared/types/api';
import { byName } from './catalogue';
import { graphIndexOf } from './card-graphs';
import { elsewhereOf, kindsBySpace, notebookLines } from './space';

const notebook = (id: string, name: string): NotebookSummary => ({
  id,
  slug: name.toLowerCase(),
  name,
  description: '',
  noteCount: 0,
  updatedAt: '2026-09-22T00:00:00.000Z',
  effectiveRole: 'OWNER',
  tags: [],
});

describe('the notebooks are listed by name, in the language of the reader', () => {
  it('puts a notebook shared with the reader among their own, by the same order (#256)', () => {
    const names = byName(
      [
        { kind: 'own', name: 'Zebra' },
        { kind: 'shared', name: 'Ética' },
        { kind: 'own', name: 'Estratégia' },
      ],
      'pt-BR',
    ).map((each) => `${each.kind}:${each.name}`);
    expect(names).toEqual(['own:Estratégia', 'shared:Ética', 'own:Zebra']);
  });

  it('puts an accented name where the language puts it, not after the end of the alphabet', () => {
    const names = byName(
      [
        notebook('1', 'Execução'),
        notebook('2', 'Zebra'),
        notebook('3', 'Ética'),
        notebook('4', 'Estratégia'),
      ],
      'pt-BR',
    ).map((each) => each.name);
    expect(names).toEqual(['Estratégia', 'Ética', 'Execução', 'Zebra']);
  });

  it('reads a number as a number: 2 before 10', () => {
    const names = byName([notebook('1', 'Caderno 10'), notebook('2', 'Caderno 2')], 'pt-BR');
    expect(names.map((each) => each.name)).toEqual(['Caderno 2', 'Caderno 10']);
  });
});

describe('each notebook keeps the same drawing', () => {
  it('chooses by the whole identifier, so ids created in the same second spread out', () => {
    // Twelve ULIDs sharing their timestamp, which is their first ten characters.
    const ids = Array.from(
      { length: 12 },
      (_, at) => `01J8X2K9QZ${'ABCDEFGHJKMN'[at]}4N5P6R7S8T9V0A`,
    );
    const drawings = new Set(ids.map(graphIndexOf));
    expect(drawings.size).toBeGreaterThan(3);
    for (const id of ids) expect(graphIndexOf(id)).toBe(graphIndexOf(id));
    for (const id of ids) expect(graphIndexOf(id)).toBeLessThan(8);
  });
});

const usage = (notebooks: SubscriptionUsageDto['notebooks']): SubscriptionUsageDto => ({
  usedBytes: 641,
  quotaBytes: 1024,
  byType: {
    notes: { count: 192, bytes: 148 },
    files: { count: 86, bytes: 402 },
    tables: { count: 2, bytes: 20 },
    exports: { count: 3, bytes: 52 },
    transit: { count: 0, bytes: 0 },
    others: { count: 15, bytes: 10 },
  },
  counts: { notebooks: notebooks.length, folders: 31, revisions: 1284 },
  notebooks,
});

const line = (notebookId: string, bytes: number) => ({
  notebookId,
  name: notebookId,
  bytes,
  notes: 1,
  folders: 2,
  files: 0,
  tables: 0,
  exports: 1,
  uploads: 0,
});

describe('the space of the subscription', () => {
  it('orders the kinds by the space they take, largest first', () => {
    expect(kindsBySpace(usage([])).map((kind) => kind.key)).toEqual([
      'files',
      'notes',
      'exports',
      'tables',
      'others',
      // Nothing is in transit here, so it goes last, with its zero.
      'transit',
    ]);
  });

  it('names the three largest notebooks and adds the rest up in one line', () => {
    const lines = notebookLines(
      usage([line('C', 10), line('A', 300), line('D', 5), line('B', 100), line('E', 1)]),
    );
    expect(lines.map((each) => each.name)).toEqual(['A', 'B', 'C', null]);
    expect(lines[3]).toMatchObject({ grouped: 2, bytes: 6, notes: 2, folders: 4, exports: 2 });
  });

  it('draws three notebooks or fewer without a group', () => {
    const lines = notebookLines(usage([line('A', 3), line('B', 2)]));
    expect(lines.every((each) => each.grouped === 1)).toBe(true);
  });

  it('names a fourth notebook rather than grouping one (#224)', () => {
    const lines = notebookLines(
      usage([line('C', 10), line('A', 300), line('D', 5), line('B', 100)]),
    );
    expect(lines.map((each) => each.name)).toEqual(['A', 'B', 'C', 'D']);
    expect(lines.every((each) => each.grouped === 1)).toBe(true);
  });

  it('says what no line of a notebook holds, and nothing when the lines add up (RN-PRT-029)', () => {
    // 641 used, 300 + 100 in the lines: 241 is in exports and uploads whose
    // notebook the reader does not see, and one line says so, naming none.
    expect(elsewhereOf(usage([line('A', 300), line('B', 100)]))).toBe(241);
    expect(elsewhereOf(usage([line('A', 641)]))).toBe(0);
    expect(elsewhereOf(usage([line('A', 700)]))).toBe(0);
  });
});
