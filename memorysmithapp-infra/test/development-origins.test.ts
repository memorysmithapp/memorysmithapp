/**
 * The development server talks only to the project's own staging, so only
 * that staging names it as a callback, a logout address or a CORS origin
 * (#693).
 */

import { Template } from 'aws-cdk-lib/assertions';
import { describe, expect, it } from 'vitest';
import { developmentOrigins } from '../config/environments.js';
import { appFor, stacksOf } from './stacks.js';

const LOCAL = 'localhost:5173';

function templatesOf(name: 'production' | 'staging', installation: string | null = null): string {
  const app = appFor(name, name === 'production' ? { alarmEmail: 'ops@example.com' } : {});
  return JSON.stringify(
    stacksOf(app, { installation }).all.map((stack) => Template.fromStack(stack).toJSON()),
  );
}

describe('the origins of the development server', () => {
  it('are accepted by the staging of the project alone', () => {
    expect(developmentOrigins({ name: 'staging', installation: null })).toEqual([
      'http://localhost:5173',
    ]);
    expect(developmentOrigins({ name: 'production', installation: null })).toEqual([]);
    expect(developmentOrigins({ name: 'staging', installation: 'acme' })).toEqual([]);
  });

  it('are named nowhere in what production deploys, and still in staging', () => {
    expect(templatesOf('production')).not.toContain(LOCAL);
    expect(templatesOf('staging', 'acme')).not.toContain(LOCAL);
    const staging = templatesOf('staging');
    expect(staging).toContain(`http://${LOCAL}/auth/callback`);
    expect(staging.split(LOCAL).length - 1).toBeGreaterThanOrEqual(4);
  });
});
