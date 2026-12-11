/**
 * What a delivery crossing versions has to do (#668): the steps
 * `upgrades.json` declares, read whole or refused, and the versions a delivery
 * crosses from the one its stacks serve.
 */

import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { REPOSITORY_ROOT } from '../commands/lib/repository.js';
import {
  compareVersions,
  coreOf,
  crossing,
  crossingRefusal,
  notesWithUpgrading,
  parseUpgrades,
  servedByStacks,
  stepLine,
  upgradingSection,
} from '../commands/lib/upgrades.js';

const UPGRADES = parseUpgrades(
  JSON.stringify({
    versions: {
      '0.29.0': {
        steps: [
          { kind: 'job', job: 'reproject-links', when: 'after', reason: 'links are read anew.' },
          { kind: 'variable', name: 'NEW_THING', when: 'before', reason: 'it names the thing.' },
        ],
      },
      '0.31.0': {
        floor: '0.30.0',
        steps: [{ kind: 'install-account', when: 'after', reason: 'the role changed.' }],
      },
      '0.32.0': {
        steps: [{ kind: 'action', when: 'before', reason: 'Tell the people.' }],
      },
    },
  }),
);

describe('a version', () => {
  it('is compared by its core, so a prerelease of staging is its own version', () => {
    expect(coreOf('0.28.0-rc.3+abc1234')).toBe('0.28.0');
    expect(coreOf('0.27.0-dev.2+abc1234')).toBe('0.27.0');
    expect(compareVersions('0.10.0', '0.9.9')).toBeGreaterThan(0);
    expect(compareVersions('0.28.0-rc.1+abc1234', '0.28.0')).toBe(0);
    expect(() => coreOf('unknown')).toThrow();
  });

  it('served by an installation is the oldest of its stacks, or none before the first delivery', () => {
    expect(
      servedByStacks([
        { name: 'Network', version: '0.28.0' },
        { name: 'Observability', version: '0.27.0' },
      ]),
    ).toBe('0.27.0');
    expect(servedByStacks([])).toBeNull();
    expect(() => servedByStacks([{ name: 'Network', version: undefined }])).toThrow(
      'Network carries no app:version tag.',
    );
  });
});

describe('upgrades.json', () => {
  it('as the repository holds it, is read whole', () => {
    expect(() =>
      parseUpgrades(
        readFileSync(join(REPOSITORY_ROOT, 'memorysmithapp-infra/upgrades.json'), 'utf8'),
      ),
    ).not.toThrow();
  });

  it('is refused whole when it declares what a delivery cannot follow', () => {
    const refused =
      (versions: unknown): (() => unknown) =>
      () =>
        parseUpgrades(JSON.stringify({ versions }));
    expect(refused({ '0.29': { steps: [] } })).toThrow('is not X.Y.Z');
    expect(refused({ '0.29.0': { floor: '0.29.0', steps: [] } })).toThrow('not older');
    expect(refused({ '0.29.0': {} })).toThrow('no list of steps');
    expect(refused({ '0.29.0': { steps: [{ kind: 'job', when: 'later', reason: 'r' }] } })).toThrow(
      'neither',
    );
    expect(refused({ '0.29.0': { steps: [{ kind: 'job', when: 'after', reason: ' ' }] } })).toThrow(
      'no reason',
    );
    expect(refused({ '0.29.0': { steps: [{ kind: 'job', when: 'after', reason: 'r' }] } })).toThrow(
      'names no job',
    );
    expect(
      refused({
        '0.29.0': { steps: [{ kind: 'variable', name: 'lower', when: 'after', reason: 'r' }] },
      }),
    ).toThrow('names no variable');
    expect(
      refused({ '0.29.0': { steps: [{ kind: 'magic', when: 'after', reason: 'r' }] } }),
    ).toThrow('no kind');
    expect(() => parseUpgrades('{}')).toThrow('no "versions"');
  });
});

describe('a delivery', () => {
  it('crosses every version after the one served, up to the one delivered, in order', () => {
    const crossed = crossing({
      upgrades: UPGRADES,
      from: '0.28.0',
      to: '0.32.0',
      installation: true,
    });
    expect(crossed.floor).toEqual({ version: '0.31.0', floor: '0.30.0' });
    expect(crossed.before.map((step) => step.version)).toEqual(['0.29.0', '0.32.0']);
    expect(crossed.after.map((step) => step.version)).toEqual(['0.29.0', '0.31.0']);
  });

  it('crosses nothing on its first delivery, delivering the version it serves, or an older one', () => {
    for (const [from, to] of [
      [null, '0.32.0'],
      ['0.29.0', '0.29.0-rc.4+abc1234'],
      ['0.32.0', '0.28.0'],
    ] as const) {
      const crossed = crossing({ upgrades: UPGRADES, from, to, installation: true });
      expect([...crossed.before, ...crossed.after]).toEqual([]);
    }
  });

  it('of a prerelease crosses the version it rehearses', () => {
    const crossed = crossing({
      upgrades: UPGRADES,
      from: '0.28.0',
      to: '0.29.0-rc.2+abc1234',
      installation: false,
    });
    expect(crossed.before).toHaveLength(1);
  });

  it("of the project's own installation leaves out install-account, which it has none of", () => {
    const crossed = crossing({
      upgrades: UPGRADES,
      from: '0.30.0',
      to: '0.31.0',
      installation: false,
    });
    expect(crossed.after).toEqual([]);
  });

  it('below a floor is refused, naming the version to deliver first', () => {
    const crossed = crossing({
      upgrades: UPGRADES,
      from: '0.29.0',
      to: '0.31.0',
      installation: true,
    });
    expect(crossed.floor).toEqual({ version: '0.31.0', floor: '0.30.0' });
    expect(
      crossingRefusal({ crossing: crossed, from: '0.29.0', to: '0.31.0', acknowledged: '0.31.0' }),
    ).toContain('Deliver 0.30.0 first.');
  });

  it('with steps due before is refused until the version delivered is acknowledged', () => {
    const crossed = crossing({
      upgrades: UPGRADES,
      from: '0.28.0',
      to: '0.29.0',
      installation: true,
    });
    const refusal = (acknowledged: string | null) =>
      crossingRefusal({ crossing: crossed, from: '0.28.0', to: '0.29.0', acknowledged });
    expect(refusal(null)).toContain('--acknowledge 0.29.0');
    expect(refusal('0.28.0')).toContain('The acknowledgement names 0.28.0');
    expect(refusal('0.29.0')).toBeNull();
    expect(
      crossingRefusal({
        crossing: crossing({
          upgrades: UPGRADES,
          from: '0.28.0',
          to: '0.29.0-rc.1+abc1234',
          installation: true,
        }),
        from: '0.28.0',
        to: '0.29.0-rc.1+abc1234',
        acknowledged: '0.29.0',
      }),
    ).toBeNull();
  });

  it('with no step due before goes on without an acknowledgement', () => {
    const crossed = crossing({
      upgrades: UPGRADES,
      from: '0.30.0',
      to: '0.31.0',
      installation: true,
    });
    expect(
      crossingRefusal({ crossing: crossed, from: '0.30.0', to: '0.31.0', acknowledged: null }),
    ).toBeNull();
  });
});

describe('a step', () => {
  it('says what a person runs, for the environment', () => {
    const [job, variable] = UPGRADES.get('0.29.0')?.steps ?? [];
    expect(job && stepLine(job, 'production')).toBe(
      'Run `pnpm tools data reproject-links --environment production --apply`: links are read anew.',
    );
    expect(variable && stepLine(variable)).toBe(
      'Set the variable `NEW_THING`: it names the thing.',
    );
  });

  it('follows the notes of its version, and a version without one adds nothing', () => {
    expect(notesWithUpgrading('Notes.', UPGRADES, '0.30.0')).toBe('Notes.');
    expect(notesWithUpgrading('Notes.', UPGRADES, '0.32.0')).toBe(
      'Notes.\n\n### Upgrading\n\n- Before the deploy: Tell the people.',
    );
  });

  it('reaches the notes of its version, and a version without one has no section', () => {
    expect(upgradingSection(UPGRADES, '0.31.0')).toBe(
      [
        '### Upgrading',
        '',
        '- Deliver 0.30.0 or later before this version.',
        '- After the deploy: Run `pnpm -C memorysmithapp-infra install-account --environment <environment>`: the role changed.',
      ].join('\n'),
    );
    expect(upgradingSection(UPGRADES, '0.30.0')).toBeNull();
  });
});
