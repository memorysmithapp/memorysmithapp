/**
 * Names a table or a dashboard cannot take (#618, #620): dots alone, which
 * every client resolves away from an address, and the namespace of the
 * system tables however a name spells it (RN-KNW-094).
 */

import { describe, expect, it } from 'vitest';
import { checkTableName } from '../src/domain/table/Table.js';
import { checkDashboardName } from '../src/domain/dashboard/Dashboard.js';
import { isSystemName } from '../src/domain/table/system-name.js';

describe('the names a table and a dashboard cannot take', () => {
  it('refuses a name of dots alone, and keeps one with dots inside', () => {
    for (const name of ['.', '..', '...']) {
      expect(checkTableName(name).ok).toBe(false);
      expect(checkDashboardName(name).ok).toBe(false);
    }
    expect(checkTableName('v1.2').ok).toBe(true);
    expect(checkDashboardName('..resumo').ok).toBe(true);
  });

  it('reads the system- prefix through case, compatibility forms, dashes, invisible characters and look-alike letters', () => {
    for (const name of [
      'system-x',
      'SYSTEM-x',
      'system\u2010x',
      'system\u2013x',
      'system\u2212x',
      '\u0455ystem-x',
      'sys\u200btem-x',
      '\uff53\uff59\uff53\uff54\uff45\uff4d-x',
      's\u0443st\u0435m-x',
    ]) {
      expect(isSystemName(name), name).toBe(true);
      expect(checkTableName(name).ok, name).toBe(false);
    }
    for (const name of ['systems', 'my-system-x', 'sistema-x', 'system x']) {
      expect(isSystemName(name), name).toBe(false);
    }
  });
});
