/**
 * The address of a part (#240, #241). Two things are asserted about what the
 * store signs, because each one was found broken on the real store: the SDK's
 * default checksum must not be in it — a plain PUT of the real bytes would be
 * refused — and it is answered on the host of the product while signing the
 * bucket's own, which is what the distribution forwards to. And the length of
 * the part is signed with it, so S3 takes no body of another length; the join
 * reads back the size of the whole, which the finish holds to the declared one.
 */

import {
  CompleteMultipartUploadCommand,
  HeadObjectCommand,
  ListPartsCommand,
  S3Client,
} from '@aws-sdk/client-s3';
import { describe, expect, it } from 'vitest';
import { S3PartStore } from '../src/adapters/s3.js';

const credentials = { accessKeyId: 'AKIAEXAMPLE', secretAccessKey: 'secret' };
const s3 = new S3Client({ region: 'us-east-1', credentials });
const signer = new S3Client({
  region: 'us-east-1',
  credentials,
  requestChecksumCalculation: 'WHEN_REQUIRED',
});

describe('the address of a part', () => {
  it('is answered on the uploads host, with the path and the signature of the bucket', async () => {
    const store = new S3PartStore(
      s3,
      signer,
      'content-bucket',
      'https://uploads.stg.memorysmith.app',
    );
    const url = new URL(
      await store.signPart('s/SUB/uploads/T/whole', 'mp-1', 2, 8 * 1024 * 1024, 3600),
    );

    expect(url.host).toBe('uploads.stg.memorysmith.app');
    expect(url.pathname).toBe('/s/SUB/uploads/T/whole');
    expect(url.searchParams.get('partNumber')).toBe('2');
    expect(url.searchParams.get('uploadId')).toBe('mp-1');
    // Signed for the host S3 will see, which is the bucket's own, and for the
    // exact length of the part.
    expect(url.searchParams.get('X-Amz-SignedHeaders')).toBe('content-length;host');
    expect(url.searchParams.get('X-Amz-Signature')).toMatch(/^[0-9a-f]{64}$/);
  });

  it('carries no checksum a PUT of the real bytes could not satisfy', async () => {
    const store = new S3PartStore(s3, signer, 'content-bucket');
    const url = new URL(await store.signPart('s/SUB/uploads/T/whole', 'mp-1', 1, 1500, 3600));

    expect(url.host).toBe('content-bucket.s3.us-east-1.amazonaws.com');
    expect([...url.searchParams.keys()].some((key) => key.includes('checksum'))).toBe(false);
  });

  it('signs the length of the part, so a body of another length is refused by S3', async () => {
    const store = new S3PartStore(s3, signer, 'content-bucket');
    const signedFor = async (bytes: number) =>
      new URL(await store.signPart('s/SUB/uploads/T/whole', 'mp-1', 1, bytes, 3600)).searchParams;

    const small = await signedFor(1500);
    const large = await signedFor(5 * 1024 * 1024 * 1024);
    expect(small.get('X-Amz-SignedHeaders')?.split(';')).toContain('content-length');
    // Another length is another signature: the one for 1500 bytes is no
    // address for 5 GiB.
    expect(small.get('X-Amz-Signature')).not.toBe(large.get('X-Amz-Signature'));
  });
});

describe('the join of the parts', () => {
  it('answers the revision it wrote and the size S3 reads back for it', async () => {
    const sent: unknown[] = [];
    const fake = {
      send: async (command: unknown) => {
        sent.push(command);
        if (command instanceof ListPartsCommand) {
          return { Parts: [{ PartNumber: 1, ETag: '"e1"' }], IsTruncated: false };
        }
        if (command instanceof CompleteMultipartUploadCommand) return { VersionId: 'v-9' };
        if (command instanceof HeadObjectCommand) return { ContentLength: 6 * 1024 * 1024 * 1024 };
        throw new Error('unexpected command');
      },
    } as unknown as S3Client;
    const store = new S3PartStore(fake, signer, 'content-bucket');

    const joined = await store.completeMultipart('s/SUB/uploads/T/whole', 'mp-1');

    expect(joined).toEqual({ versionId: 'v-9', bytes: 6 * 1024 * 1024 * 1024 });
    const head = sent.find((command) => command instanceof HeadObjectCommand) as HeadObjectCommand;
    expect(head.input).toEqual({
      Bucket: 'content-bucket',
      Key: 's/SUB/uploads/T/whole',
      VersionId: 'v-9',
    });
  });
});
