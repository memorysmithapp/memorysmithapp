/**
 * A name a person reads and types (#624): the name of a file, a table or a
 * dashboard holds no control character, no control of the direction of text,
 * and a character a person sees.
 */

import { describe, expect, it } from 'vitest';
import { checkDashboardName } from '../src/domain/dashboard/Dashboard.js';
import { checkFileName } from '../src/domain/file/NotebookFile.js';
import { checkTableName } from '../src/domain/table/Table.js';

const checks = { file: checkFileName, table: checkTableName, dashboard: checkDashboardName };

describe('a name a person reads', () => {
  it('is refused with a control character, a turn of the text direction or nothing visible', () => {
    for (const [what, check] of Object.entries(checks)) {
      for (const [name, why] of [
        ['a\u0000b', 'control character'],
        ['a\tb', 'control character'],
        ['abc‮fdp.exe', 'direction'],
        ['⁦abc', 'direction'],
        ['​', 'sees'],
        ['⁠ ​', 'sees'],
      ] as const) {
        const checked = check(name);
        expect(checked.ok, `${what} ${JSON.stringify(name)}`).toBe(false);
        if (!checked.ok) expect(checked.error.message).toContain(why);
      }
    }
  });

  it('is kept with accents, an emoji joined by U+200D, or another script', () => {
    for (const [what, check] of Object.entries(checks)) {
      for (const name of ['Ação 2026', 'família \u{1F468}‍\u{1F469}', 'مصروفات', '日本']) {
        expect(check(name).ok, `${what} ${name}`).toBe(true);
      }
    }
  });
});
