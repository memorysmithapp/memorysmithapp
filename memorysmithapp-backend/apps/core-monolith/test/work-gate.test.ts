/**
 * The map of the routes a connector's write is gated on (#623, ADR-033): every
 * route of the core a connector's token reaches that does not only read is in
 * it, and nothing else is. A route added without a place in the map fails
 * here, so it never skips the gate unseen.
 */

import { describe, expect, it } from 'vitest';
import { WORK_KIND_SPECS } from '@memorysmithapp/contracts';
import { CONNECTOR_ROUTES, connectorRouteOf, targetsOf, WRITE_METHODS } from '../src/work-gate.js';
import { buildTestApp } from './wiring.js';

/** The contexts whose routes take a connector's token and the notebook decision. */
const GATED_CONTEXTS = /^\/(knowledge|discovery|audit|portability)\//;

function mountedWrites(): string[] {
  return [
    ...new Set(
      buildTestApp()
        .app.routes.filter((route) => WRITE_METHODS.has(route.method))
        .filter((route) => GATED_CONTEXTS.test(route.path))
        .map((route) => `${route.method} ${route.path}`),
    ),
  ].sort();
}

describe('the map of the routes a connector writes through', () => {
  it('lists every route that writes, and only routes the app mounts', () => {
    const listed = CONNECTOR_ROUTES.map((route) => `${route.method} ${route.path}`);
    expect(new Set(listed).size, 'a route is listed twice').toBe(listed.length);
    expect(
      [...listed].sort(),
      'a route that writes has no place in CONNECTOR_ROUTES (src/work-gate.ts): say which operations of WORK_KIND_SPECS it does, or why it only reads',
    ).toEqual(mountedWrites());
  });

  it('names only operations of the table of kinds, and every operation has a route', () => {
    const released = new Set(Object.values(WORK_KIND_SPECS).flatMap((kind) => kind.releases));
    const done = new Set(
      CONNECTOR_ROUTES.flatMap((route) => (route.gate === 'write' ? route.tools : [])),
    );
    expect([...done].filter((tool) => !released.has(tool))).toEqual([]);
    expect([...released].filter((tool) => !done.has(tool))).toEqual([]);
  });

  it('finds the route a request reaches, the more specific first, with its parameters', () => {
    const notebook = '01JNOTEBOOK000000000000000';
    const imported = connectorRouteOf('POST', `/knowledge/notebooks/${notebook}/tables/import`);
    expect(imported?.route).toMatchObject({ gate: 'write', tools: ['import_table'] });
    expect(imported?.params).toEqual({ v: notebook });
    expect(
      connectorRouteOf('POST', `/knowledge/notebooks/${notebook}/tables/Gastos/query`)?.route.gate,
    ).toBe('read');
    expect(connectorRouteOf('POST', '/knowledge/work-sessions/01J/calls')?.route.gate).toBe('read');
    expect(connectorRouteOf('POST', '/portability/imports/apply')?.route.gate).toBe('interface');
    expect(connectorRouteOf('POST', `/knowledge/notebooks/${notebook}/nowhere`)).toBeNull();
  });

  it('lands a note moved to another notebook in both', () => {
    const reached = connectorRouteOf('POST', '/knowledge/notebooks/01JA/notes/01JN/move');
    if (reached?.route.gate !== 'write') throw new Error('the move is a write');
    expect(targetsOf(reached.route, reached.params, { toFolderId: '01JF' })).toEqual([
      { notebook: '01JA', folder: '01JF', note: '01JN' },
    ]);
    expect(
      targetsOf(reached.route, reached.params, { toNotebookId: '01JB', toFolderId: '01JF' }),
    ).toEqual([
      { notebook: '01JA', note: '01JN' },
      { notebook: '01JB', folder: '01JF' },
    ]);
  });
});
