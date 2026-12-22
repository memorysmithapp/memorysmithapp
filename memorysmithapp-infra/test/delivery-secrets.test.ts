/**
 * The secrets of an installation, carried from its variables into Secrets
 * Manager by `deliver` (#395): written once per value, so the version the
 * template pins moves only when the value does.
 */

import {
  CreateSecretCommand,
  GetSecretValueCommand,
  PutSecretValueCommand,
} from '@aws-sdk/client-secrets-manager';
import { describe, expect, it } from 'vitest';
import { GetParameterCommand, PutParameterCommand } from '@aws-sdk/client-ssm';
import { ensureEdgeSecret, ensureSecret } from '../commands/lib/delivery-secrets.js';

function secretsManager(initial?: { value: string; version: string }) {
  let stored = initial ?? null;
  const sent: string[] = [];
  let next = 1;
  const client = {
    send: async (command: unknown) => {
      sent.push((command as object).constructor.name);
      if (command instanceof GetSecretValueCommand) {
        if (!stored) throw Object.assign(new Error('none'), { name: 'ResourceNotFoundException' });
        return { SecretString: stored.value, VersionId: stored.version };
      }
      if (command instanceof PutSecretValueCommand || command instanceof CreateSecretCommand) {
        stored = { value: String(command.input.SecretString), version: `v${++next}` };
        return { VersionId: stored.version };
      }
      throw new Error('unexpected command');
    },
  };
  return { client, sent, stored: () => stored };
}

describe('a secret of the delivery', () => {
  it('is created the first time, and its version handed back', async () => {
    const manager = secretsManager();
    expect(await ensureSecret(manager.client as never, 'idp', 's3cret')).toBe('v2');
    expect(manager.sent).toEqual(['GetSecretValueCommand', 'CreateSecretCommand']);
  });

  it('keeps its version when the delivery brings the same value', async () => {
    const manager = secretsManager({ value: 's3cret', version: 'v1' });
    expect(await ensureSecret(manager.client as never, 'idp', 's3cret')).toBe('v1');
    expect(manager.sent).toEqual(['GetSecretValueCommand']);
  });

  it('takes a new version when the value changes', async () => {
    const manager = secretsManager({ value: 'old', version: 'v1' });
    expect(await ensureSecret(manager.client as never, 'idp', 'new')).toBe('v2');
    expect(manager.stored()?.value).toBe('new');
  });

  it('stands on what an earlier delivery wrote when the variable is not set, and says when there is none', async () => {
    expect(
      await ensureSecret(secretsManager({ value: 'x', version: 'v1' }).client as never, 'idp', ''),
    ).toBe('v1');
    expect(await ensureSecret(secretsManager().client as never, 'idp', undefined)).toBeNull();
  });
});

describe('the edge secret (#709)', () => {
  function parameterStore(existing: boolean, raceLost = false) {
    const written: Array<Record<string, unknown>> = [];
    const client = {
      send: async (command: unknown) => {
        if (command instanceof GetParameterCommand) {
          if (!existing) throw Object.assign(new Error('none'), { name: 'ParameterNotFound' });
          return { Parameter: { Value: 'kept' } };
        }
        if (command instanceof PutParameterCommand) {
          if (raceLost) throw Object.assign(new Error('taken'), { name: 'ParameterAlreadyExists' });
          written.push(command.input as unknown as Record<string, unknown>);
          return {};
        }
        throw new Error('unexpected command');
      },
    };
    return { client, written };
  }

  it('writes a random value once, as a String that is never overwritten', async () => {
    const { client, written } = parameterStore(false);
    await expect(
      ensureEdgeSecret(client, 'memorysmith-edge-secret-staging', { 'app:project': 'memorysmith' }),
    ).resolves.toBe('written');
    expect(written).toHaveLength(1);
    expect(written[0]).toMatchObject({
      Name: 'memorysmith-edge-secret-staging',
      Type: 'String',
      Overwrite: false,
      Tags: [{ Key: 'app:project', Value: 'memorysmith' }],
    });
    expect(String(written[0]?.['Value'])).toMatch(/^[A-Za-z0-9_-]{43}$/);
  });

  it('keeps the value an earlier delivery wrote', async () => {
    const { client, written } = parameterStore(true);
    await expect(ensureEdgeSecret(client, 'memorysmith-edge-secret-staging')).resolves.toBe('kept');
    expect(written).toHaveLength(0);
  });

  it('takes the value another delivery wrote first', async () => {
    const { client } = parameterStore(false, true);
    await expect(ensureEdgeSecret(client, 'memorysmith-edge-secret-staging')).resolves.toBe(
      'written',
    );
  });
});
