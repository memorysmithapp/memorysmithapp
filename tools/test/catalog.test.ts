/**
 * The community catalog as the platform administrator acts on it
 * (RN-PRT-100), as the command `catalog` reads what it is given.
 */

import { describe, expect, it } from 'vitest';
import {
  WITHDRAWAL_REASON_MAX,
  withdrawalOf,
  withdrawalPath,
  withdrawnLines,
} from '../commands/lib/catalog.js';
import { readText } from '../commands/lib/repository.js';

const MODEL = '01JBQ2X0000000000000000009';

describe('pnpm tools catalog withdraw', () => {
  it('takes the public identifier of a model, in any case, and a reason', () => {
    expect(
      withdrawalOf({ subcommand: 'withdraw', model: MODEL.toLowerCase(), reason: ' Abuse ' }),
    ).toEqual({ ok: true, value: { publicId: MODEL, reason: 'Abuse' } });
  });

  it('refuses another subcommand, an identifier that is none, and a reason missing or too long', () => {
    for (const input of [
      { subcommand: undefined, model: MODEL, reason: 'Abuse' },
      { subcommand: 'remove', model: MODEL, reason: 'Abuse' },
      { subcommand: 'withdraw', model: undefined, reason: 'Abuse' },
      { subcommand: 'withdraw', model: 'not-a-model', reason: 'Abuse' },
      { subcommand: 'withdraw', model: `${MODEL}0`, reason: 'Abuse' },
      { subcommand: 'withdraw', model: MODEL, reason: undefined },
      { subcommand: 'withdraw', model: MODEL, reason: '   ' },
      { subcommand: 'withdraw', model: MODEL, reason: 'x'.repeat(WITHDRAWAL_REASON_MAX + 1) },
    ]) {
      expect(withdrawalOf(input).ok, JSON.stringify(input)).toBe(false);
    }
  });

  it('takes as long a reason as the core does, repeated because a tool imports no product', () => {
    expect(readText('memorysmithapp-backend/packages/contracts/src/api/models.ts')).toContain(
      `WITHDRAWAL_REASON_MAX = ${WITHDRAWAL_REASON_MAX};`,
    );
  });

  it('goes through the route of the platform the core mounts', () => {
    const routes = JSON.parse(
      readText('memorysmithapp-backend/apps/core-monolith/routes.json'),
    ) as string[];
    expect(routes).toContain('POST /access/platform/catalog/:p/withdraw');
    expect(withdrawalPath(MODEL)).toBe(`/access/platform/catalog/${MODEL}/withdraw`);
  });

  it('says what the owner reads, and that nothing created from the model was touched', () => {
    const said = withdrawnLines({ publicId: MODEL, reason: 'Abuse' }).join('\n');
    expect(said).toContain(MODEL);
    expect(said).toContain('"Abuse"');
    expect(said).toContain('Nothing created from it was touched');
  });
});
