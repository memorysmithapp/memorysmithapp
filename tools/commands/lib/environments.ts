/**
 * The environments a tool may reach, as the infrastructure declares them.
 *
 * `memorysmithapp-infra/cdk.json` is the metadata of every environment: its
 * account, its region and its zone. A tool reads it as data, the way it reads
 * the outputs of a stack, and never imports the infrastructure that wrote it.
 * An installation of somebody else names the same things in the variables of
 * `memorysmithapp-infra/.env.<name>`, and cdk.json is not read for it (#342).
 */

import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { readText, REPOSITORY_ROOT } from './repository.js';

export interface DeclaredEnvironment {
  readonly account?: string;
  readonly region?: string;
  readonly hostedZoneName?: string;
}

/** The environment `cdk.json` declares under this name, or undefined. */
export function declaredEnvironment(name: string): DeclaredEnvironment | undefined {
  const file = join(REPOSITORY_ROOT, 'memorysmithapp-infra', `.env.${name}`);
  if (existsSync(file)) process.loadEnvFile(file);
  if (process.env['INSTALLATION']?.trim()) {
    const zone = process.env['DOMAIN_NAME']?.trim();
    return {
      ...(process.env['AWS_ACCOUNT_ID'] ? { account: process.env['AWS_ACCOUNT_ID'] } : {}),
      ...(process.env['AWS_REGION'] ? { region: process.env['AWS_REGION'] } : {}),
      ...(zone ? { hostedZoneName: zone } : {}),
    };
  }
  const parsed = JSON.parse(readText('memorysmithapp-infra/cdk.json')) as {
    context: { environments: Record<string, DeclaredEnvironment | undefined> };
  };
  return parsed.context.environments[name];
}

/**
 * The environment each declared account holds, by account id (#704): every
 * environment of `cdk.json`, or for an installation of somebody else the one
 * named, whose account its variables declare. The report of costs names a
 * member account of the organization by it.
 */
export function declaredAccounts(name: string): Map<string, string> {
  const named = declaredEnvironment(name);
  if (process.env['INSTALLATION']?.trim()) {
    return new Map(named?.account ? [[named.account, name]] : []);
  }
  const parsed = JSON.parse(readText('memorysmithapp-infra/cdk.json')) as {
    context: { environments: Record<string, DeclaredEnvironment | undefined> };
  };
  return new Map(
    Object.entries(parsed.context.environments).flatMap(([environment, declared]) =>
      declared?.account ? [[declared.account, environment] as [string, string]] : [],
    ),
  );
}

/**
 * The id of a stack of an environment, the name its outputs are read under. It
 * is the convention of `memorysmithapp-infra/config/environments.ts`, and a
 * test of each side pins it to the same ids.
 */
export function stackIdOf(environment: string, name: string): string {
  const pascal = (text: string): string =>
    text
      .split('-')
      .map((word) => word.charAt(0).toUpperCase() + word.slice(1))
      .join('');
  return `Memorysmith${pascal(process.env['INSTALLATION']?.trim() ?? '')}${pascal(environment)}${name}`;
}

/**
 * The physical name of a resource of an environment, as `physicalName` of
 * `memorysmithapp-infra/installation/` writes it: an installation of somebody
 * else joins its name, so its tables, queues, functions and state machines are
 * its own (#668).
 */
export function physicalNameOf(environment: string, base: string): string {
  const installation = process.env['INSTALLATION']?.trim();
  return installation ? `${base}-${installation}-${environment}` : `${base}-${environment}`;
}

/**
 * The edition an environment runs (#705, #707): what its sign-in admits and
 * how a person is invited. The project's own environments are the open
 * edition; an installation of somebody else is enterprise unless its
 * `memorysmithapp-infra/.env.<name>` declares `EDITION=open`, as the delivery
 * reads it.
 */
export function editionOf(name: string): 'open' | 'enterprise' {
  declaredEnvironment(name);
  if (!process.env['INSTALLATION']?.trim()) return 'open';
  return process.env['EDITION']?.trim() === 'open' ? 'open' : 'enterprise';
}
