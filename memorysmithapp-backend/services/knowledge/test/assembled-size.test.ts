/**
 * The whole an upload in parts assembled becomes a file only at the size the
 * storage was admitted for (RN-PRT-027, RN-SUB-023): one of any other size is
 * not the file that was declared, whatever it hashes to, and nothing of it is
 * copied where a file lives.
 */

import { createHash } from 'node:crypto';
import { CopyObjectCommand, GetObjectCommand, type S3Client } from '@aws-sdk/client-s3';
import { SubscriptionContext, SubscriptionId } from '@memorysmithapp/kernel';
import { describe, expect, it } from 'vitest';
import { S3FileStore } from '../src/adapters/outbound/s3/S3FileStore.js';
import { unwrap } from './fixtures.js';

const SUBSCRIPTION = SubscriptionId.generate().value;
const SUBSCRIPTION_CONTEXT = unwrap(
  SubscriptionContext.fromClaims({
    sub: 'user-owner',
    subscription_id: SUBSCRIPTION,
    subscription_status: 'active',
  }),
);

const KEY = `s/${SUBSCRIPTION}/uploads/01JBQ2X0000000000000000T01/whole`;

function storeHolding(whole: Buffer): { store: S3FileStore; sent: unknown[] } {
  const sent: unknown[] = [];
  const s3 = {
    send: async (command: unknown) => {
      sent.push(command);
      if (command instanceof GetObjectCommand) {
        return {
          Body: (async function* () {
            yield whole;
          })(),
        };
      }
      if (command instanceof CopyObjectCommand) return { VersionId: 'v-file' };
      throw new Error('unexpected command');
    },
  } as unknown as S3Client;
  return { store: new S3FileStore(SUBSCRIPTION_CONTEXT, s3, 'content-bucket'), sent };
}

const sha = (bytes: Uint8Array): string => createHash('sha256').update(bytes).digest('hex');

describe('the adoption of an assembled whole', () => {
  it('keeps nothing when the whole is not the size declared, even when it hashes right', async () => {
    const whole = Buffer.alloc(9000, 7);
    const { store, sent } = storeHolding(whole);

    const adopted = await store.adoptAssembled({
      key: KEY,
      versionId: 'v-1',
      mimeType: 'image/png',
      sha256: sha(whole),
      bytes: 1500,
    });

    expect(adopted).toBe('size-mismatch');
    expect(sent.some((command) => command instanceof CopyObjectCommand)).toBe(false);
  });

  it('becomes a file of exactly the size declared when the size and the hash agree', async () => {
    const whole = Buffer.alloc(1500, 7);
    const { store } = storeHolding(whole);

    const adopted = await store.adoptAssembled({
      key: KEY,
      versionId: 'v-1',
      mimeType: 'image/png',
      sha256: sha(whole),
      bytes: 1500,
    });

    expect(typeof adopted === 'object' && adopted?.bytes).toBe(1500);
  });
});
