/**
 * Portability: a notebook leaves as one open document and comes back as the
 * same notebook.
 *
 * The export is a JOB now (RN-PRT-019): the API records it and a worker builds
 * the archive, so every case here waits for the transfer to end rather than
 * reading a link out of the answer.
 */

import { createHash } from 'node:crypto';
import { eventually } from '../support/eventually.js';
import type { Api } from '../support/api.js';
import { expect, test, unique, unknownId } from './fixtures.js';

interface TransferDto {
  transferId: string;
  kind: 'export' | 'import';
  status: 'running' | 'ready' | 'failed' | 'cancelled';
  notebookId: string | null;
  notebookName: string;
  done: number;
  total: number;
  bytes: number;
  failure: string | null;
}

/** The body of every note of a notebook, in an order that ignores identifiers. */
async function bodiesOf(api: Api, notebookId: string): Promise<string[]> {
  const notes = await api.ok<Array<{ noteId: string }>>(
    'GET',
    `/knowledge/notebooks/${notebookId}/notes`,
  );
  const bodies = await Promise.all(
    notes.map((note) =>
      api.ok<{ content: string }>('GET', `/knowledge/notebooks/${notebookId}/notes/${note.noteId}`),
    ),
  );
  return bodies.map((note) => note.content).sort();
}

/** Starts an export and waits for the worker to finish it. */
async function exported(api: Api, notebookId: string): Promise<TransferDto> {
  const started = await api.ok<TransferDto>('POST', `/portability/notebooks/${notebookId}/export`);
  expect(started.status).toBe('running');
  return eventually(
    'the export to end',
    () => api.ok<TransferDto>('GET', `/portability/transfers/${started.transferId}`),
    (transfer) => transfer.status !== 'running',
  );
}

/**
 * Starts an import and waits for the worker to finish it. An import is a JOB
 * like an export (RN-PRT-018): `apply` records it and answers the transfer,
 * and what it wrote is read off that record when it ends.
 */
async function importedFrom(api: Api, uploadKey: string, name: string): Promise<TransferDto> {
  const started = await api.ok<TransferDto>('POST', '/portability/imports/apply', {
    uploadKey,
    name,
  });
  return eventually(
    'the import to end',
    () => api.ok<TransferDto>('GET', `/portability/transfers/${started.transferId}`),
    (transfer) => transfer.status !== 'running',
  );
}

interface PrintDto {
  printId: string;
  status: 'running' | 'ready' | 'failed';
  url?: string;
  downloadUrl?: string;
  failure?: string;
}

/** Starts a print and waits for the renderer to make its file, or say why it did not. */
async function printed(api: Api, notebookId: string, noteId: string): Promise<PrintDto> {
  return printedAt(api, `/portability/notebooks/${notebookId}/notes/${noteId}/pdf`);
}

/** The same, of whatever the path prints (#746). */
async function printedAt(api: Api, path: string): Promise<PrintDto> {
  const started = await api.ok<PrintDto>('POST', path, { locale: 'pt_BR' });
  expect(started.status).toBe('running');
  return eventually(
    'the print to end',
    () => api.ok<PrintDto>('GET', `/portability/prints/${started.printId}`),
    (print) => print.status !== 'running',
    // A cold renderer unpacks a browser before it opens the page.
    { timeoutMs: 180_000, intervalMs: 2_000 },
  );
}

test.describe('a note as a PDF made by the server', () => {
  test('[route:POST /portability/notebooks/:v/notes/:n/pdf] [route:GET /portability/prints/:p] prints a note as the person who asked and answers the file on the files host, named after the note (#263)', async ({
    owner,
    notebook,
    state,
  }) => {
    test.setTimeout(240_000);
    const { noteId } = await owner.ok<{ noteId: string }>(
      'POST',
      `/knowledge/notebooks/${notebook.notebookId}/notes`,
      {
        folderId: notebook.folderId,
        content: '---\nname: Ata de reunião\nstatus: draft\n---\n\nWhat was decided.\n',
      },
    );
    // How it is laid is the notebook's style (#493): its properties on a page
    // at the end, the page sideways; given back as it was found.
    const style = `/knowledge/notebooks/${notebook.notebookId}/style`;
    await owner.ok('PATCH', style, {
      properties: { print: { place: 'end' } },
      orientation: 'landscape',
    });
    const print = await printed(owner, notebook.notebookId, noteId).finally(() =>
      owner.ok('PATCH', style, {
        properties: {},
        orientation: 'portrait',
      }),
    );
    expect(print.failure ?? null).toBeNull();
    expect(print.status).toBe('ready');

    const link = new URL(print.downloadUrl ?? '');
    expect(link.host).toBe(`files.${new URL(state.surfaces.site).host}`);
    const downloaded = await fetch(link);
    expect(downloaded.status).toBe(200);
    expect(downloaded.headers.get('content-type')).toBe('application/pdf');
    expect(downloaded.headers.get('content-disposition')).toMatch(
      /^attachment; filename="Ata de reuniao\.pdf"; filename\*=UTF-8''Ata%20de%20reuni%C3%A3o\.pdf$/,
    );
    // The link the tab of Generate PDF turns into: the browser shows the file
    // and saves it under the note's name (#522).
    // A link signed for GET answers nothing else, so one byte of it is read.
    const shown = await fetch(new URL(print.url ?? ''), { headers: { range: 'bytes=0-0' } });
    expect(shown.status).toBe(206);
    expect(shown.headers.get('content-disposition')).toMatch(
      /^inline; filename="Ata de reuniao\.pdf"; filename\*=UTF-8''Ata%20de%20reuni%C3%A3o\.pdf$/,
    );
    const pdf = Buffer.from(await downloaded.arrayBuffer());
    expect(pdf.subarray(0, 5).toString('latin1')).toBe('%PDF-');
    // The note, and a page of its own for its properties at the end, laid
    // sideways as its notebook's style says.
    const text = pdf.toString('latin1');
    const box = /\/MediaBox\s*\[\s*0 0 ([\d.]+) ([\d.]+)\s*\]/.exec(text);
    expect(Number(box?.[1])).toBeGreaterThan(Number(box?.[2]));
    expect((text.match(/\/Type\s*\/Page[^s]/g) ?? []).length).toBe(2);
  });

  test('[route:POST /portability/notebooks/:v/notes/:n/pdf] makes nothing of a note the notebook does not hold, and says why', async ({
    owner,
    notebook,
  }) => {
    test.setTimeout(240_000);
    const print = await printed(owner, notebook.notebookId, unknownId());
    expect(print.status).toBe('failed');
    expect(print.failure).toBe('NOT_FOUND');
    // A notebook the caller cannot read starts nothing at all.
    const refused = await owner.call(
      'POST',
      `/portability/notebooks/${unknownId()}/notes/${notebook.noteId}/pdf`,
      {},
    );
    expect(refused.status).toBe(404);
  });
});

test.describe('a folder or a notebook as a PDF made by the server', () => {
  /** The file of a print that ended well. */
  async function fileOf(print: PrintDto): Promise<Buffer> {
    expect(print.failure ?? null).toBeNull();
    expect(print.status).toBe('ready');
    const downloaded = await fetch(new URL(print.downloadUrl ?? ''));
    expect(downloaded.status).toBe(200);
    expect(downloaded.headers.get('content-type')).toBe('application/pdf');
    return Buffer.from(await downloaded.arrayBuffer());
  }

  test('[route:POST /portability/notebooks/:v/folders/:f/pdf] prints a folder as the person who asked (#746)', async ({
    owner,
    notebook,
  }) => {
    test.setTimeout(240_000);
    const print = await printedAt(
      owner,
      `/portability/notebooks/${notebook.notebookId}/folders/${notebook.folderId}/pdf`,
    );
    expect((await fileOf(print)).subarray(0, 5).toString('latin1')).toBe('%PDF-');
    // A notebook the caller cannot read starts nothing at all.
    const refused = await owner.call(
      'POST',
      `/portability/notebooks/${unknownId()}/folders/${notebook.folderId}/pdf`,
      {},
    );
    expect(refused.status).toBe(404);
  });

  test('[route:POST /portability/notebooks/:v/pdf] prints the whole notebook as the person who asked (#746)', async ({
    owner,
    notebook,
  }) => {
    test.setTimeout(240_000);
    const print = await printedAt(owner, `/portability/notebooks/${notebook.notebookId}/pdf`);
    expect((await fileOf(print)).subarray(0, 5).toString('latin1')).toBe('%PDF-');
    const refused = await owner.call('POST', `/portability/notebooks/${unknownId()}/pdf`, {});
    expect(refused.status).toBe(404);
  });
});

interface PreviewDto {
  previewId: string;
  status: 'running' | 'ready' | 'failed';
  image?: {
    mimeType: string;
    base64: string;
    width: number;
    height: number;
    drawnHeight: number;
    cut: boolean;
  };
  failure?: string;
}

/** Starts a preview and waits for the renderer to draw it, or say why it did not. */
async function previewed(
  api: Api,
  notebookId: string,
  body: Record<string, unknown>,
): Promise<PreviewDto> {
  const started = await api.ok<PreviewDto>(
    'POST',
    `/portability/notebooks/${notebookId}/previews`,
    body,
  );
  expect(started.status).toBe('running');
  return eventually(
    'the preview to end',
    () => api.ok<PreviewDto>('GET', `/portability/previews/${started.previewId}`),
    (preview) => preview.status !== 'running',
    { timeoutMs: 180_000, intervalMs: 2_000 },
  );
}

/** The width and the height a PNG declares in its header. */
function pngSize(bytes: Buffer): { width: number; height: number } {
  expect(bytes.subarray(1, 4).toString('latin1')).toBe('PNG');
  return { width: bytes.readUInt32BE(16), height: bytes.readUInt32BE(20) };
}

test.describe('a note drawn as an image an agent can see', () => {
  test('[route:POST /portability/notebooks/:v/previews] [route:GET /portability/previews/:p] draws a part of a note and a draft at the reading width, and says why it drew nothing (#260)', async ({
    owner,
    notebook,
  }, testInfo) => {
    test.setTimeout(420_000);
    const { noteId } = await owner.ok<{ noteId: string }>(
      'POST',
      `/knowledge/notebooks/${notebook.notebookId}/notes`,
      {
        folderId: notebook.folderId,
        content:
          '---\nname: Limites do plano\n---\n\nIntro.\n\n## Limites\n\n> [!warning] Limites\n> | Plano | Notas |\n> | --- | --- |\n> | Free | 100 |\n\n## Outro\n\nFim.\n',
      },
    );
    const part = await previewed(owner, notebook.notebookId, { noteId, part: '#Limites' });
    expect(part.failure ?? null).toBeNull();
    expect(part.image?.mimeType).toBe('image/png');
    const png = Buffer.from(part.image?.base64 ?? '', 'base64');
    const size = pngSize(png);
    expect(size.width).toBe(760);
    expect(size.height).toBeLessThanOrEqual(1600);
    expect(size).toEqual({ width: part.image?.width, height: part.image?.height });
    await testInfo.attach('part of a note', { body: png, contentType: 'image/png' });

    // A draft taller than the tallest image is cut there, and says so.
    const tall = Array.from({ length: 120 }, (_, n) => `Line ${n + 1} of a long draft.`).join(
      '\n\n',
    );
    const draft = await previewed(owner, notebook.notebookId, {
      content: `---\nname: Rascunho\n---\n\n${tall}\n`,
      folderId: notebook.folderId,
    });
    expect(draft.image).toMatchObject({ width: 760, height: 1600, cut: true });
    expect(draft.image?.drawnHeight).toBeGreaterThan(1600);
    await testInfo.attach('a long draft, cut', {
      body: Buffer.from(draft.image?.base64 ?? '', 'base64'),
      contentType: 'image/png',
    });

    const missing = await previewed(owner, notebook.notebookId, { noteId, part: '#Nenhuma' });
    expect(missing).toMatchObject({ status: 'failed', failure: 'PART_NOT_FOUND' });
    const unknown = await previewed(owner, notebook.notebookId, { noteId: unknownId() });
    expect(unknown).toMatchObject({ status: 'failed', failure: 'NOT_FOUND' });

    // A note and a draft at once is refused before anything is drawn, and a
    // notebook the caller cannot read starts nothing at all.
    const both = await owner.call(
      'POST',
      `/portability/notebooks/${notebook.notebookId}/previews`,
      {
        noteId,
        content: '# x',
      },
    );
    expect(both.status).toBe(400);
    const refused = await owner.call('POST', `/portability/notebooks/${unknownId()}/previews`, {
      noteId,
    });
    expect(refused.status).toBe(404);
  });
});

test.describe('a notebook out and back in', () => {
  test('[route:POST /portability/notebooks/:v/export] [route:GET /portability/transfers/:t] [route:POST /portability/transfers/:t/download] [route:POST /portability/imports] [route:POST /portability/imports/apply] exports a notebook as a job and imports it back as the same notebook', async ({
    owner,
    notebook,
    state,
  }) => {
    await owner.ok('POST', `/knowledge/notebooks/${notebook.notebookId}/notes`, {
      folderId: notebook.folderId,
      content:
        '---\nname: Linked finding\ntags: [portable]\n---\n\nIt links to [[First finding]].\n',
    });

    const transfer = await exported(owner, notebook.notebookId);
    expect(transfer.status).toBe('ready');
    expect(transfer.bytes).toBeGreaterThan(0);
    expect(transfer.done).toBe(transfer.total);

    // The link is minted at the moment of the download and never stored, so a
    // transfer can be downloaded again days later (RN-PRT-019).
    const link = await owner.ok<{ downloadUrl: string }>(
      'POST',
      `/portability/transfers/${transfer.transferId}/download`,
    );
    // Answered on a host of the product, not on the name of the bucket (#255).
    expect(new URL(link.downloadUrl).host).toBe(`files.${new URL(state.surfaces.site).host}`);
    const downloaded = await fetch(link.downloadUrl);
    expect(downloaded.headers.get('content-disposition')).toMatch(/^attachment; filename="/);
    const archive = new Uint8Array(await downloaded.arrayBuffer());
    expect(Buffer.from(archive.subarray(0, 2)).toString('latin1')).toBe('PK');

    const upload = await owner.ok<{ uploadKey: string; uploadUrl: string }>(
      'POST',
      '/portability/imports',
    );
    const put = await fetch(upload.uploadUrl, {
      method: 'PUT',
      headers: { 'content-type': 'application/zip' },
      body: archive,
    });
    expect(put.ok).toBe(true);

    const imported = await importedFrom(owner, upload.uploadKey, unique('Imported'));
    expect(imported.status).toBe('ready');
    expect(imported.done).toBe(transfer.total);
    expect(await bodiesOf(owner, imported.notebookId ?? '')).toEqual(
      await bodiesOf(owner, notebook.notebookId),
    );

    /**
     * An upload is applied once: it is discarded when the import ends,
     * whichever way it ended (RN-PRT-014). Applying it again is accepted as a
     * JOB — the API records it and answers, and nothing is read until the
     * worker runs (RN-PRT-018) — and that job ends refused, naming what it
     * could not find.
     */
    const again = await importedFrom(owner, upload.uploadKey, unique('Twice'));
    expect(again.status).toBe('failed');
    expect(again.failure).toBe('NOT_FOUND');
  });
  test('carries the files of the notebook out and back in, by name', async ({
    owner,
    notebook,
  }) => {
    /**
     * The smallest real PNG there is, kept under a name with NO EXTENSION, so
     * what comes back is proved to travel by its type and never by its name
     * (RN-PRT-025, RN-KNW-113).
     */
    const png =
      'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';
    const name = unique('A picture');
    await owner.ok('POST', `/knowledge/notebooks/${notebook.notebookId}/files`, {
      name,
      description: 'Kept by a functional case',
      mimeType: 'image/png',
      tags: ['portable'],
      path: '/evidence',
      contentBase64: png,
    });
    // And a note that shows it, so what the round trip has to preserve is the
    // reference as much as the bytes.
    await owner.ok('POST', `/knowledge/notebooks/${notebook.notebookId}/notes`, {
      folderId: notebook.folderId,
      content: `---\nname: ${unique('Shows the picture')}\n---\n\n![[${name}]]\n`,
    });

    const transfer = await exported(owner, notebook.notebookId);
    expect(transfer.status).toBe('ready');
    const link = await owner.ok<{ downloadUrl: string }>(
      'POST',
      `/portability/transfers/${transfer.transferId}/download`,
    );
    const archive = new Uint8Array(await (await fetch(link.downloadUrl)).arrayBuffer());

    const upload = await owner.ok<{ uploadKey: string; uploadUrl: string }>(
      'POST',
      '/portability/imports',
    );
    await fetch(upload.uploadUrl, {
      method: 'PUT',
      headers: { 'content-type': 'application/zip' },
      body: archive,
    });
    const imported = await importedFrom(owner, upload.uploadKey, unique('With files'));
    expect(imported.status).toBe('ready');

    const { files } = await owner.ok<{
      files: Array<{ name: string; mimeType: string; path: string; tags: string[]; bytes: number }>;
    }>('GET', `/knowledge/notebooks/${imported.notebookId ?? ''}/files`);
    const brought = files.find((file) => file.name === name);
    expect(brought, 'the file came back under its name').toBeDefined();
    expect(brought?.mimeType).toBe('image/png');
    expect(brought?.path).toBe('/evidence');
    expect(brought?.tags).toEqual(['portable']);
    // The bytes, not a placeholder: an archive whose pictures live somewhere
    // else is not an archive.
    expect(brought?.bytes).toBeGreaterThan(0);
  });

  test('carries the agent profiles of the notebook out and back in, with the Guidance (#586, RN-PRT-095)', async ({
    owner,
    notebook,
  }) => {
    const body = '## Role\n\nA financial auditor of this notebook.';
    await owner.ok('PUT', `/knowledge/notebooks/${notebook.notebookId}/agent-profiles/Smith`, {
      description: 'A financial auditor',
      content: body,
      baseRevision: null,
    });

    const transfer = await exported(owner, notebook.notebookId);
    expect(transfer.status).toBe('ready');
    const link = await owner.ok<{ downloadUrl: string }>(
      'POST',
      `/portability/transfers/${transfer.transferId}/download`,
    );
    const archive = new Uint8Array(await (await fetch(link.downloadUrl)).arrayBuffer());
    const upload = await owner.ok<{ uploadKey: string; uploadUrl: string }>(
      'POST',
      '/portability/imports',
    );
    await fetch(upload.uploadUrl, {
      method: 'PUT',
      headers: { 'content-type': 'application/zip' },
      body: archive,
    });
    const imported = await importedFrom(owner, upload.uploadKey, unique('With profiles'));
    expect(imported.status).toBe('ready');

    const smith = await owner.ok<{ name: string; description: string; content: string }>(
      'GET',
      `/knowledge/notebooks/${imported.notebookId ?? ''}/agent-profiles/smith`,
    );
    expect(smith).toMatchObject({
      name: 'Smith',
      description: 'A financial auditor',
      content: body,
    });
  });
});

test.describe('the transfers of a person', () => {
  test('[route:GET /portability/transfers] [route:DELETE /portability/transfers/:t] keeps an export until it is deleted, and nobody else ever sees it', async ({
    owner,
    other,
    notebook,
  }) => {
    const transfer = await exported(owner, notebook.notebookId);

    const listed = await owner.ok<{ transfers: TransferDto[]; keptBytes: number }>(
      'GET',
      '/portability/transfers',
    );
    expect(listed.transfers.map((each) => each.transferId)).toContain(transfer.transferId);
    // A kept export occupies storage of the subscription (RN-SUB-021).
    expect(listed.keptBytes).toBeGreaterThanOrEqual(transfer.bytes);

    /**
     * Another member of the subscription may see less of that notebook, so a
     * listing must never carry somebody else's transfer, and addressing one
     * directly is a key that does not exist (RN-PRT-020, INV-09).
     */
    const theirs = await other.ok<{ transfers: TransferDto[] }>('GET', '/portability/transfers');
    expect(theirs.transfers.map((each) => each.transferId)).not.toContain(transfer.transferId);
    expect((await other.call('GET', `/portability/transfers/${transfer.transferId}`)).status).toBe(
      404,
    );
    expect(
      (await other.call('DELETE', `/portability/transfers/${transfer.transferId}`)).status,
    ).toBe(404);

    // Deleting destroys the bytes and takes them out of the quota with them.
    expect(
      (await owner.call('DELETE', `/portability/transfers/${transfer.transferId}`)).status,
    ).toBe(204);
    const after = await owner.ok<{ transfers: TransferDto[]; keptBytes: number }>(
      'GET',
      '/portability/transfers',
    );
    expect(after.transfers.map((each) => each.transferId)).not.toContain(transfer.transferId);
    // Measured against what each listing holds, because another case of this
    // account may keep an export between the two: what the listed exports do
    // not account for stays the same, and this one left with its bytes. An
    // export another case makes or deletes in between crosses the measure,
    // which is taken again with an export of its own.
    const beyond = (list: { transfers: TransferDto[]; keptBytes: number }) =>
      list.keptBytes -
      list.transfers
        .filter((each) => each.kind === 'export' && each.status === 'ready')
        .reduce((sum, each) => sum + each.bytes, 0);
    await expect(async () => {
      const measured = await exported(owner, notebook.notebookId);
      const before = await owner.ok<{ transfers: TransferDto[]; keptBytes: number }>(
        'GET',
        '/portability/transfers',
      );
      await owner.ok('DELETE', `/portability/transfers/${measured.transferId}`);
      const left = await owner.ok<{ transfers: TransferDto[]; keptBytes: number }>(
        'GET',
        '/portability/transfers',
      );
      expect(beyond(left)).toBe(beyond(before));
    }).toPass({ timeout: 180_000 });
    expect(
      (await owner.call('POST', `/portability/transfers/${transfer.transferId}/download`)).status,
    ).toBe(404);
  });

  test('survives the deletion of its notebook, and imports it back', async ({
    owner,
    notebook,
  }) => {
    const transfer = await exported(owner, notebook.notebookId);
    expect((await owner.call('DELETE', `/knowledge/notebooks/${notebook.notebookId}`)).status).toBe(
      204,
    );

    // An export is a document and not a part of the notebook, so it stays —
    // and it is the one way back from a deletion by mistake (RN-PRT-020).
    const link = await owner.ok<{ downloadUrl: string }>(
      'POST',
      `/portability/transfers/${transfer.transferId}/download`,
    );
    const archive = new Uint8Array(await (await fetch(link.downloadUrl)).arrayBuffer());
    const upload = await owner.ok<{ uploadKey: string; uploadUrl: string }>(
      'POST',
      '/portability/imports',
    );
    await fetch(upload.uploadUrl, {
      method: 'PUT',
      headers: { 'content-type': 'application/zip' },
      body: archive,
    });
    const imported = await importedFrom(owner, upload.uploadKey, unique('Back from the dead'));
    expect(imported.status).toBe('ready');
    expect(imported.done).toBe(transfer.total);

    await owner.call('DELETE', `/portability/transfers/${transfer.transferId}`);
  });

  /**
   * The way back from a deletion without the archive passing through the
   * device: the kept export is copied to an upload where it is kept, and
   * applied like any upload (#207, RN-PRT-020).
   */
  test('[route:POST /portability/imports/from-export] imports a kept export from where it is kept, and it stays kept', async ({
    owner,
    other,
    notebook,
  }) => {
    const transfer = await exported(owner, notebook.notebookId);
    expect((await owner.call('DELETE', `/knowledge/notebooks/${notebook.notebookId}`)).status).toBe(
      204,
    );

    // Somebody else's export is a key that does not exist (INV-09), and so
    // is one that never existed.
    expect(
      (
        await other.call('POST', '/portability/imports/from-export', {
          transferId: transfer.transferId,
        })
      ).status,
    ).toBe(404);
    expect(
      (await owner.call('POST', '/portability/imports/from-export', { transferId: unknownId() }))
        .status,
    ).toBe(404);

    const upload = await owner.ok<{ uploadKey: string }>(
      'POST',
      '/portability/imports/from-export',
      { transferId: transfer.transferId },
    );
    const imported = await importedFrom(owner, upload.uploadKey, unique('From where it is kept'));
    expect(imported.status).toBe('ready');
    expect(imported.done).toBe(transfer.total);

    // Read and never consumed: the export is still kept, and still ready.
    const kept = await owner.ok<TransferDto>(
      'GET',
      `/portability/transfers/${transfer.transferId}`,
    );
    expect(kept.status).toBe('ready');
    expect(
      (await owner.call('POST', `/portability/transfers/${transfer.transferId}/download`)).status,
    ).toBe(200);

    await owner.call('DELETE', `/portability/transfers/${transfer.transferId}`);
  });

  test('answers not found for a transfer that never existed', async ({ owner }) => {
    expect((await owner.call('GET', `/portability/transfers/${unknownId()}`)).status).toBe(404);
  });

  test('[route:POST /portability/transfers/:t/read] keeps the notice of an export that ended read, on the account (#454)', async ({
    owner,
    other,
    notebook,
  }) => {
    const transfer = await exported(owner, notebook.notebookId);
    expect(
      (await owner.call('POST', `/portability/transfers/${transfer.transferId}/read`)).status,
    ).toBe(204);
    const listed = await owner.ok<{
      transfers: Array<{ transferId: string; noticeRead: boolean }>;
    }>('GET', '/portability/transfers');
    expect(
      listed.transfers.find((each) => each.transferId === transfer.transferId)?.noticeRead,
    ).toBe(true);
    // Nobody else's transfer is theirs to read (INV-09).
    expect(
      (await other.call('POST', `/portability/transfers/${transfer.transferId}/read`)).status,
    ).toBe(404);
  });

  /**
   * Cancelling an import takes the notebook it had started back down whole,
   * which frees its name (RN-PRT-018, RN-PRT-014), and the transfer reads
   * cancelled only once it has (#455). An import of this size ends
   * in a moment, so the case asserts the invariant of whichever branch it
   * lands in: cancelled in time leaves no notebook at all, and already ended
   * leaves the notebook the import wrote.
   */
  test('[route:POST /portability/transfers/:t/cancel] cancels an import, and what it had started goes with it', async ({
    owner,
    notebook,
  }) => {
    const transfer = await exported(owner, notebook.notebookId);
    const link = await owner.ok<{ downloadUrl: string }>(
      'POST',
      `/portability/transfers/${transfer.transferId}/download`,
    );
    const archive = new Uint8Array(await (await fetch(link.downloadUrl)).arrayBuffer());
    const upload = await owner.ok<{ uploadKey: string; uploadUrl: string }>(
      'POST',
      '/portability/imports',
    );
    await fetch(upload.uploadUrl, {
      method: 'PUT',
      headers: { 'content-type': 'application/zip' },
      body: archive,
    });

    const name = unique('Cancelled');
    const started = await owner.ok<{ transferId: string }>('POST', '/portability/imports/apply', {
      uploadKey: upload.uploadKey,
      name,
    });
    const cancelled = await owner.call<{ status: string; cancelling: boolean }>(
      'POST',
      `/portability/transfers/${started.transferId}/cancel`,
    );
    expect([200, 409]).toContain(cancelled.status);
    // A cancel asks; the import reads cancelled once its notebook is down (#455).
    if (cancelled.status === 200) {
      expect(cancelled.body).toMatchObject({ status: 'running', cancelling: true });
    }

    const ended = await eventually(
      'the import to end',
      () =>
        owner.ok<{ status: string; notebookId: string | null }>(
          'GET',
          `/portability/transfers/${started.transferId}`,
        ),
      (each) => each.status !== 'running',
    );
    /**
     * The listing is answered from an index, which settles a moment after the
     * write: a notebook taken down by a cancel can still be in it. What the
     * case asks is what the transfer ended as, so it waits for the listing to
     * agree with that rather than reading it once.
     */
    const written = await eventually(
      'the listing to settle',
      async () => {
        const notebooks = await owner.ok<Array<{ name: string; notebookId: string }>>(
          'GET',
          '/knowledge/notebooks',
        );
        return notebooks.filter((each) => each.name === name);
      },
      (found) => (ended.status === 'cancelled' ? found.length === 0 : found.length === 1),
    );

    if (ended.status === 'cancelled') {
      // Nothing was kept, and the name is free at once (RN-KNW-033).
      expect(written).toEqual([]);
      const twin = await owner.call<{ notebookId: string }>('POST', '/knowledge/notebooks', {
        name,
        description: 'The name is free again.',
      });
      expect(twin.status).toBe(201);
      await owner.call('DELETE', `/knowledge/notebooks/${twin.body.notebookId}`);
    } else {
      expect(ended.status).toBe('ready');
      expect(written).toHaveLength(1);
      await owner.call('DELETE', `/knowledge/notebooks/${written[0]?.notebookId}`);
    }

    await owner.call('DELETE', `/portability/transfers/${transfer.transferId}`);
  });
});

/**
 * A file kept whole, sent in parts (#240, RN-PRT-027). The case that matters
 * most is the first: a plain PUT to the address the product signed, which is
 * what an agent's script does, and which the SDK's default checksum would
 * have made the store refuse.
 */
test.describe('a file sent in parts', () => {
  const sha = (bytes: Uint8Array): string => createHash('sha256').update(bytes).digest('hex');

  /** A PNG signature followed by bytes enough to need more than one part. */
  function picture(size: number): Buffer {
    const bytes = Buffer.alloc(size);
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]).copy(bytes);
    for (let index = 8; index < size; index += 1) bytes[index] = (index * 31) % 251;
    return bytes;
  }

  interface Status {
    transfer: TransferDto & { fileName: string | null; upload?: { received: number[] } };
    missing: number[];
    targets: Array<{ part: number; url: string }>;
  }

  test('[route:POST /portability/uploads] [route:GET /portability/uploads/:t] [route:POST /portability/uploads/:t/finish] keeps a file whose parts were PUT to their addresses, byte for byte', async ({
    owner,
    notebook,
  }) => {
    const whole = picture(9 * 1024 * 1024);
    const name = unique('whole picture');
    const started = await owner.ok<Status>('POST', '/portability/uploads', {
      notebookId: notebook.notebookId,
      name,
      mimeType: 'image/png',
      purpose: 'A picture kept whole by a functional case',
      size: whole.length,
      sha256: sha(whole),
    });
    expect(started.transfer.kind).toBe('agent');
    expect(started.targets.map((each) => each.part)).toEqual([1, 2]);

    const partSize = 8 * 1024 * 1024;
    for (const target of started.targets) {
      const put = await fetch(target.url, {
        method: 'PUT',
        body: whole.subarray((target.part - 1) * partSize, target.part * partSize),
      });
      expect(put.status, await put.text()).toBe(200);
    }
    const status = await owner.ok<Status>(
      'GET',
      `/portability/uploads/${started.transfer.transferId}`,
    );
    expect(status.missing).toEqual([]);

    const kept = await owner.ok<{ fileId: string; name: string; bytes: number }>(
      'POST',
      `/portability/uploads/${started.transfer.transferId}/finish`,
    );
    expect(kept).toMatchObject({ name, bytes: whole.length });

    // What the notebook serves is what was sent, byte for byte.
    const link = await owner.ok<{ downloadUrl: string }>(
      'GET',
      `/knowledge/notebooks/${notebook.notebookId}/files/${kept.fileId}/link`,
    );
    const served = new Uint8Array(await (await fetch(link.downloadUrl)).arrayBuffer());
    expect(sha(served)).toBe(sha(whole));

    // Ready means gone from Transfers: the file is what it was for (RN-PRT-028).
    const listed = await owner.ok<{ transfers: TransferDto[] }>('GET', '/portability/transfers');
    expect(listed.transfers.map((each) => each.transferId)).not.toContain(
      started.transfer.transferId,
    );
  });

  /** What a script does with the addresses: a PUT of the bytes of each part. */
  async function putParts(started: Status, whole: Buffer): Promise<void> {
    const partSize = 8 * 1024 * 1024;
    for (const target of started.targets) {
      const put = await fetch(target.url, {
        method: 'PUT',
        body: whole.subarray((target.part - 1) * partSize, target.part * partSize),
      });
      expect(put.status, await put.text()).toBe(200);
    }
  }

  test('[route:GET /portability/uploads] lists an open upload, with the hash it is found again by, only to whoever started it', async ({
    owner,
    other,
    notebook,
  }) => {
    const whole = picture(3000);
    const started = await owner.ok<Status>('POST', '/portability/uploads', {
      notebookId: notebook.notebookId,
      name: unique('open picture'),
      mimeType: 'image/png',
      purpose: 'A picture left open by a functional case',
      size: whole.length,
      sha256: sha(whole),
    });
    const id = started.transfer.transferId;

    const open = await owner.ok<{ transfers: Array<{ transferId: string }> }>(
      'GET',
      `/portability/uploads?notebookId=${notebook.notebookId}`,
    );
    expect(open.transfers.map((each) => each.transferId)).toContain(id);
    expect((await other.call('GET', `/portability/uploads/${id}`)).status).toBe(404);

    await putParts(started, whole);
    const kept = await owner.ok<{ bytes: number }>('POST', `/portability/uploads/${id}/finish`);
    expect(kept.bytes).toBe(whole.length);
  });

  test('[route:POST /portability/uploads/:t/link] outlives its notebook, and finishes in the one it is linked to', async ({
    owner,
    notebook,
  }) => {
    const whole = picture(1500);
    const started = await owner.ok<Status>('POST', '/portability/uploads', {
      notebookId: notebook.notebookId,
      name: unique('orphan picture'),
      mimeType: 'image/png',
      purpose: 'A picture whose notebook goes away',
      size: whole.length,
      sha256: sha(whole),
    });
    const id = started.transfer.transferId;
    await putParts(started, whole);
    expect((await owner.call('DELETE', `/knowledge/notebooks/${notebook.notebookId}`)).status).toBe(
      204,
    );
    expect((await owner.call('POST', `/portability/uploads/${id}/finish`)).status).toBe(404);

    const other = await owner.ok<{ notebookId: string }>('POST', '/knowledge/notebooks', {
      name: unique('Where it lands'),
      description: 'The notebook an upload is linked to.',
    });
    await owner.ok('POST', `/portability/uploads/${id}/link`, { notebookId: other.notebookId });
    const kept = await owner.ok<{ notebookId: string }>(
      'POST',
      `/portability/uploads/${id}/finish`,
    );
    expect(kept.notebookId).toBe(other.notebookId);
    await owner.call('DELETE', `/knowledge/notebooks/${other.notebookId}`);
  });
});
