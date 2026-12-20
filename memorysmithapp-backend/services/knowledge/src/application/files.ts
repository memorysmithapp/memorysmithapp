/**
 * The files a notebook keeps beside its notes (#166).
 *
 * Three use cases and no fourth: a file is **kept**, **listed** and **deleted**.
 * There is no update, because there is nothing to update — new bytes under the
 * same name are a new file kept after the old one was let go, and a rename is
 * the same thing said differently. That keeps a file honest about what it is:
 * a name, a type and bytes that were put there once.
 *
 * Two rules run before a byte is stored, in this order, because each one
 * refuses cheaper than the next:
 *
 *  1. **The type is on the list** (RN-KNW-113) and **the bytes support it**.
 *     The second half is what makes the first mean anything: a document
 *     arriving under the type of a picture is refused here, naming both.
 *  2. **There is room** (RN-SUB-021). A file is current content of the
 *     subscription like a note is, and an upload with no room is refused
 *     before the work rather than after it.
 *
 * The name is guarded by the repository and not here, for the reason a note
 * name is: two uploads of one name arriving together would both find it free.
 */

import {
  type Authorship,
  DomainError,
  err,
  FileId,
  Instant,
  ok,
  type NotebookId,
  type Result,
} from '@memorysmithapp/kernel';
import type { RequestContext } from '../domain/access/AuthorizationPolicy.js';
import { checkFileName, NotebookFile } from '../domain/file/NotebookFile.js';
import type { FileRepository, FileStore, FileTypes } from '../domain/ports/index.js';
import { loadAuthorized, type NotebookDependencies } from './notebooks.js';
import { admitWrite } from '../domain/services/StorageQuota.js';

/**
 * Where the bytes of a file are, for whoever is going to show it (#171).
 *
 * Two addresses, because a card offers two verbs and they are not the same
 * verb: `url` is how this file is meant to be shown — in the page when it is
 * drawn, in a tab of its own when a browser displays it, and as a download
 * when nothing does — and `downloadUrl` always saves it under its name.
 * `opens` says which of the two the page may offer, so the interface does not
 * have to know the list of types by heart.
 */
export interface FileLink {
  readonly url: string;
  readonly downloadUrl: string;
  readonly opens: boolean;
  readonly expiresAt: Instant;
}

export interface FileDependencies extends NotebookDependencies {
  readonly files: FileRepository;
  readonly fileStore: FileStore;
  /** The list of what may be kept, injected by the composition root. */
  readonly fileTypes: FileTypes;
}

/**
 * What the connector may hand over inline, base64 (#166).
 *
 * An agent that must perform an HTTP PUT of its own is an agent that cannot
 * keep a file at all, so the bytes travel in the call — and a call is not a
 * place to move a film through. Above this the answer says what the ceiling is
 * and nothing is stored: a truncated file is worse than a refusal, because it
 * looks like a file.
 *
 * **The number is the transport, and it is stated rather than wished** (#172).
 * It was 8 MB, and 8 MB was unreachable: the request carrying the bytes is a
 * synchronous invocation, which stops at 6 MB, and base64 costs a third on top
 * of the file. So everything between 4.4 MB and 8 MB died in front of this
 * code, with a `413` from the platform that names no ceiling and no unit —
 * while the product believed it was accepting those files. 4 MiB encodes to
 * 5.33 MiB and leaves the envelope room to spare, which is why it is the
 * number here: a limit nobody can hit is not a limit, it is a promise.
 *
 * Whoever wants to keep more than this wants the bytes out of the request,
 * the way an import already takes them — a short-lived upload URL, followed
 * by a PUT — and that is a surface for a person rather than for an agent,
 * because an agent filling `contentBase64` pays for every byte twice.
 */
export const MAX_INLINE_BYTES = 4 * 1024 * 1024;

export class KeepFile {
  constructor(private readonly deps: FileDependencies) {}

  async execute(input: {
    ctx: RequestContext;
    notebookId: NotebookId;
    name: string;
    description: string;
    mimeType: string;
    tags: readonly string[];
    path: string;
    bytes: Uint8Array;
    by: Authorship;
    /**
     * The ceiling of this door, the 4 MB of a request when absent. An import
     * passes the ceiling of a file sent in parts: its bytes come from an
     * archive already in the bucket, never through a request, and an archive
     * carries whatever an upload kept (#381, RN-PRT-025).
     */
    maxBytes?: number;
  }): Promise<Result<NotebookFile, DomainError>> {
    const notebook = await loadAuthorized(this.deps, input.ctx, input.notebookId, 'write-content');
    if (!notebook.ok) return notebook;

    const maxBytes = input.maxBytes ?? MAX_INLINE_BYTES;
    const type = this.deps.fileTypes.canonical(input.mimeType);
    if (!type) {
      return err(
        DomainError.validation(
          `This notebook keeps ${this.deps.fileTypes.accepted.join(', ')}, and nothing else`,
        ),
      );
    }
    if (input.bytes.byteLength === 0) {
      return err(DomainError.validation('A file with no bytes is not a file'));
    }
    if (input.bytes.byteLength > maxBytes) {
      return err(
        DomainError.limitExceeded(
          `A file kept through this door goes up to ${maxBytes / (1024 * 1024)} MB`,
        ),
      );
    }
    if (!this.deps.fileTypes.supports(type, input.bytes)) {
      return err(
        DomainError.validation(
          `These bytes are not ${type}: what is served is the type that was declared, so a type the bytes contradict is refused`,
        ),
      );
    }

    const admitted = admitWrite(await this.deps.storage.current(), input.bytes.byteLength);
    if (!admitted.ok) return admitted;

    // The name is checked here to answer well, and guarded in the write to
    // answer correctly: this read is a courtesy and the condition is the rule.
    const held = await this.deps.files.findByName(
      input.notebookId,
      input.name.normalize('NFC').trim(),
    );
    if (held) {
      return err(
        DomainError.conflict(
          `This notebook already keeps a file called "${held.name}"`,
          held.id.value,
        ),
      );
    }

    // Bytes first, pointer second (ADR-008): a pointer to nothing is the
    // one state this order cannot produce.
    const ref = await this.deps.fileStore.put(input.bytes, type);

    const file = NotebookFile.create({
      id: FileId.generate(),
      subscriptionId: notebook.value.subscriptionId,
      notebookId: input.notebookId,
      name: input.name,
      description: input.description,
      mimeType: type,
      tags: input.tags,
      path: input.path,
      contentRef: ref,
      by: input.by,
    });
    if (!file.ok) return file;

    const saved = await this.deps.files.save(file.value);
    if (!saved.ok) return saved;
    return ok(file.value);
  }
}

/**
 * What a file inside an archive of format 1.5 may be, whose bytes travel
 * base64 inside the document and are kept in one call: the ceiling an upload in
 * parts had before #482, which no such archive exceeds. A file assembled from
 * parts has no ceiling of its own: the room of the plan bounds it (RN-SUB-025).
 */
export const MAX_ASSEMBLED_BYTES = 100 * 1024 * 1024;

/** What the check of a type reads of a file: its signature, at its start. */
const SIGNATURE_BYTES = 512;

/**
 * Whether a file may be kept in a notebook, asked before its bytes travel
 * (RN-PRT-027): the notebook is there, the caller writes in it, the type is on
 * the list and the name is free. The same checks run again when the file is
 * kept, because a name free at the start may be taken by the end.
 */
export class CheckFileDestination {
  constructor(private readonly deps: FileDependencies) {}

  async execute(input: {
    ctx: RequestContext;
    notebookId: NotebookId;
    name: string;
    mimeType: string;
  }): Promise<Result<{ notebookName: string; mimeType: string }, DomainError>> {
    const notebook = await loadAuthorized(this.deps, input.ctx, input.notebookId, 'write-content');
    if (!notebook.ok) return notebook;
    const type = this.deps.fileTypes.canonical(input.mimeType);
    if (!type) {
      return err(
        DomainError.validation(
          `This notebook keeps ${this.deps.fileTypes.accepted.join(', ')}, and nothing else`,
        ),
      );
    }
    // Before any byte is sent, the name is one a file may carry (#624).
    const name = checkFileName(input.name);
    if (!name.ok) return name;
    const held = await this.deps.files.findByName(input.notebookId, name.value);
    if (held) {
      return err(
        DomainError.conflict(
          `This notebook already keeps a file called "${held.name}"`,
          held.id.value,
        ),
      );
    }
    return ok({ notebookName: notebook.value.name.value, mimeType: type });
  }
}

/**
 * Keeps, as a file, the whole an upload in parts assembled (RN-PRT-027). It is
 * the door `KeepFile` is, with the same rules in the same order, and one more:
 * the bytes hash to what was declared before the first of them travelled, or
 * nothing is kept. That is what a file typed part by part needs — a mistyped
 * part used to be kept as if it were the file, because the check of the type
 * reads only its start.
 */
export class KeepAssembledFile {
  constructor(private readonly deps: FileDependencies) {}

  async execute(input: {
    ctx: RequestContext;
    notebookId: NotebookId;
    name: string;
    description: string;
    mimeType: string;
    tags: readonly string[];
    path: string;
    assembled: { key: string; versionId: string; size: number; sha256: string };
    by: Authorship;
  }): Promise<Result<NotebookFile, DomainError>> {
    const notebook = await loadAuthorized(this.deps, input.ctx, input.notebookId, 'write-content');
    if (!notebook.ok) return notebook;

    const type = this.deps.fileTypes.canonical(input.mimeType);
    if (!type) {
      return err(
        DomainError.validation(
          `This notebook keeps ${this.deps.fileTypes.accepted.join(', ')}, and nothing else`,
        ),
      );
    }
    if (input.assembled.size <= 0) {
      return err(DomainError.validation('A file with no bytes is not a file'));
    }
    const start = await this.deps.fileStore.peekAssembled(
      input.assembled.key,
      input.assembled.versionId,
      SIGNATURE_BYTES,
    );
    if (!start) return err(DomainError.notFound('The parts of this upload are not there'));
    if (!this.deps.fileTypes.supports(type, start)) {
      return err(
        DomainError.validation(
          `These bytes are not ${type}: what is served is the type that was declared, so a type the bytes contradict is refused`,
          { reason: 'TYPE_MISMATCH' },
        ),
      );
    }

    const admitted = admitWrite(await this.deps.storage.current(), input.assembled.size);
    if (!admitted.ok) return admitted;

    const held = await this.deps.files.findByName(
      input.notebookId,
      input.name.normalize('NFC').trim(),
    );
    if (held) {
      return err(
        DomainError.conflict(
          `This notebook already keeps a file called "${held.name}"`,
          held.id.value,
        ),
      );
    }

    // Bytes first, pointer second (ADR-008), as a file kept inline.
    const ref = await this.deps.fileStore.adoptAssembled({
      key: input.assembled.key,
      versionId: input.assembled.versionId,
      mimeType: type,
      sha256: input.assembled.sha256,
      bytes: input.assembled.size,
    });
    if (ref === null) return err(DomainError.notFound('The parts of this upload are not there'));
    if (ref === 'size-mismatch') {
      return err(
        DomainError.validation(
          `The bytes that arrived are not the ${input.assembled.size} declared for the file, so nothing was kept`,
          { reason: 'HASH_MISMATCH' },
        ),
      );
    }
    if (ref === 'mismatch') {
      return err(
        DomainError.validation(
          'The bytes that arrived do not hash to the SHA-256 declared for the file, so nothing was kept',
          { reason: 'HASH_MISMATCH' },
        ),
      );
    }

    const file = NotebookFile.create({
      id: FileId.generate(),
      subscriptionId: notebook.value.subscriptionId,
      notebookId: input.notebookId,
      name: input.name,
      description: input.description,
      mimeType: type,
      tags: input.tags,
      path: input.path,
      contentRef: ref,
      by: input.by,
    });
    if (!file.ok) return file;

    const saved = await this.deps.files.save(file.value);
    if (!saved.ok) return saved;
    return ok(file.value);
  }
}

export class ListFiles {
  constructor(private readonly deps: FileDependencies) {}

  async execute(input: {
    ctx: RequestContext;
    notebookId: NotebookId;
  }): Promise<Result<NotebookFile[], DomainError>> {
    const notebook = await loadAuthorized(this.deps, input.ctx, input.notebookId, 'read');
    if (!notebook.ok) return notebook;
    return ok(await this.deps.files.list(input.notebookId));
  }
}

/**
 * A link a browser follows on its own, which is what an `<img>` needs and what
 * a download is. It points at the object store and not at the API, so a file
 * somebody uploaded is served from an origin that is not the one the product
 * runs in (#166).
 */
export class LinkToFile {
  constructor(private readonly deps: FileDependencies) {}

  async execute(input: {
    ctx: RequestContext;
    notebookId: NotebookId;
    fileId: FileId;
  }): Promise<Result<FileLink, DomainError>> {
    const notebook = await loadAuthorized(this.deps, input.ctx, input.notebookId, 'read');
    if (!notebook.ok) return notebook;

    const file = await this.deps.files.findById(input.notebookId, input.fileId);
    if (!file) return err(DomainError.notFound('File not found'));

    /**
     * Two addresses for one file, and the type decides what the first one is
     * (#171, RN-KNW-113). What a browser shows is served `inline`, so opening
     * it opens it; what nothing displays is served as an attachment under both,
     * because a verb that saves the file whatever is pressed should not be
     * offered twice. The second address always saves.
     */
    const opens = this.deps.fileTypes.opens(file.mimeType);
    const shown = opens ? 'inline' : 'attachment';
    const [url, download] = await Promise.all([
      this.deps.fileStore.signedUrl(file.contentRef, file.name, file.mimeType, shown),
      this.deps.fileStore.signedUrl(file.contentRef, file.name, file.mimeType, 'attachment'),
    ]);
    return ok({
      url: url.url,
      downloadUrl: download.url,
      opens,
      expiresAt: url.expiresAt,
    });
  }
}

export class DeleteFile {
  constructor(private readonly deps: FileDependencies) {}

  async execute(input: {
    ctx: RequestContext;
    notebookId: NotebookId;
    fileId: FileId;
    by: Authorship;
  }): Promise<Result<void, DomainError>> {
    const notebook = await loadAuthorized(this.deps, input.ctx, input.notebookId, 'write-content');
    if (!notebook.ok) return notebook;

    const file = await this.deps.files.findById(input.notebookId, input.fileId);
    if (!file) return err(DomainError.notFound('File not found'));

    // Definitive, and the bytes go with it: the purge destroys what this
    // invalidated, and every note that referenced the name renders pending
    // from this instant (INV-08, RN-KNW-051).
    const deleted = file.delete(input.by, Instant.now());
    if (!deleted.ok) return deleted;
    return this.deps.files.save(file);
  }
}
