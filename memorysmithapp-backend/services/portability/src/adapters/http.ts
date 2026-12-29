/**
 * HTTP surface of svc-portability:
 *
 *   POST   /notebooks/:v/export        ->  starts the job, answers the transfer
 *   GET    /transfers                  ->  the transfers of whoever is asking
 *   GET    /transfers/:t               ->  one of them, with its progress
 *   POST   /transfers/:t/download      ->  a link issued at this moment
 *   DELETE /transfers/:t               ->  destroys the archive and its bytes
 *   POST   /imports                    ->  a short-lived address to upload to
 *   POST   /imports/from-export        ->  an upload made of a kept export
 *   POST   /imports/apply              ->  starts the import, answers the transfer
 *   POST   /transfers/:t/cancel        ->  takes a running import back down
 *   POST   /uploads                    ->  starts an upload in parts (RN-PRT-027)
 *   GET    /uploads                    ->  the open uploads, of one notebook or all
 *   GET    /uploads/:t                 ->  what is missing, with addresses by URL
 *   POST   /uploads/:t/finish          ->  the whole becomes a file, or is refused
 *   POST   /uploads/:t/link            ->  points it at another notebook (RN-PRT-029)
 *   POST   /notebooks/:v/notes/:n/pdf  ->  starts a print, answers it (RN-PRT-031)
 *   POST   /notebooks/:v/folders/:f/pdf -> the same, of a folder (#746)
 *   POST   /notebooks/:v/pdf           ->  the same, of the whole notebook (#746)
 *   GET    /prints/:p                  ->  the print, with a link once its file is made
 *   POST   /notebooks/:v/previews      ->  starts drawing a note or a draft (RN-PRT-032)
 *   GET    /previews/:p                ->  the preview, with its image once it is drawn
 *   GET    /models/:v/contents         ->  a model notebook as it stands (#431)
 *   GET    /models/:v/history          ->  what changed in it, the newest first
 *   POST   /models/:v/notebooks        ->  a notebook created from it, as an import
 *
 * **An export is a job and not a request** (RN-PRT-019). Building the archive
 * means reading every note of the notebook, and the function behind this API
 * stops at 29 seconds: a notebook large enough could not be exported at all.
 * The API records the transfer and hands the work to a worker; what the
 * interface polls is the record.
 *
 * The archive is answered as a LINK and never as a body, and the link is issued
 * at the moment of each download rather than stored: a stored link is one that
 * has expired by the time somebody comes back to it, which is what used to make
 * an export unreachable a quarter of an hour after it was made.
 *
 * Portability holds no notebook, so whether the caller may read it is answered by
 * the context that owns it, exactly as Discovery does (INV-09).
 */

import { Hono, type Context } from 'hono';
import {
  beginUploadRequestSchema,
  createFromModelRequestSchema,
  declareModelRequestSchema,
  publishModelRequestSchema,
  finishedUploadSchema,
  finishingUploadSchema,
  importFromExportRequestSchema,
  importUploadSchema,
  linkUploadRequestSchema,
  previewRequestSchema,
  printRequestSchema,
} from '@memorysmithapp/contracts';
import { archiveNameOf } from '../domain/NotebookDocumentBuilder.js';
import {
  type Authorship,
  DomainError,
  httpStatusFor,
  Instant,
  type Result,
  type SubscriptionContext,
} from '@memorysmithapp/kernel';
import type {
  CancelTransfer,
  MarkTransferRead,
  DeleteTransfer,
  DownloadTransfer,
  GetTransfer,
  ListTransfers,
  StartExport,
  StartImport,
} from '../application/Transfers.js';
import type { ImportSelection } from '../application/ImportNotebook.js';
import type { GetPrint, StartPrint } from '../application/Prints.js';
import type { GetPreview, StartPreview } from '../application/Previews.js';
import type { Transfer } from '../domain/Transfer.js';
import type {
  CreateFromModel,
  DeclareModel,
  GetModel,
  ListModels,
  ModelContents,
  ReadModelHistory,
  ViewModel,
} from '../application/Models.js';
import type { ModelChange } from '../domain/ModelHistory.js';
import type {
  Author,
  CreateFromCatalog,
  PublicationOf,
  PublishModel,
  WithdrawModel,
} from '../application/Catalog.js';
import type { NotebookDocument } from '../domain/NotebookDocumentBuilder.js';
import {
  MODEL_LICENCE,
  type NotebookModel,
  type ParameterDeclaration,
} from '../domain/NotebookModel.js';
import {
  receivedOf,
  type BeginUpload,
  type FileKeeper,
  type RequestFinish,
  type GetUploadStatus,
  type LinkUpload,
  type ListUploads,
  type UploadStatus,
} from '../application/Uploads.js';
import type {
  ImportFromExport,
  PrepareImport,
  NotebookWriter,
} from '../application/ImportNotebook.js';

export interface PortabilityRequest {
  readonly subscription: SubscriptionContext;
  readonly canRead: (notebookId: string) => Promise<boolean>;
  /**
   * Why that note is not drawn for whoever asks, or null when it is: an agent
   * is given no image of an archived note (RN-KNW-121).
   */
  readonly contentRefusal?:
    ((notebookId: string, noteId: string) => Promise<DomainError | null>) | undefined;
  /**
   * Who is importing, or why this session may not write. Every write of an
   * import carries it (INV-07), and a connector whose token was never bound is
   * refused before the first one (RN-AGT-001).
   */
  readonly authorship: Result<Authorship, DomainError>;
  /**
   * What an import writes with. Writing a notebook belongs to the Knowledge
   * context, which this service may not import, so it arrives already built
   * for this request — the same arrangement `canRead` uses to ask a question
   * this service cannot answer either.
   */
  readonly write: NotebookWriter;
  /** What an upload in parts becomes a file with, built the same way (RN-PRT-027). */
  readonly files: FileKeeper;
  /**
   * The token the session was authenticated with, which a print is drawn
   * under (RN-PRT-031): the page the renderer opens reads as the person who
   * asked, and nothing more.
   */
  readonly accessToken: string;
  /**
   * Whether the caller owns the subscription, which declaring a model asks
   * (#353).
   */
  readonly isOwner: boolean;
  /**
   * Who is publishing, as the catalog shows them: the display name of the
   * account, never its e-mail, and the e-mail a withdrawal is told to (#360).
   */
  readonly author: () => Promise<Author>;
}

export interface PortabilityUseCases {
  readonly startExport: (request: PortabilityRequest) => StartExport;
  readonly listTransfers: (request: PortabilityRequest) => ListTransfers;
  readonly getTransfer: (request: PortabilityRequest) => GetTransfer;
  readonly downloadTransfer: (request: PortabilityRequest) => DownloadTransfer;
  readonly deleteTransfer: (request: PortabilityRequest) => DeleteTransfer;
  readonly cancelTransfer: (request: PortabilityRequest) => CancelTransfer;
  readonly markTransferRead: (request: PortabilityRequest) => MarkTransferRead;
  readonly prepareImport: (request: PortabilityRequest) => PrepareImport;
  readonly importFromExport: (request: PortabilityRequest) => ImportFromExport;
  readonly startImport: (request: PortabilityRequest) => StartImport;
  readonly beginUpload: (request: PortabilityRequest) => BeginUpload;
  readonly listUploads: (request: PortabilityRequest) => ListUploads;
  readonly uploadStatus: (request: PortabilityRequest) => GetUploadStatus;
  readonly finishUpload: (request: PortabilityRequest) => RequestFinish;
  readonly linkUpload: (request: PortabilityRequest) => LinkUpload;
  readonly startPrint: (request: PortabilityRequest) => StartPrint;
  readonly getPrint: (request: PortabilityRequest) => GetPrint;
  readonly startPreview: (request: PortabilityRequest) => StartPreview;
  readonly getPreview: (request: PortabilityRequest) => GetPreview;
  readonly declareModel: (request: PortabilityRequest) => DeclareModel;
  readonly getModel: (request: PortabilityRequest) => GetModel;
  readonly listModels: (request: PortabilityRequest) => ListModels;
  readonly viewModel: (request: PortabilityRequest) => ViewModel;
  readonly modelHistory: (request: PortabilityRequest) => ReadModelHistory;
  readonly createFromModel: (request: PortabilityRequest) => CreateFromModel;
  // The community catalog (#360).
  readonly publishModel: (request: PortabilityRequest) => PublishModel;
  readonly withdrawModel: (request: PortabilityRequest) => WithdrawModel;
  readonly publicationOf: (request: PortabilityRequest) => PublicationOf;
  readonly createFromCatalog: (request: PortabilityRequest) => CreateFromCatalog;
}

/** A model on the wire (#353): what it says of itself. */
function modelToDto(model: NotebookModel): Record<string, unknown> {
  return {
    notebookId: model.notebookId,
    objective: model.objective,
    description: model.description,
    audience: model.audience,
    parameters: model.parameters.map(parameterToDto),
    basedOn: model.basedOn,
    declaredAt: model.declaredAt,
    updatedAt: model.updatedAt,
    // Null while the model was never distributed: it is its author's (#357).
    licence: model.licenceAcceptedAt ? MODEL_LICENCE : null,
    // That the operator of the installation withdrew it, and why (RN-PRT-100).
    withdrawal: model.withdrawal ?? null,
  };
}

function parameterToDto(parameter: ParameterDeclaration): Record<string, unknown> {
  return {
    ...parameter,
    default: Array.isArray(parameter.default) ? [...parameter.default] : parameter.default,
  };
}

/** A model read whole, as it stands (#431): what it declares and every part of its notebook. */
function contentsToDto({ model, document, references }: ModelContents): Record<string, unknown> {
  return {
    notebookId: model.notebookId,
    objective: model.objective,
    description: model.description,
    audience: model.audience,
    parameters: model.parameters.map(parameterToDto),
    basedOn: model.basedOn,
    ...documentToDto(document),
    references,
  };
}

/** One change of a model on the wire (#431). */
export function changeToDto(change: ModelChange): Record<string, unknown> {
  return { ...change };
}

/** What a model notebook holds, on the wire: every part, and what each file is. */
export function documentToDto(document: NotebookDocument): Record<string, unknown> {
  return {
    notebook: document.notebook,
    folders: document.folders.map((folder) => ({
      folderId: folder.folderId,
      parentFolderId: folder.parentFolderId,
      name: folder.name,
      description: folder.description,
      template: folder.template,
    })),
    notes: document.notes.map((note) => ({
      noteId: note.noteId,
      folderId: note.folderId,
      body: note.body,
    })),
    files: (document.files ?? []).map((file) => ({ name: file.name, mimeType: file.mimeType })),
    tables: (document.tables ?? []).map((table) => ({
      name: table.name,
      description: table.description,
      columns: Object.keys((table.schema['properties'] as Record<string, unknown>) ?? {}),
      rows: table.rows?.length ?? 0,
    })),
    dashboards: (document.dashboards ?? []).map((dashboard) => ({
      name: dashboard.name,
      description: dashboard.description,
    })),
  };
}

/** What a transfer looks like on the wire, which is what it is. */
function transferToDto(transfer: Transfer): Record<string, unknown> {
  return {
    transferId: transfer.transferId,
    kind: transfer.kind,
    status: transfer.status,
    notebookId: transfer.notebookId,
    notebookName: transfer.notebookName,
    requestedAt: transfer.requestedAt,
    finishedAt: transfer.finishedAt,
    done: transfer.done,
    total: transfer.total,
    bytes: transfer.bytes,
    failure: transfer.failure,
    /** Whether the notice of its end was read (#454). */
    noticeRead: transfer.noticeRead === true,
    /** Asked to cancel, and not ended yet (#455). */
    cancelling: transfer.status === 'running' && transfer.cancelRequested === true,
    /**
     * The file this transfer is about (#155). An import carries the one the
     * person chose; an export is named after its notebook, by the same
     * function that names the download, so the row says what will be saved.
     */
    fileName: transfer.kind === 'export' ? archiveNameOf(transfer.notebookName) : transfer.fileName,
    ...(transfer.upload
      ? {
          upload: {
            mimeType: transfer.upload.mimeType,
            purpose: transfer.upload.purpose,
            platform: transfer.upload.platform,
            sha256: transfer.upload.sha256,
            partSize: transfer.upload.partSize,
            partCount: transfer.upload.partCount,
            received: receivedOf(transfer.upload),
            lastPartAt: transfer.upload.lastPartAt,
            finishing: Boolean(transfer.upload.finishing),
            refusal: transfer.upload.refusal
              ? { code: transfer.upload.refusal.code, message: transfer.upload.refusal.message }
              : null,
          },
        }
      : {}),
  };
}

function statusToDto(status: UploadStatus): Record<string, unknown> {
  return {
    transfer: transferToDto(status.transfer),
    missing: status.missing,
    targets: status.targets,
    expiresAt: status.expiresAt,
    ...(status.kept ? { kept: finishedUploadSchema.parse(status.kept) } : {}),
  };
}

type Variables = { portability: PortabilityRequest };

function fail(c: Context, error: DomainError): Response {
  return c.json(
    {
      code: error.code,
      message: error.message,
      // What an upload refuses with carries its reason and, when parts are
      // missing, which ones: a connector turns them into what to send again.
      ...(error.details === undefined ? {} : { details: error.details }),
    },
    httpStatusFor(error) as 400,
  );
}

function present<T, U>(c: Context, result: Result<T, DomainError>, map: (value: T) => U): Response {
  return result.ok ? c.json(map(result.value) as object, 200) : fail(c, result.error);
}

export function createPortabilityRoutes(
  useCases: PortabilityUseCases,
): Hono<{ Variables: Variables }> {
  const app = new Hono<{ Variables: Variables }>();

  // ---- Notebook models (#353) ---------------------------------------------

  app.get('/models', async (c) => {
    const request = c.get('portability');
    const listed = await useCases.listModels(request).execute();
    if (!listed.ok) return fail(c, listed.error);
    // Where each model of one's own stands in the community, so its card says
    // it is published and the community knows it for its author's (#418);
    // read at once, and only for a model that is published (#420).
    const publications = await Promise.all(
      listed.value.map(({ model, sharedBy }) =>
        sharedBy === null && model.publicId
          ? useCases.publicationOf(request).execute(model.notebookId)
          : Promise.resolve(null),
      ),
    );
    return c.json({
      models: listed.value.map(({ model, name, sharedBy }, at) => ({
        ...modelToDto(model),
        name,
        sharedBy,
        publication: publications[at] ?? null,
        // The community is its owner's business, not a reader's (#360).
        ...(sharedBy === null ? {} : { withdrawal: null }),
      })),
    });
  });

  app.get('/models/:v', async (c) => {
    const request = c.get('portability');
    const found = await useCases.getModel(request).execute(c.req.param('v') ?? '');
    if (!found.ok) return fail(c, found.error);
    const { model, name, sharedBy } = found.value;
    // Where it stands in the community catalog, for whoever reads it here (#360).
    const publication =
      sharedBy === null ? await useCases.publicationOf(request).execute(model.notebookId) : null;
    return c.json({
      ...modelToDto(model),
      name,
      sharedBy,
      publication,
      ...(sharedBy === null ? {} : { withdrawal: null }),
    });
  });

  /** The model notebook as it stands, read whole (#431). */
  app.get('/models/:v/contents', async (c) => {
    const request = c.get('portability');
    const viewed = await useCases.viewModel(request).execute(c.req.param('v') ?? '');
    return present(c, viewed, contentsToDto);
  });

  /** What changed in the model notebook, the newest change first (#431). */
  app.get('/models/:v/history', async (c) => {
    const request = c.get('portability');
    const history = await useCases.modelHistory(request).execute(c.req.param('v') ?? '');
    return present(c, history, ({ changes, truncated }) => ({
      changes: changes.map(changeToDto),
      truncated,
    }));
  });

  app.put('/models/:v', async (c) => {
    const request = c.get('portability');
    const body = declareModelRequestSchema.safeParse(await c.req.json().catch(() => null));
    if (!body.success) {
      return fail(
        c,
        DomainError.validation(
          'A model takes an objective, and optionally a description, an audience, parameters and a credit',
        ),
      );
    }
    const declared = await useCases.declareModel(request).execute({
      notebookId: c.req.param('v') ?? '',
      declaration: body.data,
    });
    return present(c, declared, modelToDto);
  });

  /**
   * An independent notebook created from a model (#359, #431): a copy of its
   * notebook as it stands, its parameters filled in, written by the worker as
   * any import is. The answer is the import, which the client follows until
   * it ends.
   */
  app.post('/models/:v/notebooks', async (c) => {
    const request = c.get('portability');
    if (!request.authorship.ok) return fail(c, request.authorship.error);
    const body = createFromModelRequestSchema.safeParse(await c.req.json().catch(() => ({})));
    if (!body.success) {
      return fail(
        c,
        DomainError.validation('A creation takes a name and the values of the parameters'),
      );
    }
    const started = await useCases.createFromModel(request).execute({
      notebookId: c.req.param('v') ?? '',
      name: body.data.name,
      values: body.data.values,
      by: request.authorship.value,
    });
    return started.ok ? c.json(transferToDto(started.value), 202) : fail(c, started.error);
  });

  /**
   * Publishing a model to the community (#360), and withdrawing it. What it is
   * published as is answered, which is what anybody will see of it.
   */
  app.put('/models/:v/publication', async (c) => {
    const request = c.get('portability');
    const body = publishModelRequestSchema.safeParse(await c.req.json().catch(() => null));
    if (!body.success) {
      return fail(c, DomainError.validation('A publication takes the language of the model'));
    }
    if (!request.authorship.ok) return fail(c, request.authorship.error);
    const published = await useCases.publishModel(request).execute({
      notebookId: c.req.param('v') ?? '',
      language: body.data.language,
      acceptLicence: body.data.acceptLicence,
      author: await request.author(),
      by: request.authorship.value,
    });
    return present(c, published, (model) => model);
  });

  app.delete('/models/:v/publication', async (c) => {
    const request = c.get('portability');
    if (!request.authorship.ok) return fail(c, request.authorship.error);
    const withdrawn = await useCases
      .withdrawModel(request)
      .execute(c.req.param('v') ?? '', request.authorship.value);
    return withdrawn.ok ? c.body(null, 204) : fail(c, withdrawn.error);
  });

  /** A notebook created from a published model, in the caller's own subscription (#360, #431). */
  app.post('/catalog/:p/notebooks', async (c) => {
    const request = c.get('portability');
    if (!request.authorship.ok) return fail(c, request.authorship.error);
    const body = createFromModelRequestSchema.safeParse(await c.req.json().catch(() => ({})));
    if (!body.success) {
      return fail(
        c,
        DomainError.validation('A creation takes a name and the values of the parameters'),
      );
    }
    const started = await useCases.createFromCatalog(request).execute({
      publicId: c.req.param('p') ?? '',
      name: body.data.name,
      values: body.data.values,
      by: request.authorship.value,
    });
    return started.ok ? c.json(transferToDto(started.value), 202) : fail(c, started.error);
  });

  app.post('/notebooks/:v/export', async (c) => {
    const request = c.get('portability');
    const notebookId = c.req.param('v') ?? '';
    // A notebook the caller cannot read is indistinguishable from a missing one.
    if (!(await request.canRead(notebookId))) {
      return fail(c, DomainError.forbidden('Notebook not found'));
    }

    // What the archive carries, absent for the whole notebook (RN-PRT-024).
    const body = (await c.req.json().catch(() => ({}))) as {
      selection?: ImportSelection | null;
      tables?: Array<{ name: string; rows: boolean }>;
    };
    const started = await useCases.startExport(request).execute({
      notebookId,
      selection: body.selection ?? null,
      // What it carries of each table, apart from the rest (#366, RN-PRT-057).
      ...(Array.isArray(body.tables) ? { tables: body.tables } : {}),
    });
    return started.ok ? c.json(transferToDto(started.value), 202) : fail(c, started.error);
  });

  /**
   * A note, a folder or the whole notebook (#746) as a PDF made by the server
   * (RN-PRT-031). A job, as an export is: the answer is the print, and the
   * screen asks for it until its file is made.
   */
  async function startPrinting(
    c: Context<{ Variables: Variables }>,
    scope: { noteId?: string; folderId?: string },
  ): Promise<Response> {
    const request = c.get('portability');
    const notebookId = c.req.param('v') ?? '';
    if (!(await request.canRead(notebookId))) {
      return fail(c, DomainError.forbidden('Notebook not found'));
    }
    const body = printRequestSchema.safeParse(await c.req.json().catch(() => ({})));
    if (!body.success) {
      return fail(
        c,
        DomainError.validation('That is not a print this page makes', body.error.issues),
      );
    }
    const refused =
      scope.noteId === undefined ? null : await request.contentRefusal?.(notebookId, scope.noteId);
    if (refused) return fail(c, refused);
    const started = await useCases.startPrint(request).execute({
      notebookId,
      ...scope,
      accessToken: request.accessToken,
      locale: body.data.locale,
    });
    return started.ok
      ? c.json({ printId: started.value.printId, status: 'running' }, 202)
      : fail(c, started.error);
  }

  app.post('/notebooks/:v/notes/:n/pdf', (c) =>
    startPrinting(c, { noteId: c.req.param('n') ?? '' }),
  );
  app.post('/notebooks/:v/folders/:f/pdf', (c) =>
    startPrinting(c, { folderId: c.req.param('f') ?? '' }),
  );
  app.post('/notebooks/:v/pdf', (c) => startPrinting(c, {}));

  app.get('/prints/:p', async (c) => {
    const request = c.get('portability');
    const found = await useCases.getPrint(request).execute(c.req.param('p') ?? '');
    return present(c, found, (value) => value);
  });

  /**
   * How a note, a draft or a part of either is drawn, as an image an agent can
   * see (#260, RN-PRT-032). A job, as a print is: the answer is the preview,
   * and the connector asks for it until its image is drawn.
   */
  app.post('/notebooks/:v/previews', async (c) => {
    const request = c.get('portability');
    const notebookId = c.req.param('v') ?? '';
    if (!(await request.canRead(notebookId))) {
      return fail(c, DomainError.forbidden('Notebook not found'));
    }
    const body = previewRequestSchema.safeParse(await c.req.json().catch(() => ({})));
    if (!body.success) {
      return fail(
        c,
        DomainError.validation('That is not a preview this page draws', body.error.issues),
      );
    }
    const refused = body.data.noteId
      ? await request.contentRefusal?.(notebookId, body.data.noteId)
      : null;
    if (refused) return fail(c, refused);
    const started = await useCases.startPreview(request).execute({
      notebookId,
      noteId: body.data.noteId,
      content: body.data.content,
      folderId: body.data.folderId,
      part: body.data.part,
      dashboard: body.data.dashboard,
      filters: body.data.filters,
      cross: body.data.cross,
      accessToken: request.accessToken,
      locale: body.data.locale,
    });
    return started.ok
      ? c.json({ previewId: started.value.previewId, status: 'running' }, 202)
      : fail(c, started.error);
  });

  app.get('/previews/:p', async (c) => {
    const request = c.get('portability');
    const found = await useCases.getPreview(request).execute(c.req.param('p') ?? '');
    return present(c, found, (value) => value);
  });

  /** Every transfer of whoever is asking, and what the kept ones occupy. */
  app.get('/transfers', async (c) => {
    const request = c.get('portability');
    const listed = await useCases.listTransfers(request).execute();
    return present(c, listed, (value) => ({
      transfers: value.transfers.map(transferToDto),
      keptBytes: value.keptBytes,
      transitBytes: value.transitBytes,
    }));
  });

  app.get('/transfers/:t', async (c) => {
    const request = c.get('portability');
    const found = await useCases.getTransfer(request).execute(c.req.param('t') ?? '');
    return present(c, found, transferToDto);
  });

  /**
   * A POST, because it MINTS something: the link is issued here and now, lives
   * fifteen minutes, and is never the same twice.
   */
  app.post('/transfers/:t/download', async (c) => {
    const request = c.get('portability');
    const link = await useCases.downloadTransfer(request).execute(c.req.param('t') ?? '');
    return present(c, link, (value) => value);
  });

  app.delete('/transfers/:t', async (c) => {
    const request = c.get('portability');
    const deleted = await useCases.deleteTransfer(request).execute(c.req.param('t') ?? '');
    return deleted.ok ? c.body(null, 204) : fail(c, deleted.error);
  });

  /**
   * Cancelling asks the worker to stop, and an import that stops takes its
   * notebook back down whole, which frees its name (RN-PRT-018).
   */
  /** The notice of its end was read, on every device of the person (#454). */
  app.post('/transfers/:t/read', async (c) => {
    const request = c.get('portability');
    const read = await useCases.markTransferRead(request).execute(c.req.param('t') ?? '');
    return read.ok ? c.body(null, 204) : fail(c, read.error);
  });

  app.post('/transfers/:t/cancel', async (c) => {
    const request = c.get('portability');
    const cancelled = await useCases.cancelTransfer(request).execute(c.req.param('t') ?? '');
    return present(c, cancelled, transferToDto);
  });

  /**
   * The file is uploaded, not posted. A request body has a ceiling a real
   * notebook clears easily, so the client asks for a place to put the file,
   * uploads it there, and then asks for it to be applied — the mirror image of
   * how the export hands an object over by a short-lived URL.
   */
  app.post('/imports', async (c) => {
    const request = c.get('portability');
    const prepared = await useCases.prepareImport(request).execute();
    return present(c, prepared, (value) => ({
      uploadKey: value.uploadKey,
      uploadUrl: value.uploadUrl,
      expiresAt: Instant.now().toISOString(),
    }));
  });

  /**
   * The other way an upload arrives: made of a kept export, copied where the
   * product keeps it, so the bytes do not travel down to the device and back
   * up again (#207, RN-PRT-020). It answers the key `POST /imports` answers,
   * and `POST /imports/apply` takes it unchanged. Only the requester's own
   * ready export qualifies, and anything else is `404` (INV-09).
   */
  app.post('/imports/from-export', async (c) => {
    const request = c.get('portability');
    const parsed = importFromExportRequestSchema.safeParse(await c.req.json().catch(() => null));
    if (!parsed.success) {
      return fail(c, DomainError.validation('An import from an export names its transfer'));
    }
    const copied = await useCases.importFromExport(request).execute(parsed.data.transferId);
    return present(c, copied, (value) => importUploadSchema.parse({ uploadKey: value.uploadKey }));
  });

  /**
   * Starts the import and answers the transfer. The work belongs to a worker:
   * writing a notebook of several hundred notes does not fit in the 29 seconds
   * this function is allowed to live, and the interface used to see that as
   * `Failed to fetch` (RN-PRT-018).
   */
  app.post('/imports/apply', async (c) => {
    const request = c.get('portability');
    // A connector whose token was never bound may not write, and an import is
    // a write like any other (INV-07, RN-AGT-001).
    const author = request.authorship;
    if (!author.ok) return fail(c, author.error);

    const body = (await c.req.json().catch(() => ({}))) as {
      uploadKey?: string;
      name?: string;
      selection?: ImportSelection | null;
      fileName?: string;
    };
    const started = await useCases.startImport(request).execute({
      uploadKey: String(body.uploadKey ?? ''),
      name: String(body.name ?? ''),
      selection: body.selection ?? null,
      // What the person calls the file, which the upload key cannot say (#155).
      fileName: body.fileName === undefined ? null : String(body.fileName),
      by: author.value,
    });
    return started.ok ? c.json(transferToDto(started.value), 202) : fail(c, started.error);
  });

  /**
   * An upload in parts (RN-PRT-027). It is a write from its first call — it
   * reserves room and will keep a file — so a connector whose token was never
   * bound is refused before it starts (INV-07, RN-AGT-001).
   */
  app.post('/uploads', async (c) => {
    const request = c.get('portability');
    const author = request.authorship;
    if (!author.ok) return fail(c, author.error);
    const parsed = beginUploadRequestSchema.safeParse(await c.req.json().catch(() => null));
    if (!parsed.success) {
      return fail(
        c,
        DomainError.validation(
          parsed.error.issues
            .map((issue) => `${issue.path.join('.')}: ${issue.message}`)
            .join('; '),
        ),
      );
    }
    const begun = await useCases.beginUpload(request).execute({ ...parsed.data, by: author.value });
    return begun.ok ? c.json(statusToDto(begun.value), 201) : fail(c, begun.error);
  });

  app.get('/uploads', async (c) => {
    const request = c.get('portability');
    const listed = await useCases.listUploads(request).execute(c.req.query('notebookId') ?? null);
    return present(c, listed, (value) => ({ transfers: value.map(transferToDto) }));
  });

  app.get('/uploads/:t', async (c) => {
    const request = c.get('portability');
    const status = await useCases.uploadStatus(request).execute(c.req.param('t') ?? '');
    return present(c, status, statusToDto);
  });

  app.post('/uploads/:t/finish', async (c) => {
    const request = c.get('portability');
    const author = request.authorship;
    if (!author.ok) return fail(c, author.error);
    const finished = await useCases
      .finishUpload(request)
      .execute(c.req.param('t') ?? '', author.value);
    if (!finished.ok) return fail(c, finished.error);
    // Kept within the wait, the file; still running in the worker, 202 and
    // the upload to ask the status of (#480).
    return finished.value.status === 'kept'
      ? c.json(finishedUploadSchema.parse(finished.value.file), 200)
      : c.json(
          finishingUploadSchema.parse({ status: 'finishing', upload: finished.value.transferId }),
          202,
        );
  });

  app.post('/uploads/:t/link', async (c) => {
    const request = c.get('portability');
    const author = request.authorship;
    if (!author.ok) return fail(c, author.error);
    const parsed = linkUploadRequestSchema.safeParse(await c.req.json().catch(() => null));
    if (!parsed.success) {
      return fail(c, DomainError.validation('A link names the notebook the upload goes to'));
    }
    const linked = await useCases
      .linkUpload(request)
      .execute(c.req.param('t') ?? '', parsed.data.notebookId);
    return present(c, linked, transferToDto);
  });

  return app;
}
