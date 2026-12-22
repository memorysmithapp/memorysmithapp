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
  crossingLines,
  crossingRefusal,
  leftOutLine,
  notesWithUpgrading,
  parseUpgrades,
  servedByStacks,
  stepLine,
  upgradingSection,
  type Declaration,
} from '../commands/lib/upgrades.js';

/** An installation of somebody else of the enterprise edition, or the project's own, declaring `variables`. */
const installation = (variables: Record<string, string> = {}): Declaration => ({
  project: false,
  edition: 'enterprise',
  value: (name) => variables[name] ?? '',
});
const project: Declaration = { project: true, edition: 'open', value: () => '' };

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
    const step = (extra: Record<string, unknown>) =>
      refused({
        '0.29.0': {
          steps: [{ kind: 'variable', name: 'A', when: 'before', reason: 'r', ...extra }],
        },
      });
    expect(step({ applies: { edition: 'closed' } })).toThrow('open or enterprise');
    expect(step({ applies: { region: 'eu' } })).toThrow('which no delivery reads');
    expect(step({ applies: {} })).toThrow('names nobody');
    expect(step({ applies: { declared: 'waf=true' } })).toThrow('NAME or NAME=value');
    expect(step({ met: { maybe: true } })).toThrow('is met by neither');
    expect(step({ optional: 'yes' })).toThrow('optional only as true');
    expect(
      refused({
        '0.29.0': { steps: [{ kind: 'action', when: 'before', reason: 'r', met: { set: true } }] },
      }),
    ).toThrow('only a variable step');
  });
});

describe('a step that narrows whom it applies to (#736)', () => {
  const NARROWED = parseUpgrades(
    JSON.stringify({
      versions: {
        '0.31.0': {
          steps: [
            {
              kind: 'variable',
              name: 'EDITION',
              when: 'before',
              applies: { edition: 'open' },
              reason: 'open.',
            },
            {
              kind: 'variable',
              name: 'IDP_FIRST_SIGN_IN',
              when: 'before',
              applies: { edition: 'enterprise' },
              met: { unset: true },
              reason: 'remove it.',
            },
            {
              kind: 'variable',
              name: 'SIGN_IN',
              when: 'before',
              met: { not: 'idp+password' },
              reason: 'no idp+password.',
            },
            {
              kind: 'variable',
              name: 'IDP_DIRECTORY',
              when: 'before',
              applies: { declared: 'IDP_ISSUER' },
              met: { set: true },
              reason: 'entra.',
            },
            {
              kind: 'install-account',
              when: 'before',
              applies: { declared: 'WAF=true' },
              reason: 'waf role.',
            },
            { kind: 'action', when: 'before', applies: { project: true }, reason: 'by hand.' },
            { kind: 'variable', name: 'WAF', when: 'before', optional: true, reason: 'opt in.' },
            { kind: 'action', when: 'after', reason: 'migrate.' },
          ],
        },
      },
    }),
  );
  const cross = (declaration: Declaration) =>
    crossing({ upgrades: NARROWED, from: '0.30.0', to: '0.31.0', declaration });

  it('reaches an enterprise installation without the WAF with only what concerns it, and says what it left out', () => {
    const crossed = cross(installation({ SIGN_IN: 'idp', IDP_FIRST_SIGN_IN: 'automatic' }));
    expect(
      crossed.before.map((step) => (step.kind === 'variable' ? step.name : step.kind)),
    ).toEqual(['IDP_FIRST_SIGN_IN', 'SIGN_IN', 'WAF']);
    expect(crossed.leftOut.map(({ why }) => why)).toEqual([
      'of the open edition',
      'only with IDP_ISSUER',
      'only with WAF=true',
      'of memorysmith.app only',
    ]);
    expect(leftOutLine(crossed.leftOut)).toBe(
      '  4 step(s) left out, which do not apply to this installation: 1 of the open edition, 1 only with IDP_ISSUER, 1 only with WAF=true, 1 of memorysmith.app only.',
    );
    expect(leftOutLine([])).toBeNull();
  });

  it('shows a step the declaration meets as met, and an optional one as optional', () => {
    const crossed = cross(
      installation({ SIGN_IN: 'idp', IDP_ISSUER: 'https://issuer', IDP_DIRECTORY: 'entra' }),
    );
    expect(crossed.before.every((step) => step.met)).toBe(true);
    expect(crossingLines(crossed.before, 'production')).toEqual([
      '  0.31.0 (already met): Set the variable `IDP_FIRST_SIGN_IN`: remove it.',
      '  0.31.0 (already met): Set the variable `SIGN_IN`: no idp+password.',
      '  0.31.0 (already met): Set the variable `IDP_DIRECTORY`: entra.',
      '  0.31.0 (optional): Set the variable `WAF`: opt in.',
    ]);
  });

  it('asks for the acknowledgement only while a step due before is not met', () => {
    const refusal = (declaration: Declaration) =>
      crossingRefusal({
        crossing: cross(declaration),
        from: '0.30.0',
        to: '0.31.0',
        acknowledged: null,
      });
    expect(refusal(installation({ SIGN_IN: 'idp' }))).toBeNull();
    expect(refusal(installation({ SIGN_IN: 'idp', IDP_FIRST_SIGN_IN: 'automatic' }))).toContain(
      '--acknowledge 0.31.0',
    );
    expect(refusal(installation({ SIGN_IN: 'idp+password' }))).toContain('--acknowledge 0.31.0');
    expect(refusal(installation({ IDP_ISSUER: 'https://issuer' }))).toContain(
      '--acknowledge 0.31.0',
    );
  });

  it("still reaches the project's own installation with every step that applies to it", () => {
    const crossed = cross(project);
    expect(crossed.before.map((step) => step.reason)).toEqual([
      'open.',
      'no idp+password.',
      'by hand.',
      'opt in.',
    ]);
    expect(crossed.after.map((step) => step.reason)).toEqual(['migrate.']);
    expect(crossed.leftOut.map(({ why }) => why)).toEqual([
      'of the enterprise edition',
      'only with IDP_ISSUER',
      'of an installation of somebody else',
    ]);
    expect(
      crossingRefusal({ crossing: crossed, from: '0.30.0', to: '0.31.0', acknowledged: null }),
    ).toContain('--acknowledge 0.31.0');
  });

  it('says in the notes of its version to whom it applies', () => {
    expect(upgradingSection(NARROWED, '0.31.0')?.split('\n')).toEqual([
      '### Upgrading',
      '',
      '- Before the deploy (open edition only): Set the variable `EDITION`: open.',
      '- Before the deploy (enterprise edition only): Set the variable `IDP_FIRST_SIGN_IN`: remove it.',
      '- Before the deploy: Set the variable `SIGN_IN`: no idp+password.',
      '- Before the deploy (only with IDP_ISSUER): Set the variable `IDP_DIRECTORY`: entra.',
      '- Before the deploy (only with WAF=true): Run `pnpm -C memorysmithapp-infra install-account --environment <environment>`: waf role.',
      '- Before the deploy (memorysmith.app only): by hand.',
      '- Before the deploy (optional): Set the variable `WAF`: opt in.',
      '- After the deploy: migrate.',
    ]);
  });
});

describe('a delivery', () => {
  it('crosses every version after the one served, up to the one delivered, in order', () => {
    const crossed = crossing({
      upgrades: UPGRADES,
      from: '0.28.0',
      to: '0.32.0',
      declaration: installation(),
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
      const crossed = crossing({ upgrades: UPGRADES, from, to, declaration: installation() });
      expect([...crossed.before, ...crossed.after]).toEqual([]);
    }
  });

  it('of a prerelease crosses the version it rehearses', () => {
    const crossed = crossing({
      upgrades: UPGRADES,
      from: '0.28.0',
      to: '0.29.0-rc.2+abc1234',
      declaration: project,
    });
    expect(crossed.before).toHaveLength(1);
  });

  it("of the project's own installation leaves out install-account, which it has none of", () => {
    const crossed = crossing({
      upgrades: UPGRADES,
      from: '0.30.0',
      to: '0.31.0',
      declaration: project,
    });
    expect(crossed.after).toEqual([]);
  });

  it('below a floor is refused, naming the version to deliver first', () => {
    const crossed = crossing({
      upgrades: UPGRADES,
      from: '0.29.0',
      to: '0.31.0',
      declaration: installation(),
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
      declaration: installation(),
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
          declaration: installation(),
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
      declaration: installation(),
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
