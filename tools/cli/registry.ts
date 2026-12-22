/**
 * The commands of `pnpm tools`, grouped by what they do to the product, and
 * what each one runs. Nothing here runs anything: `cli.ts` does.
 *
 * Every command keeps a runner of its own — a process of tsx for a command, the
 * Playwright runner for the functional suite — so its arguments, its exit code
 * and its refusals are exactly the ones it has when run alone.
 */

import { join } from 'node:path';
import { CATALOG_SUBCOMMANDS } from '../commands/lib/catalog.js';
import { jobSummary, MAINTENANCE_JOBS } from '../commands/lib/maintenance.js';
import { REPOSITORY_ROOT } from '../commands/lib/repository.js';

const TOOLS = join(REPOSITORY_ROOT, 'tools');

export type Runner =
  | { readonly kind: 'tsx'; readonly entry: string }
  | { readonly kind: 'playwright'; readonly config: string };

export interface Command {
  readonly name: string;
  readonly summary: string;
  readonly usage: readonly string[];
  readonly runner: Runner;
  /** Subcommands named in the help, for a command that takes one. */
  readonly subcommands?: Readonly<Record<string, string>>;
  /** What the help calls its subcommands; jobs unless said. */
  readonly subcommandsHeading?: string;
}

export interface Group {
  readonly name: string;
  readonly summary: string;
  readonly commands: readonly Command[];
}

export const GROUPS: readonly Group[] = [
  {
    name: 'Accounts',
    summary: 'Bring a person into an environment',
    commands: [
      {
        name: 'onboard',
        summary:
          'Create an account and its subscription, or the first platform administrator of an empty pool',
        usage: [
          'pnpm tools onboard --environment staging [--email ana@example.com] [--name Ana]',
          '  [--quota 1GB] [--status active] [--set-password | --federated] [--locale en_US]',
          '  On an open installation it is the invitation: the message says a subscription waits,',
          '  and the person signs in with the Google or Microsoft account of that address.',
        ],
        runner: { kind: 'tsx', entry: join(TOOLS, 'commands/onboard.ts') },
      },
    ],
  },
  {
    name: 'Platform',
    summary:
      "What the platform administrator decides, through the platform's routes: the free subscription of an open installation (#705), the enterprise subscription of an organization's (#707), a model of the community taken out (RN-PRT-100)",
    commands: [
      {
        name: 'free',
        summary: 'The free subscription: its daily limit, its ceiling of seats and how full it is',
        usage: [
          'pnpm tools free --environment production [--daily-limit 1000|none] [--seats 100|none]',
        ],
        runner: { kind: 'tsx', entry: join(TOOLS, 'commands/free.ts') },
      },
      {
        name: 'subscriptions',
        summary: 'The requests for a subscription waiting, and approving one',
        usage: [
          'pnpm tools subscriptions --environment production',
          '  [--approve <subscriptionId|e-mail>] [--status active|trial]',
        ],
        runner: { kind: 'tsx', entry: join(TOOLS, 'commands/subscriptions.ts') },
      },
      {
        name: 'invitations',
        summary:
          'Who invited whom by sharing a notebook, and how many e-mails a person shares with in a day',
        usage: ['pnpm tools invitations --environment production [--daily-emails 100]'],
        runner: { kind: 'tsx', entry: join(TOOLS, 'commands/invitations.ts') },
      },
      {
        name: 'enterprise',
        summary:
          'The enterprise subscription: opening it, its members and their storages, the migration',
        usage: [
          'pnpm tools enterprise --environment acme [--open | --members | --suspend | --reactivate]',
          'pnpm tools enterprise --environment acme --migrate [--apply]',
          '  A dry run lists what would be linked, and the subscriptions of platform administrators',
          '  left out, to cancel by hand; --apply links them.',
          'pnpm tools enterprise --environment acme --member ana@example.com',
          '  --suspend | --reactivate | --quota 500MB|1GB|2GB',
          'pnpm tools enterprise --environment acme --remove ana@example.com',
          '  Only with SIGN_IN=password: takes the member away, keeping the storage, and deletes',
          "  the account. Through the organization's provider, leaving is the provider's act.",
        ],
        runner: { kind: 'tsx', entry: join(TOOLS, 'commands/enterprise.ts') },
      },
      {
        name: 'catalog',
        summary: 'The community catalog: taking a published model out of it, saying why',
        usage: [
          'pnpm tools catalog withdraw --environment production --model <publicId> --reason "<text>"',
          '  --model is the public identifier of the model, the 26 characters at the end of its',
          '  address in the community. Its owner reads that the operator of this installation',
          '  withdrew it, and the reason, and may publish it again, as a new publication.',
        ],
        runner: { kind: 'tsx', entry: join(TOOLS, 'commands/catalog.ts') },
        subcommandsHeading: 'Subcommands',
        subcommands: CATALOG_SUBCOMMANDS,
      },
      {
        name: 'accounts',
        summary:
          'Accounts that never signed in, and idle seats of the free subscription; changes only with --apply',
        usage: [
          'pnpm tools accounts --environment production [--days 7] [--idle-days 30] [--apply]',
          "  It never runs by itself; on production, only on the owner's go-ahead.",
        ],
        runner: { kind: 'tsx', entry: join(TOOLS, 'commands/accounts.ts') },
      },
      {
        name: 'inbox',
        summary:
          'The mail the addresses of the environment received (#731): list, read, and answer; sends only with --send',
        usage: [
          'pnpm tools inbox --environment production',
          'pnpm tools inbox read <id> --environment production [--to <folder>]',
          'pnpm tools inbox reply <id> --file <answer.txt> --environment production [--send]',
          '  read prints the message and saves it whole, with its attachments, to inbox-<id>;',
          '  reply answers from the address that received it, threaded under it, and keeps',
          '  the answer in the bucket. It runs with the credentials of the environment.',
        ],
        runner: { kind: 'tsx', entry: join(TOOLS, 'commands/inbox.ts') },
      },
    ],
  },
  {
    name: 'Product data',
    summary: 'Rebuild or clean what the product keeps, reporting first (ADR-010, ADR-017)',
    commands: [
      {
        name: 'data',
        summary: 'Run a maintenance job of the core; it writes only with --apply',
        usage: [
          'pnpm tools data <job> [--environment staging] [--apply]',
          'pnpm tools data purge-unnamed-files [--environment staging] [--older-than 24] [--apply]',
          'pnpm tools data reproject-links --environment staging --follow <execution>',
          'pnpm tools data import-free --environment production --file samples.notebook [--name Samples] [--apply]',
        ],
        runner: { kind: 'tsx', entry: join(TOOLS, 'commands/maintenance.ts') },
        subcommands: Object.fromEntries(
          Object.entries(MAINTENANCE_JOBS).map(([name, job]) => [name, jobSummary(job)]),
        ),
      },
    ],
  },
  {
    name: 'Reports',
    summary: 'Read what the account costs and who uses an environment; they write nothing',
    commands: [
      {
        name: 'report',
        summary: 'What the accounts cost, or the accounts of an environment and what each one uses',
        usage: [
          'pnpm tools report costs [--month 2026-11] [--months 3] [--environment production] [--json]',
          'pnpm tools report subscriptions [--environment production] [--json]',
        ],
        runner: { kind: 'tsx', entry: join(TOOLS, 'commands/report.ts') },
        subcommandsHeading: 'Reports',
        subcommands: {
          costs:
            'Cost Explorer by member account, app:environment, app:project and service; per person, staging aside',
          subscriptions:
            'Per account: password, last activity, writes, clients, subscription, notebook counts',
        },
      },
    ],
  },
  {
    name: 'Evaluation',
    summary: 'Exercise a deployed environment from outside, through its surfaces',
    commands: [
      {
        name: 'functional',
        summary: 'The functional suite: a browser and API clients driving the product',
        usage: [
          'FUNCTIONAL_ENVIRONMENT=staging FUNCTIONAL_VERSION=<served> pnpm tools functional',
          '  [any argument of playwright test, such as --project api or a file filter]',
        ],
        runner: { kind: 'playwright', config: join(TOOLS, 'functional/playwright.config.ts') },
      },
      {
        name: 'agent-eval',
        summary: 'The agent evaluation: agents working with a person, scored case by case',
        usage: [
          'pnpm tools agent-eval --environment staging [--models sonnet,haiku] [--runs 3]',
          '  [--cases AE-00,AE-01] [--user-model sonnet] [--open-room]',
          '  A model named codex or codex:<model> is played by Codex; the simulated user stays Claude Code.',
          '  The room runs under AGENT_EVAL_CLAUDE_CONFIG_DIR (CLAUDE_CONFIG_DIR=<dir> claude auth login)',
          '  and, for Codex, AGENT_EVAL_CODEX_HOME (CODEX_HOME=<dir> codex login), each signed in with an',
          "  account kept for the evaluation; unset, the operator's own sign-in is used.",
        ],
        runner: { kind: 'tsx', entry: join(TOOLS, 'agent-eval/run.ts') },
      },
    ],
  },
];

export function commandNamed(name: string): Command | undefined {
  return GROUPS.flatMap((group) => group.commands).find((command) => command.name === name);
}

/** The help of every command, by group. */
export function overview(): string {
  const lines = ['Usage: pnpm tools <command> [arguments]', ''];
  for (const group of GROUPS) {
    lines.push(`${group.name} — ${group.summary}`);
    for (const command of group.commands) {
      lines.push(`  ${command.name.padEnd(12)} ${command.summary}`);
    }
    lines.push('');
  }
  lines.push('pnpm tools <command> --help says what a command takes.');
  return lines.join('\n');
}

/** The help of one command. */
export function helpOf(command: Command): string {
  const lines = [command.summary, '', ...command.usage.map((line) => `  ${line}`)];
  if (command.subcommands) {
    lines.push('', `${command.subcommandsHeading ?? 'Jobs'}:`);
    for (const [name, summary] of Object.entries(command.subcommands)) {
      lines.push(`  ${name.padEnd(16)} ${summary}`);
    }
  }
  return lines.join('\n');
}

/**
 * Whether the arguments of a command ask for its help: `--help` or `-h`
 * anywhere after the command or its subcommand (#704), up to a `--` that hands
 * the rest on untouched.
 */
export function asksForHelp(args: readonly string[]): boolean {
  const end = args.indexOf('--');
  return (end === -1 ? args : args.slice(0, end)).some((arg) => arg === '--help' || arg === '-h');
}

/** The process a command runs as: an executable and its arguments, with no shell. */
export function invocationOf(
  command: Command,
  args: readonly string[],
  resolve: (specifier: string) => string,
): { readonly file: string; readonly args: readonly string[] } {
  if (command.runner.kind === 'playwright') {
    return {
      file: process.execPath,
      args: [resolve('@playwright/test/cli'), 'test', '-c', command.runner.config, ...args],
    };
  }
  return {
    file: process.execPath,
    args: [resolve('tsx/cli'), command.runner.entry, ...args],
  };
}
