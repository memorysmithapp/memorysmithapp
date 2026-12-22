/**
 * DTOs of svc-knowledge, the core context.
 *
 * Two shapes deserve attention:
 *  - A folder DTO carries `hasTemplate`, not the template itself: the template
 *    is a Content Slot fetched on its own, and the tree is read far more often
 *    than the templates are.
 *  - A note DTO carries the `revision`, which is the ContentRef the caller must
 *    echo back as `baseRevision` on update (RN-AGT-005). Blind overwrite is not
 *    accepted in a notebook that sustains auditing.
 */

import { z } from 'zod';
import { NOTE_ORDERS } from '../note-order.js';
import { notebookStyleSchema } from '../notebook-style.js';
import {
  contentRefSchema,
  authorshipSchema,
  instantSchema,
  positionSchema,
  removalPolicySchema,
  roleSchema,
  sha256Schema,
  slugSchema,
  ulidSchema,
} from '../common.js';

export const notebookSummarySchema = z.object({
  notebookId: ulidSchema,
  name: z.string(),
  slug: slugSchema,
  description: z.string(),
  noteCount: z.number().int().nonnegative(),
  hasGuidance: z.boolean(),
  updatedAt: instantSchema,
  /** min(subscription role, notebook ceiling), owner above both (RN-ACC-011). */
  effectiveRole: roleSchema,
  /** Its own tags, which everybody who reaches it sees (#601, RN-KNW-111). */
  tags: z.array(z.string()),
});

export const folderSchema = z.object({
  folderId: ulidSchema,
  parentFolderId: ulidSchema.nullable(),
  name: z.string(),
  slug: slugSchema,
  /** Mandatory, 1 to 500 characters: it is what steers the agent (RN-KNW-006). */
  description: z.string().min(1).max(500),
  position: positionSchema,
  /** How the folder orders its notes: by hand, or by name (RN-KNW-056). */
  noteOrder: z.enum(NOTE_ORDERS),
  hasTemplate: z.boolean(),
  noteCount: z.number().int().nonnegative(),
});

export const notebookDetailSchema = notebookSummarySchema.extend({
  folders: z.array(folderSchema),
  guidance: z.object({ content: z.string(), revision: contentRefSchema }).nullable(),
  /**
   * The revision of the notebook itself, which every change of its folders
   * advances (and of its name or description): the `structure` of the context
   * a note is written against (#348).
   */
  structureRevision: z.string(),
  /**
   * What the person asking may do here (#346): write its notes and files,
   * maintain its folders, Guidance and Templates, and administer it. A share
   * decides them by its profile, a member by role.
   */
  permissions: z.object({
    writeContent: z.boolean(),
    maintain: z.boolean(),
    administer: z.boolean(),
  }),
  /** How its notes are drawn and printed, for everybody who reads it (#493). */
  style: notebookStyleSchema,
});

/**
 * What a note is written against (#348), each part by its revision: the
 * Guidance (`versionId` of its revision, or null when there is none), the
 * Template of the folder the note goes to (the same, or null) and the
 * structure of the notebook (`structureRevision`). It is advisory: a write
 * that declares a context that changed meanwhile is saved, and told so.
 */
export const contextPartSchema = z.enum(['guidance', 'template', 'structure']);

export const noteContextSchema = z.object({
  guidance: z.string().nullable(),
  template: z.string().nullable(),
  structure: z.string(),
});

/** What a write answers when the context it declared had changed: what, and the current one. */
export const contextChangedSchema = z.object({
  changed: z.array(contextPartSchema).min(1),
  current: noteContextSchema,
});

export const createNotebookRequestSchema = z.object({
  name: z.string().min(1).max(120),
  description: z.string().max(500).default(''),
});

export const renameNotebookRequestSchema = z.object({
  name: z.string().min(1).max(120),
});

export const putContentRequestSchema = z.object({
  content: z.string().max(1_048_576),
  /**
   * The revision this write is based on, or null when the slot is still
   * empty. Blind overwrite is not accepted in a notebook that sustains auditing:
   * the guidance is the most shared document of a notebook and the likeliest to
   * be written by two hands at once, one on the web and one over MCP
   * (RN-KNW-034).
   */
  baseRevision: z.string().nullable(),
});

export const contentSchema = z.object({
  content: z.string(),
  revision: contentRefSchema,
});

export const createFolderRequestSchema = z.object({
  parentFolderId: ulidSchema.nullable().default(null),
  name: z.string().min(1).max(120),
  description: z.string().min(1).max(500),
  afterFolderId: ulidSchema.nullable().default(null),
  noteOrder: z.enum(NOTE_ORDERS).default('manual'),
});

export const patchFolderRequestSchema = z.object({
  name: z.string().min(1).max(120).optional(),
  description: z.string().min(1).max(500).optional(),
  parentFolderId: ulidSchema.nullable().optional(),
  noteOrder: z.enum(NOTE_ORDERS).optional(),
});

export const reorderFolderRequestSchema = z.object({
  afterFolderId: ulidSchema.nullable(),
});

export const removeFolderRequestSchema = z.object({
  /** No implicit default: an explicit policy is required (RN-KNW-007). */
  policy: removalPolicySchema,
});

/**
 * Since when a note is archived, and who archived it (#740): set aside by the
 * person, it stays theirs to read and an agent is given its name, never its
 * content (RN-KNW-120).
 */
export const noteArchivedSchema = z.object({ at: instantSchema, by: authorshipSchema });

export const noteSummarySchema = z.object({
  noteId: ulidSchema,
  notebookId: ulidSchema,
  folderId: ulidSchema,
  /**
   * The `name:` the frontmatter states (§5.3), and `null` when the note has
   * none a link could use (RN-KNW-036). A surface that shows a name has to say
   * so rather than draw an empty string.
   */
  name: z.string().min(1).nullable(),
  position: positionSchema,
  bytes: z.number().int().nonnegative(),
  updatedAt: instantSchema,
  updatedBy: authorshipSchema,
  /**
   * What had changed of the context the live revision declared, when it was
   * written (#348); absent when it declared none, or nothing had changed.
   */
  staleContext: z.array(contextPartSchema).optional(),
  /** Absent when the note is not archived (#740). */
  archived: noteArchivedSchema.optional(),
  /** On the answer of a write only: the context it declared had changed (#348). */
  contextChanged: contextChangedSchema.optional(),
});

/** The number a folder issued, once and never again (RN-KNW-043). */
export const folderNumberSchema = z.object({ number: z.number().int().positive() });

export const noteSchema = noteSummarySchema.extend({
  content: z.string(),
  revision: contentRefSchema,
  createdBy: authorshipSchema,
  deletedAt: instantSchema.nullable(),
  /**
   * The names of the folders from the root down to the one the note lives in
   * (RN-AGT-033). Where the note is, never what identifies it. Answered by the
   * read of one note; a write answers the note without it.
   */
  folderTrail: z.array(z.string()).optional(),
});

/**
 * A note is created from its content and nothing else: the name is the
 * `name:` its frontmatter states, and nothing else names it (RN-AGT-024). A
 * name its folder already holds is refused with ALREADY_EXISTS, naming the note
 * that holds it (RN-KNW-042).
 */
export const createNoteRequestSchema = z.object({
  folderId: ulidSchema,
  content: z.string().max(1_048_576),
  afterNoteId: ulidSchema.nullable().default(null),
  /** The context the caller read before writing, which the answer compares (#348). */
  context: noteContextSchema.optional(),
});

/**
 * There is no name here either, and no route that renames a note: a note is
 * renamed by editing its content (RN-KNW-038).
 */
/**
 * The ceiling of the line an author leaves about a change (RN-AUD-012). It is
 * a LINE: long enough for a sentence that says what changed and why, short
 * enough that nobody mistakes it for the place to write the note.
 */
export const NOTE_MESSAGE_MAX_LENGTH = 280;

export const updateNoteRequestSchema = z.object({
  content: z.string().max(1_048_576),
  /** The revision the edit was based on; divergence answers CONFLICT. */
  baseRevision: z.string().min(1),
  /**
   * A line from the author about this change (RN-AUD-012), recorded in the
   * trail beside the instant and the authorship. It is OPTIONAL: a write with
   * no line is recorded without one, which is what every write of an agent
   * has been until now. A field people are forced to fill is a field that
   * fills with `.`.
   */
  message: z.string().max(NOTE_MESSAGE_MAX_LENGTH).optional(),
  /**
   * The edit session of the interface this save belongs to (RN-AUD-013): the
   * page opens one when the person starts editing, and every save until they
   * go back to reading carries it. Each save is still a revision of its own;
   * the session is what lets the history show them as one entry. A write with
   * none, which is every write of an agent, is an entry of its own.
   */
  session: ulidSchema.optional(),
  /** The context the caller read before writing, which the answer compares (#348). */
  context: noteContextSchema.optional(),
});

export const reorderNoteRequestSchema = z.object({
  afterNoteId: ulidSchema.nullable(),
});

/**
 * A move carries no policy (RN-KNW-022, removed): a destination folder that
 * already holds the name of the note refuses it, and any other accepts it
 * (RN-KNW-042).
 */
export const moveNoteRequestSchema = z.object({
  toNotebookId: ulidSchema.optional(),
  toFolderId: ulidSchema,
  afterNoteId: ulidSchema.nullable().default(null),
  /** The context of the destination the caller read, which the answer compares (#348). */
  context: noteContextSchema.optional(),
});

/**
 * A file a notebook keeps (#166, RN-KNW-048).
 *
 * The NAME addresses it — a note reaches it with `![[name]]`, wherever it sits
 * — and the PATH organises it, written like a path of a filesystem and
 * created by writing a file into it. Neither the path nor the extension takes
 * part in identity, and a notebook holds one file of each name (RN-KNW-049).
 */
export const notebookFileSchema = z.object({
  fileId: ulidSchema,
  name: z.string().min(1).max(512),
  description: z.string().max(500),
  mimeType: z.string().min(1).max(255),
  tags: z.array(z.string().min(1).max(40)).max(20),
  /** `/pasta/subpasta`, normalised, `/` for a file that sits at the root. */
  path: z.string().max(1024),
  bytes: z.number().int().nonnegative(),
  sha256: sha256Schema,
  updatedAt: instantSchema,
  authorship: authorshipSchema,
});

/**
 * Keeping a file through the API or the connector: the bytes travel inline,
 * base64, because an agent that has to perform an HTTP PUT of its own is an
 * agent that cannot keep a file at all. What is above the ceiling is refused
 * saying what the ceiling is, and never truncated.
 */
export const createFileRequestSchema = z.object({
  name: z.string().min(1).max(512),
  description: z.string().max(500).default(''),
  mimeType: z.string().min(1).max(255),
  tags: z.array(z.string().min(1).max(40)).max(20).default([]),
  path: z.string().max(1024).default('/'),
  contentBase64: z.string().min(1),
});

export const fileListSchema = z.object({ files: z.array(notebookFileSchema) });

/**
 * Where the bytes of a file are (#171).
 *
 * Two addresses and not one: `url` is how the file is meant to be shown — in
 * the page when it is drawn, in a tab of its own when a browser displays it,
 * and as a download when nothing does — while `downloadUrl` always saves it
 * under its name. `opens` says whether the first of the two shows anything, so
 * a screen can offer to open a file without knowing the list of types.
 *
 * Both are minted at the moment of the read and expire together: a stored link
 * would be expired by the time somebody came back to it.
 */
export const fileLinkSchema = z.object({
  url: z.string().min(1),
  downloadUrl: z.string().min(1),
  opens: z.boolean(),
  expiresAt: instantSchema,
});

export type NotebookFileDto = z.infer<typeof notebookFileSchema>;
export type FileLinkDto = z.infer<typeof fileLinkSchema>;
export type CreateFileRequest = z.infer<typeof createFileRequestSchema>;
export type FileListDto = z.infer<typeof fileListSchema>;

export type NotebookSummaryDto = z.infer<typeof notebookSummarySchema>;
export type FolderDto = z.infer<typeof folderSchema>;
export type NotebookDetailDto = z.infer<typeof notebookDetailSchema>;
export type ContentDto = z.infer<typeof contentSchema>;
export type ContextPartDto = z.infer<typeof contextPartSchema>;
export type NoteContextDto = z.infer<typeof noteContextSchema>;
export type ContextChangedDto = z.infer<typeof contextChangedSchema>;
export type NoteSummaryDto = z.infer<typeof noteSummarySchema>;
export type NoteDto = z.infer<typeof noteSchema>;
export type FolderNumberDto = z.infer<typeof folderNumberSchema>;
export type CreateNotebookRequest = z.infer<typeof createNotebookRequestSchema>;
export type RenameNotebookRequest = z.infer<typeof renameNotebookRequestSchema>;
export type PutContentRequest = z.infer<typeof putContentRequestSchema>;
export type CreateFolderRequest = z.infer<typeof createFolderRequestSchema>;
export type PatchFolderRequest = z.infer<typeof patchFolderRequestSchema>;
export type ReorderFolderRequest = z.infer<typeof reorderFolderRequestSchema>;
export type RemoveFolderRequest = z.infer<typeof removeFolderRequestSchema>;
export type CreateNoteRequest = z.infer<typeof createNoteRequestSchema>;
export type UpdateNoteRequest = z.infer<typeof updateNoteRequestSchema>;
export type ReorderNoteRequest = z.infer<typeof reorderNoteRequestSchema>;
export type MoveNoteRequest = z.infer<typeof moveNoteRequestSchema>;
