/**
 * Entrypoint of the upload into the free subscription (#705). Run it with
 * `pnpm tools data import-free --file <archive.notebook>`.
 *
 * The free subscription is read by every person of an open installation who
 * holds none of their own, and written by nobody but the platform: its
 * notebooks are the samples the platform administrator publishes. The
 * administrator's session reaches no content (INV-12), so the notebook does
 * not go through the API: this job imports the archive with the product's own
 * import, under the credentials of the account of the environment, into the
 * free subscription and under the authorship of the platform (INV-07), which
 * holds it and so writes as its owner.
 *
 * Without --apply it reads the archive and says what it would write, and
 * writes nothing. With it the archive is put where an upload of an import
 * lands, under the free subscription (INV-01), and imported as a person's
 * would be: the quota, the limits, the events and the trail are the ones of
 * any other write.
 */

import { readFileSync } from 'node:fs';
import { basename } from 'node:path';
import { DynamoDBClient } from '@aws-sdk/client-dynamodb';
import { DynamoDBDocumentClient, GetCommand } from '@aws-sdk/lib-dynamodb';
import { PutObjectCommand, S3Client } from '@aws-sdk/client-s3';
import {
  Authorship,
  FREE_SUBSCRIPTION_ID,
  PLATFORM_USER_ID,
  SubscriptionContext,
  UserId,
} from '@memorysmithapp/kernel';
import { freshUploadKey, ImportNotebook } from '@memorysmithapp/svc-portability/application/import';
import { S3UploadStore, UPLOAD_LIFECYCLE_TAG } from '@memorysmithapp/svc-portability/adapters/s3';
import {
  bufferSource,
  dataStartOf,
  entryBytes,
  rangeChunks,
  directoryEntries,
  type ZipDirectoryEntry,
} from '@memorysmithapp/svc-portability/adapters/zip';
import { DynamoAuditTrail } from '@memorysmithapp/svc-audit/adapters/trail';
import { parseNotebookDocument, type Infrastructure } from './composition-root.js';
import { notebookWriterFor } from './importer.js';
import { ImportedTrailWriter } from './trail-writer.js';

function required(name: string): string {
  const value = process.env[name];
  if (!value) throw new Error(`Missing required environment variable: ${name}`);
  return value;
}

function option(argv: readonly string[], name: string): string | null {
  const at = argv.indexOf(name);
  return at >= 0 ? (argv[at + 1] ?? null) : null;
}

/**
 * What the archive holds, read from the file before anything is written, a
 * piece of its document at a time, as an import reads it (#728).
 */
async function describe(archive: Buffer): Promise<string> {
  const source = bufferSource(archive);
  let entry: ZipDirectoryEntry | undefined;
  for await (const found of directoryEntries(source)) {
    if (!found.name.endsWith('.json')) continue;
    entry = found;
    break;
  }
  if (!entry) throw new Error('That archive carries no notebook document.');
  const start = await dataStartOf(source, entry);
  const counted = { name: '', folders: 0, notes: 0, files: 0, history: false };
  for await (const piece of parseNotebookDocument.read(
    entryBytes(rangeChunks(source, start, entry.compressedSize), entry),
    new Set(['notebook', 'folder', 'note', 'file', 'historyEntry'] as const),
  )) {
    if (piece.kind === 'notebook') counted.name = piece.value.name;
    if (piece.kind === 'folder') counted.folders += 1;
    if (piece.kind === 'note') counted.notes += 1;
    if (piece.kind === 'file') counted.files += 1;
    if (piece.kind === 'historyEntry') counted.history = true;
  }
  return (
    `"${counted.name}": ${counted.folders} folder(s), ` +
    `${counted.notes} note(s), ${counted.files} file(s)` +
    `${counted.history ? ', with its history' : ''}`
  );
}

export async function main(argv: readonly string[]): Promise<number> {
  const write = argv.includes('--apply');
  const file = option(argv, '--file');
  if (!file) {
    console.error('Name the archive to upload: --file <archive.notebook>. Nothing was written.');
    return 1;
  }
  const name = option(argv, '--name');

  const db = DynamoDBDocumentClient.from(new DynamoDBClient({}), {
    marshallOptions: { removeUndefinedValues: true },
  });
  const infra: Infrastructure = {
    db,
    s3: new S3Client({}),
    knowledgeTable: required('KNOWLEDGE_TABLE'),
    accessTable: required('ACCESS_TABLE'),
    auditTable: required('AUDIT_TABLE'),
    discoveryTable: required('DISCOVERY_TABLE'),
    portabilityTable: required('PORTABILITY_TABLE'),
    contentBucket: required('CONTENT_BUCKET'),
  };

  const meta = await db.send(
    new GetCommand({
      TableName: infra.accessTable,
      Key: { PK: `S#${FREE_SUBSCRIPTION_ID}`, SK: 'META' },
    }),
  );
  if (meta.Item?.['type'] !== 'free') {
    console.error(
      'This installation has no free subscription yet: `pnpm tools free` creates it. Nothing was written.',
    );
    return 1;
  }

  const archive = readFileSync(file);
  let described: string;
  try {
    described = await describe(archive);
  } catch (error) {
    console.error(`${basename(file)} is not an archive this build imports: ${String(error)}`);
    return 1;
  }
  console.log(`${basename(file)} holds ${described}.`);
  if (!write) {
    console.log('Nothing was written: --apply imports it into the free subscription.');
    return 0;
  }

  const context = SubscriptionContext.fromClaims({
    sub: PLATFORM_USER_ID,
    subscription_id: FREE_SUBSCRIPTION_ID,
    subscription_status: 'active',
  });
  const platform = UserId.create(PLATFORM_USER_ID);
  if (!context.ok || !platform.ok) throw new Error('unreachable: the platform is a valid user');

  // Where an upload of an import lands, worn as one, so it expires like one
  // if the import never discards it (RN-PRT-014).
  const uploadKey = freshUploadKey(FREE_SUBSCRIPTION_ID);
  await infra.s3.send(
    new PutObjectCommand({
      Bucket: infra.contentBucket,
      Key: uploadKey,
      Body: archive,
      ContentType: 'application/zip',
      Tagging: `${UPLOAD_LIFECYCLE_TAG.key}=${UPLOAD_LIFECYCLE_TAG.value}`,
    }),
  );

  const importer = new ImportNotebook(
    new S3UploadStore(infra.s3, infra.contentBucket),
    await notebookWriterFor(infra, context.value),
    parseNotebookDocument,
    FREE_SUBSCRIPTION_ID,
    new ImportedTrailWriter(
      new DynamoAuditTrail(infra.db, infra.auditTable, context.value.subscriptionId),
      FREE_SUBSCRIPTION_ID,
    ),
  );
  const imported = await importer.execute({
    uploadKey,
    name,
    by: Authorship.byHuman(platform.value),
  });
  if (!imported.ok) {
    console.error(`The import was refused: ${imported.error.message}`);
    return 1;
  }
  console.log(
    `Imported as notebook ${imported.value.notebookId}: ${imported.value.folderCount} folder(s), ` +
      `${imported.value.noteCount} note(s), by the platform.`,
  );
  return 0;
}

const invokedDirectly = process.argv[1]?.endsWith('import-free.ts') ?? false;
if (invokedDirectly) {
  main(process.argv.slice(2))
    .then((code) => process.exit(code))
    .catch((error: unknown) => {
      console.error(error instanceof Error ? error.message : error);
      process.exit(1);
    });
}
