/**
 * The commands of `pnpm tools`: each one is found by its name, says what it
 * takes, and runs as its own process with its arguments untouched.
 */

import { existsSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { MAINTENANCE_JOBS } from '../commands/lib/maintenance.js';
import {
  asksForHelp,
  commandNamed,
  GROUPS,
  helpOf,
  invocationOf,
  overview,
} from '../cli/registry.js';

const resolve = (specifier: string): string => `/resolved/${specifier}`;

describe('pnpm tools', () => {
  it('names onboarding, the platform, product data, the reports, the functional suite and the agent evaluation', () => {
    const names = GROUPS.flatMap((group) => group.commands.map((command) => command.name));
    expect(names).toEqual([
      'onboard',
      'free',
      'subscriptions',
      'invitations',
      'enterprise',
      'catalog',
      'accounts',
      'inbox',
      'data',
      'report',
      'functional',
      'agent-eval',
    ]);
    for (const name of names) expect(overview()).toContain(name);
  });

  it('runs every command from a file that exists', () => {
    for (const command of GROUPS.flatMap((group) => group.commands)) {
      const runner = command.runner;
      expect(existsSync(runner.kind === 'tsx' ? runner.entry : runner.config)).toBe(true);
    }
  });

  it('lists every maintenance job in the help of data', () => {
    const help = helpOf(commandNamed('data')!);
    for (const job of Object.keys(MAINTENANCE_JOBS)) expect(help).toContain(job);
  });

  it('hands a command its arguments as they came', () => {
    const data = invocationOf(
      commandNamed('data')!,
      ['recount-storage', '--environment', 'staging', '--apply'],
      resolve,
    );
    expect(data.file).toBe(process.execPath);
    expect(data.args[0]).toBe('/resolved/tsx/cli');
    expect(data.args.slice(2)).toEqual(['recount-storage', '--environment', 'staging', '--apply']);
  });

  it('runs the functional suite with the Playwright runner and its config', () => {
    const functional = invocationOf(commandNamed('functional')!, ['--project', 'api'], resolve);
    expect(functional.args.slice(0, 3)).toEqual(['/resolved/@playwright/test/cli', 'test', '-c']);
    expect(functional.args[3]).toMatch(/tools\/functional\/playwright\.config\.ts$/);
    expect(functional.args.slice(4)).toEqual(['--project', 'api']);
  });

  it('answers --help anywhere after a command or a report, up to a -- (#704)', () => {
    expect(asksForHelp(['--help'])).toBe(true);
    expect(asksForHelp(['costs', '--help'])).toBe(true);
    expect(asksForHelp(['subscriptions', '--environment', 'staging', '-h'])).toBe(true);
    expect(asksForHelp(['costs', '--month', '2026-11'])).toBe(false);
    expect(asksForHelp(['--project', 'api', '--', '--help'])).toBe(false);
    expect(helpOf(commandNamed('report')!)).toContain('pnpm tools report costs');
  });

  it('names the subcommand of catalog and what it takes in its help (RN-PRT-100)', () => {
    const help = helpOf(commandNamed('catalog')!);
    expect(help).toContain('withdraw');
    expect(help).toContain('--model <publicId>');
    expect(help).toContain('--reason');
  });

  it('has no command that delivers', () => {
    expect(commandNamed('deliver')).toBeUndefined();
    expect(commandNamed('deploy')).toBeUndefined();
  });
});
