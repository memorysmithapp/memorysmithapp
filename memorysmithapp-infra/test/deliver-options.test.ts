/**
 * What `deliver` reads from the installation file counts as much as the
 * environment of the process, and a flag given still wins (#692).
 */

import { describe, expect, it } from 'vitest';
import { deliverOptionsOf } from '../commands/lib/deliver-options.js';

describe('the options of deliver', () => {
  it('takes ALARMS, DASHBOARDS, TRACING and ACKNOWLEDGE from the variables when no flag is given', () => {
    expect(
      deliverOptionsOf(
        {},
        { ALARMS: 'true', DASHBOARDS: 'true', TRACING: 'true', ACKNOWLEDGE: '0.30.0' },
      ),
    ).toEqual({
      alarms: true,
      dashboards: true,
      tracing: true,
      waf: false,
      wafRateLimit: undefined,
      wafPlan: undefined,
      'without-community': false,
      acknowledge: '0.30.0',
    });
  });

  it('keeps everything off when nothing says on', () => {
    expect(deliverOptionsOf({}, {})).toEqual({
      alarms: false,
      dashboards: false,
      tracing: false,
      waf: false,
      wafRateLimit: undefined,
      wafPlan: undefined,
      'without-community': false,
      acknowledge: undefined,
    });
  });

  it('takes the WAF, its limit and its plan from WAF, WAF_RATE_LIMIT and WAF_PLAN (#709)', () => {
    const options = deliverOptionsOf(
      {},
      { WAF: 'true', WAF_RATE_LIMIT: ' 5000 ', WAF_PLAN: 'free' },
    );
    expect(options.waf).toBe(true);
    expect(options.wafRateLimit).toBe('5000');
    expect(options.wafPlan).toBe('free');
    expect(deliverOptionsOf({ waf: false }, { WAF: 'true' }).waf).toBe(false);
  });

  it('lets a flag given override the variable', () => {
    const options = deliverOptionsOf(
      { alarms: false, tracing: true, acknowledge: '0.31.0' },
      { ALARMS: 'true', ACKNOWLEDGE: '0.30.0' },
    );
    expect(options.alarms).toBe(false);
    expect(options.tracing).toBe(true);
    expect(options.acknowledge).toBe('0.31.0');
  });
});

describe('deliver', () => {
  it('reads its variables only after loading the installation file', async () => {
    const { readFileSync } = await import('node:fs');
    const source = readFileSync(new URL('../commands/deliver.ts', import.meta.url), 'utf8');
    const loaded = source.indexOf('loadInstallationFile(environment);');
    const read = source.indexOf('deliverOptionsOf(flags, process.env)');
    expect(loaded).toBeGreaterThan(0);
    expect(read).toBeGreaterThan(loaded);
    expect(source).not.toMatch(
      /default: process\.env\['(ALARMS|DASHBOARDS|TRACING|WAF|ACKNOWLEDGE|WITHOUT_COMMUNITY)'\]/,
    );
  });
});
