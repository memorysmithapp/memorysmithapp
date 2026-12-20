/**
 * An upload in parts, end to end over HTTP (#240, RN-PRT-027, RN-PRT-028,
 * RN-PRT-029, RN-SUB-025).
 *
 * The cases follow what an agent does: it declares the file with the hash of
 * the whole, sends the parts to the addresses the store signed, asks what is
 * missing, and finishes. Every part goes by URL since #468. And what a
 * person sees: the upload in Transfers, as *agent*, reserving its room, gone
 * once it is a file, kept as a notice when its bytes were wrong, and pointed at
 * another notebook when its own became unavailable.
 */

import { createHash } from 'node:crypto';
import { beforeEach, describe, expect, it } from 'vitest';
import {
  fileListSchema,
  finishedUploadSchema,
  subscriptionUsageSchema,
  transferListSchema,
  uploadStatusSchema,
  type UploadStatusDto,
} from '@memorysmithapp/contracts';
import { buildTestApp } from './wiring.js';

type App = ReturnType<typeof buildTestApp>;
let harness: App;

const TOKEN = 'token-owner';

beforeEach(async () => {
  harness = buildTestApp();
  harness.verifier.issue(TOKEN, { sub: 'user-owner', email: 'owner@example.com' });
  const created = await harness.app.request('/access/subscriptions', {
    method: 'POST',
    headers: { authorization: `Bearer ${TOKEN}`, 'content-type': 'application/json' },
    body: JSON.stringify({}),
  });
  const { subscriptionId } = (await created.json()) as { subscriptionId: string };
  harness.verifier.issue('platform-token', {
    sub: 'platform-admin',
    email: 'admin@memorysmith.app',
    groups: ['platform-admin'],
  });
  await harness.app.request(`/access/platform/subscriptions/${subscriptionId}/approve`, {
    method: 'POST',
    headers: { authorization: 'Bearer platform-token', 'content-type': 'application/json' },
    body: JSON.stringify({ status: 'active' }),
  });
  harness.verifier.issue(TOKEN, {
    sub: 'user-owner',
    email: 'owner@example.com',
    subscription_id: subscriptionId,
    subscription_status: 'active',
  });
});

async function call(
  path: string,
  init: { method?: string; body?: unknown } = {},
): Promise<Response> {
  return harness.app.request(path, {
    method: init.method ?? 'GET',
    headers: { authorization: `Bearer ${TOKEN}`, 'content-type': 'application/json' },
    ...(init.body === undefined ? {} : { body: JSON.stringify(init.body) }),
  });
}

async function notebook(name = 'Caderno de fotos'): Promise<string> {
  const created = (await (
    await call('/knowledge/notebooks', {
      method: 'POST',
      body: { name, description: 'Onde as fotos ficam' },
    })
  ).json()) as { notebookId: string };
  return created.notebookId;
}

/** A PNG signature followed by bytes enough to need several parts. */
function picture(size: number): Buffer {
  const bytes = Buffer.alloc(size);
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]).copy(bytes);
  for (let index = 8; index < size; index += 1) bytes[index] = (index * 31) % 251;
  return bytes;
}

const sha = (bytes: Uint8Array): string => createHash('sha256').update(bytes).digest('hex');

async function begin(body: Record<string, unknown>): Promise<Response> {
  return call('/portability/uploads', { method: 'POST', body });
}

const PART = 8 * 1024 * 1024;

/** What a script does with the addresses: a PUT of each part, which the store receives. */
function sendByUrl(status: UploadStatusDto, whole: Buffer, only?: number[]): void {
  const multipartId = /uploadId=([^&]+)/.exec(status.targets[0]?.url ?? '')?.[1] ?? '';
  for (const { part } of status.targets) {
    if (only && !only.includes(part)) continue;
    harness.parts.receivePart(multipartId, part, whole.subarray((part - 1) * PART, part * PART));
  }
}

describe('an upload in parts', () => {
  it('becomes a file once every part arrived and the whole hashes to what was declared', async () => {
    const notebookId = await notebook();
    const whole = picture(5000);

    const started = await begin({
      notebookId,
      name: 'quadro da reunião',
      mimeType: 'image/png',
      purpose: 'A foto do quadro, para a ata',
      size: whole.length,
      sha256: sha(whole),
    });
    expect(started.status).toBe(201);
    const status = uploadStatusSchema.parse(await started.json());
    expect(status.transfer.kind).toBe('agent');
    expect(status.transfer.upload?.partCount).toBe(1);
    expect(status.missing).toEqual([1]);
    expect(status.targets.map((each) => each.part)).toEqual([1]);

    // The room is reserved from the start, as in transit (RN-SUB-025).
    const usage = subscriptionUsageSchema.parse(await (await call('/access/usage')).json());
    expect(usage.byType.transit).toEqual({ count: 1, bytes: 5000 });

    sendByUrl(status, whole);
    const sent = uploadStatusSchema.parse(
      await (await call(`/portability/uploads/${status.transfer.transferId}`)).json(),
    );
    expect(sent.missing).toEqual([]);
    expect(sent.transfer.upload?.received).toEqual([1]);

    const finished = await call(`/portability/uploads/${status.transfer.transferId}/finish`, {
      method: 'POST',
    });
    expect(finished.status).toBe(200);
    const file = finishedUploadSchema.parse(await finished.json());
    expect(file).toMatchObject({ name: 'quadro da reunião', bytes: 5000, notebookId });

    // It is a file of the notebook now, described by what it was for.
    const listed = fileListSchema.parse(
      await (await call(`/knowledge/notebooks/${notebookId}/files`)).json(),
    );
    expect(listed.files.map((each) => [each.name, each.description])).toEqual([
      ['quadro da reunião', 'A foto do quadro, para a ata'],
    ]);

    // Ready means gone: the record leaves Transfers, and the room it reserved
    // is the file's now (RN-PRT-028).
    const transfers = transferListSchema.parse(await (await call('/portability/transfers')).json());
    expect(transfers.transfers).toEqual([]);
    expect(transfers.transitBytes).toBe(0);
  });

  it('names the parts missing when finished early, and ends nothing', async () => {
    const notebookId = await notebook();
    const whole = picture(20 * 1024 * 1024);
    const status = uploadStatusSchema.parse(
      await (
        await begin({
          notebookId,
          name: 'foto',
          mimeType: 'image/png',
          purpose: 'Uma foto',
          size: whole.length,
          sha256: sha(whole),
        })
      ).json(),
    );
    sendByUrl(status, whole, [2]);

    const early = await call(`/portability/uploads/${status.transfer.transferId}/finish`, {
      method: 'POST',
    });
    expect(early.status).toBe(409);
    expect(((await early.json()) as { details: { missing: number[] } }).details.missing).toEqual([
      1, 3,
    ]);
  });

  it('ends as failed, with its reason and without its bytes, when the whole is not what was declared', async () => {
    const notebookId = await notebook();
    const whole = picture(1500);
    const status = uploadStatusSchema.parse(
      await (
        await begin({
          notebookId,
          name: 'foto errada',
          mimeType: 'image/png',
          purpose: 'Uma foto',
          size: whole.length,
          // The hash of other bytes: every part is right, the whole is not.
          sha256: sha(Buffer.from('something else')),
        })
      ).json(),
    );
    sendByUrl(status, whole);

    const finished = await call(`/portability/uploads/${status.transfer.transferId}/finish`, {
      method: 'POST',
    });
    expect(finished.status).toBe(400);

    const transfers = transferListSchema.parse(await (await call('/portability/transfers')).json());
    expect(transfers.transfers).toHaveLength(1);
    expect(transfers.transfers[0]).toMatchObject({ status: 'failed', failure: 'HASH_MISMATCH' });
    expect(transfers.transitBytes).toBe(0);
    const files = fileListSchema.parse(
      await (await call(`/knowledge/notebooks/${notebookId}/files`)).json(),
    );
    expect(files.files).toEqual([]);
    // Nothing of it is left in the store.
    expect([...harness.parts.objects.keys()]).toEqual([]);

    // Deleting the notice is all that is left to do.
    expect(
      (await call(`/portability/transfers/${status.transfer.transferId}`, { method: 'DELETE' }))
        .status,
    ).toBe(204);
  });

  it('ends as failed, keeping nothing, when the whole is larger than the size declared', async () => {
    const notebookId = await notebook();
    const whole = picture(9000);
    const status = uploadStatusSchema.parse(
      await (
        await begin({
          notebookId,
          name: 'foto maior',
          mimeType: 'image/png',
          purpose: 'Uma foto',
          // The room is asked for 1500 bytes, while the hash is of the 9000
          // that are sent.
          size: 1500,
          sha256: sha(whole),
        })
      ).json(),
    );
    expect(new URL(status.targets[0]?.url ?? '').searchParams.get('bytes')).toBe('1500');
    // A store that took a body of any length, as one signed for none did.
    const multipartId = /uploadId=([^&]+)/.exec(status.targets[0]?.url ?? '')?.[1] ?? '';
    harness.parts.receivePart(multipartId, 1, whole);

    const finished = await call(`/portability/uploads/${status.transfer.transferId}/finish`, {
      method: 'POST',
    });
    expect(finished.status).toBe(400);

    const transfers = transferListSchema.parse(await (await call('/portability/transfers')).json());
    expect(transfers.transfers[0]).toMatchObject({ status: 'failed', failure: 'HASH_MISMATCH' });
    expect(transfers.transitBytes).toBe(0);
    const files = fileListSchema.parse(
      await (await call(`/knowledge/notebooks/${notebookId}/files`)).json(),
    );
    expect(files.files).toEqual([]);
    expect([...harness.parts.objects.keys()]).toEqual([]);
    const usage = subscriptionUsageSchema.parse(await (await call('/access/usage')).json());
    expect(usage.byType.files).toEqual({ count: 0, bytes: 0 });
  });

  it('refuses before a byte travels: a type it does not keep, no room, a name the notebook keeps', async () => {
    const notebookId = await notebook();
    const base = {
      notebookId,
      name: 'foto',
      mimeType: 'image/png',
      purpose: 'Uma foto',
      sha256: sha(Buffer.from('x')),
    };
    // No size of its own stands in front of a file (#482): one far above the
    // 100 MB of before starts, when the plan has the room.
    const large = await begin({ ...base, name: 'grande', size: 600 * 1024 * 1024 });
    expect(large.status).toBe(201);
    const { transfer } = uploadStatusSchema.parse(await large.json());
    await call(`/portability/transfers/${transfer.transferId}`, { method: 'DELETE' });
    expect((await begin({ ...base, size: 4096, mimeType: 'text/html' })).status).toBe(400);

    // The room of the plan is what refuses, saying both sizes.
    harness.storage.limitBytes = 1000;
    const refused = await begin({ ...base, size: 4096 });
    expect(refused.status).toBe(413);
    expect(((await refused.json()) as { details?: unknown }).details).toMatchObject({
      reason: 'QUOTA',
      sizeBytes: 4096,
      roomBytes: 1000,
    });
    harness.storage.limitBytes = Number.MAX_SAFE_INTEGER;

    await call(`/knowledge/notebooks/${notebookId}/files`, {
      method: 'POST',
      body: {
        name: 'foto',
        description: '',
        mimeType: 'image/png',
        contentBase64: picture(64).toString('base64'),
      },
    });
    expect((await begin({ ...base, size: 4096 })).status).toBe(409);
  });

  it('refuses before a byte travels a name no file may carry (#624)', async () => {
    const notebookId = await notebook();
    const base = {
      notebookId,
      mimeType: 'image/png',
      purpose: 'Uma foto',
      sha256: sha(Buffer.from('x')),
      size: 4096,
    };
    for (const name of ['foto#1', 'a\nb.png', '\u200b', 'abc\u202egnp.exe']) {
      const refused = await begin({ ...base, name });
      expect(refused.status, JSON.stringify(name)).toBe(400);
    }
    expect((await begin({ ...base, name: 'família \u{1F468}\u200d\u{1F469}' })).status).toBe(201);
  });
});

describe('an upload whose parts travel by URL', () => {
  it('signs an address per missing part, and the store says which arrived', async () => {
    const notebookId = await notebook();
    const whole = picture(20 * 1024 * 1024);

    const status = uploadStatusSchema.parse(
      await (
        await begin({
          notebookId,
          name: 'foto grande',
          mimeType: 'image/png',
          purpose: 'A foto inteira, sem recorte',
          size: whole.length,
          sha256: sha(whole),
        })
      ).json(),
    );
    // 8 MiB a part: three parts, an address for each.
    expect(status.transfer.upload?.partCount).toBe(3);
    expect(status.targets.map((each) => each.part)).toEqual([1, 2, 3]);
    // Each address is signed for the exact length of its part, the last for
    // what the declared size leaves.
    expect(status.targets.map((each) => new URL(each.url).searchParams.get('bytes'))).toEqual([
      String(8 * 1024 * 1024),
      String(8 * 1024 * 1024),
      String(4 * 1024 * 1024),
    ]);

    const multipartId = /uploadId=([^&]+)/.exec(status.targets[0]?.url ?? '')?.[1] ?? '';
    const size = 8 * 1024 * 1024;
    harness.parts.receivePart(multipartId, 1, whole.subarray(0, size));
    harness.parts.receivePart(multipartId, 3, whole.subarray(2 * size));

    const halfway = uploadStatusSchema.parse(
      await (await call(`/portability/uploads/${status.transfer.transferId}`)).json(),
    );
    expect(halfway.missing).toEqual([2]);
    expect(halfway.targets.map((each) => each.part)).toEqual([2]);
    // The row shows how far it got, read from the store.
    const listed = transferListSchema.parse(await (await call('/portability/transfers')).json());
    expect(listed.transfers[0]?.done).toBe(2);
    expect(listed.transfers[0]?.upload?.lastPartAt).not.toBeNull();

    harness.parts.receivePart(multipartId, 2, whole.subarray(size, 2 * size));
    const finished = await call(`/portability/uploads/${status.transfer.transferId}/finish`, {
      method: 'POST',
    });
    expect(finished.status).toBe(200);
    expect(finishedUploadSchema.parse(await finished.json()).bytes).toBe(whole.length);
    expect(harness.parts.openMultiparts).toBe(0);
  });
});

describe('a file above the 100 MB of before (#482)', () => {
  it('is kept whole when the plan has room for it, bounded by nothing else', async () => {
    const notebookId = await notebook('Caderno do arquivo grande');
    const whole = picture(101 * 1024 * 1024);
    const status = uploadStatusSchema.parse(
      await (
        await begin({
          notebookId,
          name: 'video grande',
          mimeType: 'image/png',
          purpose: 'Um arquivo maior que o teto de antes',
          size: whole.length,
          sha256: sha(whole),
        })
      ).json(),
    );
    sendByUrl(status, whole);
    const finished = await call(`/portability/uploads/${status.transfer.transferId}/finish`, {
      method: 'POST',
    });
    expect(finished.status).toBe(200);
    expect(finishedUploadSchema.parse(await finished.json()).bytes).toBe(whole.length);
  });
});

describe('a file above 4 MB, sent in parts (#381)', () => {
  it('comes back whole in a notebook created from a model that holds it', async () => {
    const notebookId = await notebook('Modelo com foto grande');
    const whole = picture(10 * 1024 * 1024);
    const status = uploadStatusSchema.parse(
      await (
        await begin({
          notebookId,
          name: 'foto grande',
          mimeType: 'image/png',
          purpose: 'A foto inteira do modelo',
          size: whole.length,
          sha256: sha(whole),
        })
      ).json(),
    );
    const multipartId = /uploadId=([^&]+)/.exec(status.targets[0]?.url ?? '')?.[1] ?? '';
    const size = 8 * 1024 * 1024;
    harness.parts.receivePart(multipartId, 1, whole.subarray(0, size));
    harness.parts.receivePart(multipartId, 2, whole.subarray(size));
    const finished = await call(`/portability/uploads/${status.transfer.transferId}/finish`, {
      method: 'POST',
    });
    expect(finished.status).toBe(200);

    await call(`/portability/models/${notebookId}`, {
      method: 'PUT',
      body: { objective: 'Um caderno com uma foto grande', parameters: [], basedOn: null },
    });
    const started = await call(`/portability/models/${notebookId}/notebooks`, {
      method: 'POST',
      body: { name: 'Cópia com foto grande', values: {} },
    });
    expect(started.status).toBe(202);

    const notebooks = (await (await call('/knowledge/notebooks')).json()) as Array<{
      notebookId: string;
      name: string;
    }>;
    const copy = notebooks.find((each) => each.name === 'Cópia com foto grande');
    expect(copy).toBeDefined();
    const files = fileListSchema.parse(
      await (await call(`/knowledge/notebooks/${copy!.notebookId}/files`)).json(),
    );
    expect(files.files.map((file) => [file.name, file.bytes])).toEqual([
      ['foto grande', whole.length],
    ]);
  });
});

describe('an upload whose notebook became unavailable', () => {
  it('outlives its notebook, and is pointed at another one to finish there', async () => {
    const first = await notebook('Caderno que vai embora');
    const whole = picture(1200);
    const status = uploadStatusSchema.parse(
      await (
        await begin({
          notebookId: first,
          name: 'foto do quadro',
          mimeType: 'image/png',
          purpose: 'Para a ata',
          size: whole.length,
          sha256: sha(whole),
        })
      ).json(),
    );
    const transferId = status.transfer.transferId;
    sendByUrl(status, whole);

    expect((await call(`/knowledge/notebooks/${first}`, { method: 'DELETE' })).status).toBe(204);

    // Its notebook is gone, and so finishing there is refused; the upload
    // stays open and holds its room.
    const refused = await call(`/portability/uploads/${transferId}/finish`, { method: 'POST' });
    expect(refused.status).toBe(404);
    const kept = transferListSchema.parse(await (await call('/portability/transfers')).json());
    expect(kept.transfers[0]).toMatchObject({
      status: 'running',
      notebookName: 'Caderno que vai embora',
    });
    expect(kept.transitBytes).toBe(1200);

    const second = await notebook('Caderno que ficou');
    const linked = await call(`/portability/uploads/${transferId}/link`, {
      method: 'POST',
      body: { notebookId: second },
    });
    expect(linked.status).toBe(200);

    const finished = await call(`/portability/uploads/${transferId}/finish`, { method: 'POST' });
    expect(finished.status).toBe(200);
    expect(finishedUploadSchema.parse(await finished.json()).notebookId).toBe(second);
  });

  it('is thrown away whole when its row is deleted, room included', async () => {
    const notebookId = await notebook();
    const whole = picture(1500);
    const status = uploadStatusSchema.parse(
      await (
        await begin({
          notebookId,
          name: 'foto',
          mimeType: 'image/png',
          purpose: 'Uma foto',
          size: whole.length,
          sha256: sha(whole),
        })
      ).json(),
    );
    sendByUrl(status, whole);

    expect(
      (await call(`/portability/transfers/${status.transfer.transferId}`, { method: 'DELETE' }))
        .status,
    ).toBe(204);
    const after = transferListSchema.parse(await (await call('/portability/transfers')).json());
    expect(after.transfers).toEqual([]);
    expect(after.transitBytes).toBe(0);
    expect([...harness.parts.objects.keys()]).toEqual([]);
  });
});

describe('an upload opened inline before the transport was retired (#468)', () => {
  it('is refused at the finish, saying to discard it and send by URL, and is discarded whole', async () => {
    const notebookId = await notebook();
    const whole = picture(1500);
    const status = uploadStatusSchema.parse(
      await (
        await begin({
          notebookId,
          name: 'foto antiga',
          mimeType: 'image/png',
          purpose: 'Uma foto',
          size: whole.length,
          sha256: sha(whole),
        })
      ).json(),
    );
    const transferId = status.transfer.transferId;
    // What a record written by the inline transport looks like: no multipart
    // upload of the store, its one part kept as an object of its own.
    const record = await harness.transfers.get('user-owner', transferId);
    const partKey = `s/legacy/uploads/${transferId}/part-1`;
    const versionId = await harness.parts.putObject(partKey, whole);
    await harness.transfers.patch('user-owner', transferId, {
      upload: {
        ...record!.upload!,
        transport: 'inline',
        multipartId: null,
        parts: { '1': versionId },
      },
    });

    const refused = await call(`/portability/uploads/${transferId}/finish`, { method: 'POST' });
    expect(refused.status).toBe(409);
    expect(((await refused.json()) as { details?: { reason?: string } }).details?.reason).toBe(
      'INLINE_RETIRED',
    );

    expect((await call(`/portability/transfers/${transferId}`, { method: 'DELETE' })).status).toBe(
      204,
    );
    const after = transferListSchema.parse(await (await call('/portability/transfers')).json());
    expect(after.transfers).toEqual([]);
    expect(after.transitBytes).toBe(0);
  });
});
