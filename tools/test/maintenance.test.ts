/**
 * The maintenance jobs (ADR-010, ADR-017): every
 * job names an entrypoint of the core that exists, every variable that
 * entrypoint requires is one the command provides, and the tables it names are
 * the ones the data stack creates.
 */

import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import {
  accountRefusal,
  environmentRefusal,
  discardExitCode,
  discardLines,
  forgetExitCode,
  forgetLines,
  jobVariables,
  MAINTENANCE_JOBS,
  progressLine,
  runExitCode,
  summaryLines,
  type ReprojectionSummary,
} from '../commands/lib/maintenance.js';
import { REPOSITORY_ROOT } from '../commands/lib/repository.js';

describe('a maintenance job', () => {
  it('is an entrypoint of the core, and receives every variable it requires', () => {
    const provided = Object.keys(
      jobVariables({ environment: 'staging', contentBucket: 'b', userPoolId: 'p' }),
    );
    for (const job of Object.values(MAINTENANCE_JOBS)) {
      if (!('entry' in job)) continue;
      const path = join(REPOSITORY_ROOT, job.entry);
      expect(existsSync(path)).toBe(true);
      const required = [...readFileSync(path, 'utf8').matchAll(/required\('([A-Z_]+)'\)/g)].map(
        (match) => match[1],
      );
      expect(required).not.toHaveLength(0);
      for (const variable of required) expect(provided).toContain(variable);
    }
  });

  it('that runs in AWS names the state machine the projections stack creates (#311)', () => {
    const job = MAINTENANCE_JOBS['reproject-links'];
    expect('entry' in job).toBe(false);
    const stack = readFileSync(
      join(REPOSITORY_ROOT, 'memorysmithapp-infra/stacks/projections.stack.ts'),
      'utf8',
    );
    expect(stack).toContain(`physicalName(props.environment, '${job.stateMachine}')`);
  });

  it('that runs as a function names the one the API stack creates, and that the delivery roles invoke (#434)', () => {
    const job = MAINTENANCE_JOBS['forget-model-versions'];
    expect('entry' in job).toBe(false);
    const read = (path: string) => readFileSync(join(REPOSITORY_ROOT, path), 'utf8');
    expect(read('memorysmithapp-infra/stacks/api.stack.ts')).toContain(
      `physicalName(props.environment, '${job.function}')`,
    );
    expect(read('memorysmithapp-infra/stacks/github-delivery.stack.ts')).toContain(
      `physicalName(environment, '${job.function}')`,
    );
  });

  it('says what the deletion of old versions found, and fails an apply that left one (#434)', () => {
    const found = {
      versions: 16,
      subscriptions: 14,
      bytes: 53333,
      catalogEntries: 1,
      deleted: 0,
      failures: [],
    };
    const report = { ...found, mode: 'report' as const };
    expect(forgetLines(report)).toEqual([
      '16 versions of models, in 14 subscriptions, hold 53333 bytes.',
      '1 catalog entries.',
      'Nothing was deleted: this was a report.',
    ]);
    expect(forgetExitCode(report)).toBe(0);
    const applied = { ...found, mode: 'apply' as const, deleted: 15, failures: ['01X: gone'] };
    expect(forgetLines(applied).at(-1)).toBe('Not deleted: 01X: gone');
    expect(forgetExitCode(applied)).toBe(1);
    expect(forgetExitCode({ ...applied, deleted: 16, failures: [] })).toBe(0);
  });

  it('names the tables the data stack creates for the environment', () => {
    expect(
      jobVariables({
        environment: 'production',
        contentBucket: 'the-bucket',
        userPoolId: 'the-pool',
      }),
    ).toEqual({
      ENVIRONMENT: 'production',
      KNOWLEDGE_TABLE: 'mv-knowledge-production',
      DISCOVERY_TABLE: 'mv-discovery-production',
      AUDIT_TABLE: 'mv-audit-production',
      PORTABILITY_TABLE: 'mv-portability-production',
      PURGE_QUEUE: 'mv-purge-production',
      ACCESS_TABLE: 'mv-access-production',
      CONTENT_BUCKET: 'the-bucket',
      USER_POOL_ID: 'the-pool',
    });
  });

  it('names the tables of an installation after it, as the infrastructure does (#668)', () => {
    vi.stubEnv('INSTALLATION', 'acme');
    const variables = jobVariables({ environment: 'staging', contentBucket: 'b', userPoolId: 'p' });
    expect(variables.KNOWLEDGE_TABLE).toBe('mv-knowledge-acme-staging');
    expect(variables.PURGE_QUEUE).toBe('mv-purge-acme-staging');
    vi.unstubAllEnvs();
  });

  it('named by a step of upgrades.json exists, and runs in production (#668)', () => {
    const upgrades = JSON.parse(
      readFileSync(join(REPOSITORY_ROOT, 'memorysmithapp-infra/upgrades.json'), 'utf8'),
    ) as { versions: Record<string, { steps: Array<{ kind: string; job?: string }> }> };
    for (const { steps } of Object.values(upgrades.versions)) {
      for (const step of steps.filter((candidate) => candidate.kind === 'job')) {
        expect(Object.keys(MAINTENANCE_JOBS)).toContain(step.job);
        const job = MAINTENANCE_JOBS[step.job as keyof typeof MAINTENANCE_JOBS];
        expect(environmentRefusal(job, 'production')).toBeNull();
      }
    }
  });

  it('names tables the data stack declares, read as text and never imported', () => {
    const stack = readFileSync(
      join(REPOSITORY_ROOT, 'memorysmithapp-infra/stacks/data.stack.ts'),
      'utf8',
    );
    for (const base of [
      'mv-knowledge',
      'mv-discovery',
      'mv-audit',
      'mv-portability',
      'mv-access',
    ]) {
      expect(stack).toContain(`tableName: named('${base}')`);
    }
  });

  it('that cleans staging up is refused on production, before anything is read (#276)', () => {
    const cleanup = MAINTENANCE_JOBS['cleanup-staging'];
    expect(environmentRefusal(cleanup, 'production')).toBe(
      'This job runs on staging only, and never on production. Nothing ran.',
    );
    expect(environmentRefusal(cleanup, 'staging')).toBeNull();
    // The jobs that rebuild a projection run wherever they are needed.
    expect(environmentRefusal(MAINTENANCE_JOBS['reproject-links'], 'production')).toBeNull();
    // It comes first, because it is what makes a scan of staging worth running.
    expect(Object.keys(MAINTENANCE_JOBS)[0]).toBe('cleanup-staging');
  });

  it('runs only under the account the environment lives in', () => {
    expect(
      accountRefusal({
        environment: 'production',
        callerAccount: '222222222222',
        environmentAccount: '111111111111',
      }),
    ).toBe(
      'These credentials belong to account 222222222222, and production lives in 111111111111. Nothing ran.',
    );
    expect(
      accountRefusal({
        environment: 'staging',
        callerAccount: '222222222222',
        environmentAccount: '',
      }),
    ).toBe(
      'No account is declared for staging: cdk.json, or AWS_ACCOUNT_ID for an installation. Nothing ran.',
    );
    expect(
      accountRefusal({
        environment: 'production',
        callerAccount: '111111111111',
        environmentAccount: '111111111111',
      }),
    ).toBeNull();
  });
});

describe('the report of a reprojection run (#311)', () => {
  const summary: ReprojectionSummary = {
    mode: 'report',
    notebooks: 3,
    rebuilt: 2,
    gone: 0,
    notes: 40,
    files: 2,
    edgesBefore: 10,
    edgesAfter: 11,
    gained: 1,
    gainedByAlias: 1,
    lost: 0,
    pending: 4,
    changed: [{ subscriptionId: 'sub', notebookId: 'nb1', gained: 1, lost: 0 }],
    lostEdges: [],
    failed: [{ subscriptionId: 'sub', notebookId: 'nb3', error: 'NoSuchVersion' }],
    good: false,
  };

  it('names where the graph changes and which notebook failed, by identifier only', () => {
    const report = summaryLines(summary).join('\n');
    expect(report).toContain('edges gained          1 (1 answered by an alias)');
    expect(report).toContain('sub / nb1  +1 -0');
    expect(report).toContain('NOTEBOOKS THAT FAILED after their retries, the others finished:');
    expect(report).toContain('sub / nb3  NoSuchVersion');
    expect(report).toContain('A report: nothing was written.');
  });

  it('exits 2 when an edge was lost, 1 when a notebook failed or no summary came back', () => {
    expect(runExitCode({ ...summary, failed: [], good: true })).toBe(0);
    expect(runExitCode(summary)).toBe(1);
    expect(runExitCode({ ...summary, failed: [], lost: 1 })).toBe(2);
    expect(runExitCode(null)).toBe(1);
  });

  it('counts what is done while it runs', () => {
    expect(progressLine({ total: 707, succeeded: 300, failed: 1, running: 20 })).toBe(
      '  301/707 notebook(s) done, 20 running',
    );
  });

  it('discards what request_file and the inline transport left open by the function that delivery roles invoke (#469)', () => {
    const job = MAINTENANCE_JOBS['discard-file-requests'];
    expect(job.function).toBe(MAINTENANCE_JOBS['forget-model-versions'].function);
    expect(job.event).toBe('discard-file-requests');
    const found = {
      job: 'discard-file-requests' as const,
      requests: 3,
      inlineUploads: 1,
      subscriptions: 2,
      reservedBytes: 3000,
      discarded: 0,
      failures: [],
    };
    expect(discardLines({ ...found, mode: 'report' })).toContain(
      'Nothing was discarded: this was a report.',
    );
    expect(
      discardExitCode({ ...found, mode: 'apply', discarded: 3, failures: ['U1: denied'] }),
    ).toBe(1);
    expect(discardExitCode({ ...found, mode: 'apply', discarded: 4 })).toBe(0);
  });
});
