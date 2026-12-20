/**
 * The environments a tool reaches: read from `cdk.json`, and named the way the
 * infrastructure names its stacks. The same ids are pinned by the teardown
 * test of the infrastructure, so the two sides agree without importing each
 * other.
 */

import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  declaredAccounts,
  declaredEnvironment,
  editionOf,
  physicalNameOf,
  stackIdOf,
} from '../commands/lib/environments.js';
import { REPOSITORY_ROOT } from '../commands/lib/repository.js';

describe('an environment a tool reaches', () => {
  it('is the one cdk.json declares', () => {
    expect(declaredEnvironment('staging')?.hostedZoneName).toBe('stg.memorysmith.app');
    expect(declaredEnvironment('nowhere')).toBeUndefined();
  });

  it('names each account cdk.json declares by its environment, and an installation by the one named (#704)', () => {
    const accounts = declaredAccounts('production');
    for (const name of ['production', 'staging']) {
      expect(accounts.get(declaredEnvironment(name)!.account!)).toBe(name);
    }
    vi.stubEnv('INSTALLATION', 'acme');
    vi.stubEnv('AWS_ACCOUNT_ID', '000000000000');
    expect([...declaredAccounts('nowhere')]).toEqual([['000000000000', 'nowhere']]);
  });

  it('names its stacks as the infrastructure does', () => {
    expect(stackIdOf('staging', 'FrontendRelease')).toBe('MemorysmithStagingFrontendRelease');
    expect(stackIdOf('production', 'Identity')).toBe('MemorysmithProductionIdentity');
  });

  it('names its resources as the infrastructure does, joining the name of an installation (#668)', () => {
    expect(physicalNameOf('production', 'mv-knowledge')).toBe('mv-knowledge-production');
    vi.stubEnv('INSTALLATION', 'acme');
    expect(physicalNameOf('staging', 'mv-reproject-links')).toBe('mv-reproject-links-acme-staging');
    expect(
      readFileSync(join(REPOSITORY_ROOT, 'memorysmithapp-infra/installation/index.ts'), 'utf8'),
    ).toContain('`${base}-${environment.installation}-${environment.name}`');
  });

  it('runs the open edition in the project environments, and in an installation only when it declares it (#705)', () => {
    expect(editionOf('production')).toBe('open');
    vi.stubEnv('INSTALLATION', 'acme');
    expect(editionOf('nowhere')).toBe('enterprise');
    vi.stubEnv('EDITION', 'open');
    expect(editionOf('nowhere')).toBe('open');
    vi.stubEnv('EDITION', 'enterprise');
    expect(editionOf('nowhere')).toBe('enterprise');
  });
});

afterEach(() => {
  vi.unstubAllEnvs();
});
