/**
 * The tables the notebook's graph draws (#661): every table the notebook
 * keeps, and `system-notes` only where something uses it.
 */

import { describe, expect, it } from 'vitest';
import { drawnTables } from './drawn-tables';

const KEPT = { id: 'T1', name: 'findings', system: false, notes: [] };
const SYSTEM = { id: 'T0', name: 'system-notes', system: true, notes: [] };

describe('the tables the graph draws', () => {
  it('draws a table the notebook keeps, alone when nothing uses it', () => {
    expect(drawnTables([KEPT], [])).toEqual([KEPT]);
  });

  it('leaves system-notes out when no note shows it and no dashboard draws from it', () => {
    expect(drawnTables([SYSTEM, KEPT], [{ tables: ['T1'] }])).toEqual([KEPT]);
  });

  it('draws system-notes where a note shows it', () => {
    const shown = { ...SYSTEM, notes: ['N1'] };
    expect(drawnTables([shown], [])).toEqual([shown]);
  });

  it('draws system-notes where a dashboard draws from it', () => {
    expect(drawnTables([SYSTEM], [{ tables: ['T0'] }])).toEqual([SYSTEM]);
  });
});
