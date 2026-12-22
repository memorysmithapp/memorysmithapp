/**
 * The `.notebook` document: a whole notebook as one JSON file, which is what the
 * product hands over and what it takes back (RN-PRT-009).
 *
 * The export used to be a zip of `.md` files, and it was a **one-way door**:
 * everything the product knows that a folder of files cannot hold was dropped
 * at it — the identity of a note, its fractional position, the description of
 * a folder, the Guidance, the Template, when each thing was written. Restoring
 * a backup, moving a notebook between environments and seeding an account were
 * none of them served, which is why the deploy script rebuilt a notebook by
 * replaying API calls over a tree of files.
 *
 * **Nothing derived is stored** (RN-PRT-010). No name, no slug, no numeric
 * prefix: the name of a note is read from its body — the `name:` of its
 * frontmatter — wherever it is needed, here as everywhere else. Two sources of
 * truth for what a note is called is the defect this cycle exists to end.
 *
 * **The cost is stated rather than hidden.** RN-PRT-001 promised only `.md`
 * files, readable with no parser, and that promise is spent: reading a note
 * out of the archive now takes a JSON parser. What is kept is what made the
 * promise worth making — the format is open and specified, every body is
 * plain-text Markdown, and no part of the document is encoded, escaped beyond
 * JSON or obfuscated (RN-PRT-011). What is lost is unzipping the archive
 * straight into a vault editor, and turning the document back into a tree of
 * `.md` files is a conversion this product does not perform.
 */

import { z } from 'zod';
import { notebookStyleSchema } from '../notebook-style.js';
import { NOTE_ORDERS } from '../note-order.js';
import {
  authorshipSchema,
  contentRefSchema,
  instantSchema,
  positionSchema,
  ulidSchema,
} from '../common.js';
import { domainEventTypeSchema, eventSubjectSchema } from '../events.js';
import { parameterDeclarationSchema } from './models.js';

/**
 * The version of the DOCUMENT, which is not the version of the product. It says
 * what shape the reader will find, and it is the one field an importer must
 * read before anything else. The document declares no version of the Markdown
 * its bodies are written in: that notation follows the version of the product
 * that wrote it (RN-PRT-011).
 */
export const NOTEBOOK_DOCUMENT_VERSION = '1.11';

/**
 * The versions this build can read. `1.1` added the history an export may
 * carry, `1.2` the files the notebook keeps, `1.3` its tables and `1.4` the
 * model it is declared as, and none added anything else: an older document is
 * a newer one with that part missing, so it is read exactly as it always was
 * (RN-PRT-022, RN-PRT-025, RN-PRT-057, RN-PRT-073). `1.5` stopped writing the
 * versions of a model, which a model no longer has (#431): the versions a
 * `1.4` document carries are read and left out. `1.6` moved the bytes of each
 * file out of the document into an entry of its own in the archive (#481): a
 * file of a `1.5` document still carries them base64, and is read as it was.
 * `1.7` added the notebook's style (#493): an older document has none, and
 * the notebook it creates has the default. `1.8` writes how its notes draw
 * their properties as an object (#530): the `cover`, `end` or `none` of a
 * `1.7` document is read as the place it became. `1.9` added the notebook's
 * agent profiles (#586): an older document declares none. `1.10` added the
 * notebook's own tags (#601): an older document carries none. `1.11` says
 * which notes are archived (#740): an older document has none that is.
 */
export const READABLE_DOCUMENT_VERSIONS = [
  '1.0',
  '1.1',
  '1.2',
  '1.3',
  '1.4',
  '1.5',
  '1.6',
  '1.7',
  '1.8',
  '1.9',
  '1.10',
  '1.11',
] as const;

export const documentFolderSchema = z.object({
  folderId: ulidSchema,
  parentFolderId: ulidSchema.nullable(),
  name: z.string().min(1).max(120),
  description: z.string().min(1).max(500),
  /** The fractional key that orders it among its siblings, kept as written. */
  position: positionSchema,
  /** The Template of this folder, as Markdown, or `null` when it has none. */
  template: z.string().nullable(),
  /**
   * The last number this folder issued (RN-KNW-043), absent for a folder that
   * issued none. An import restores it, so the notebook brought back never
   * issues a number its notes already carry (RN-PRT-016).
   */
  lastNumber: z.number().int().positive().optional(),
  /**
   * How the folder orders its notes (RN-KNW-056), absent for one ordered by
   * hand, which is every folder of a document written before folders declared
   * it. An import restores it.
   */
  noteOrder: z.enum(NOTE_ORDERS).optional(),
});

export const documentNoteSchema = z.object({
  noteId: ulidSchema,
  folderId: ulidSchema,
  position: positionSchema,
  createdAt: instantSchema,
  updatedAt: instantSchema,
  /** Whether the note is archived (#740); absent when it is not. */
  archived: z.boolean().optional(),
  /**
   * The body, byte for byte, frontmatter included. There is no name beside
   * it: the name is read from these bytes (RN-PRT-010).
   */
  body: z.string(),
});

/**
 * One entry of the trail, as the archive carries it (RN-PRT-022).
 *
 * It is the entry as it was written, with the person and the instant it
 * carried, and the identifiers of the notebook it came from. An import mints
 * every identifier anew (RN-PRT-013), so what comes back is re-keyed onto the
 * notebook it created, and the content reference is re-pointed at the revision
 * this subscription now holds.
 */
export const documentHistoryEntrySchema = z.object({
  eventId: ulidSchema,
  type: domainEventTypeSchema,
  /**
   * The subjects the domain writes, and not a copy of them (#175). A list
   * retyped here went one cycle without `FILE` — the subject the files of #166
   * write — and every export of a notebook that kept a file was refused at
   * this schema, with the trail it could not carry as the only clue.
   */
  subject: eventSubjectSchema,
  subjectId: z.string().min(1),
  occurredAt: instantSchema,
  authorship: authorshipSchema,
  contentRef: contentRefSchema.nullable(),
  payload: z.record(z.string(), z.unknown()),
});

/**
 * The history of the notebook, when the export was asked to carry it.
 *
 * It carries **the revisions its entries name** and not only the entries: a
 * history whose content cannot be read is a record that something was written
 * and no way of reading what — which is exactly the state a purged notebook
 * leaves behind, and the reason this exists (RN-PRT-022). The key of each
 * revision is the pair the entry carries, `{contentId}#{versionId}`, and the
 * value is the body as it stood.
 */
export const documentHistorySchema = z.object({
  entries: z.array(documentHistoryEntrySchema),
  revisions: z.record(z.string().min(1), z.string()),
});

/**
 * One file the notebook keeps (RN-PRT-025, RN-KNW-048).
 *
 * Since `1.6` the bytes are an **entry of their own** in the archive, named
 * by `entry`, stored without compression, and the document says how many
 * there are and their SHA-256 (RN-PRT-092). Up to `1.5` they travelled base64
 * inside the document, which made the document as large as every file of the
 * notebook together, a third more, held whole as one string by whoever wrote
 * or read it: a file of a few hundred megabytes passed both the memory of the
 * worker and the longest string Node holds (#481). A file carries one of the
 * two, never both, and an archive is still one file for the person.
 *
 * No identifier travels. An import mints its own (RN-PRT-013), and nothing
 * addresses a file by id: a note reaches one by NAME, which is what makes the
 * `![[name]]` of an imported note find the picture it always found.
 */
export const documentFileSchema = z
  .object({
    name: z.string().min(1).max(512),
    description: z.string().max(500),
    /** What the file IS, which is what decides how it is drawn (RN-KNW-113). */
    mimeType: z.string().min(1).max(128),
    tags: z.array(z.string().min(1).max(40)).max(20),
    /** Where it was filed, written like a path of a filesystem. */
    path: z.string().max(512),
    /** The bytes, base64: what a document up to `1.5` carries, and `1.6` never writes. */
    bytes: z.string().optional(),
    /**
     * The name of the entry of the archive that holds the bytes, from `1.6`:
     * `files/{n}/{name}`, `n` counting the files from 1 and the name made safe
     * for a file system, so unzipping the archive gives each file under its
     * own name (RN-PRT-092).
     */
    entry: z
      .string()
      .min(1)
      .max(1024)
      .refine((entry) => !entry.startsWith('/') && !entry.split('/').includes('..'), {
        message: 'An entry is a path inside the archive',
      })
      .optional(),
    /** How many bytes the entry holds, from `1.6`. */
    size: z.number().int().nonnegative().optional(),
    /** The SHA-256 of those bytes, in hex, which the import holds the entry to (RN-PRT-092). */
    sha256: z
      .string()
      .regex(/^[0-9a-f]{64}$/)
      .optional(),
  })
  .refine(
    (file) =>
      file.entry === undefined
        ? file.bytes !== undefined && file.size === undefined && file.sha256 === undefined
        : file.bytes === undefined && file.size !== undefined && file.sha256 !== undefined,
    { message: 'A file carries its bytes base64, or names its entry with its size and SHA-256' },
  );

/**
 * One Table of the notebook (#366): its schema in JSON Schema, its key by
 * column name and its rows by column name. `rows` is absent when the transfer
 * carried the schema alone (RN-PRT-057). No identifier travels: an import mints
 * its own, and a note names a table by its name.
 */
export const documentTableSchema = z.object({
  name: z.string().min(1).max(64),
  description: z.string().max(500),
  schema: z.record(z.string(), z.unknown()),
  key: z.array(z.string()).nullable(),
  rows: z.array(z.record(z.string(), z.unknown())).max(10_000).optional(),
});

/**
 * One Dashboard of the notebook (#368): its definition, each component naming
 * its table by name. It goes only with every table it draws from.
 */
export const documentDashboardSchema = z.object({
  name: z.string().min(1).max(120),
  description: z.string().max(500),
  definition: z.record(z.string(), z.unknown()),
});

/** What a notebook holds, which a document carries and a `1.4` version of a model froze. */
const notebookContentSchema = z.object({
  /** The shape of this document. Read before anything else. */
  documentVersion: z.enum(READABLE_DOCUMENT_VERSIONS),
  exportedAt: instantSchema,
  notebook: z.object({
    name: z.string().min(1).max(120),
    description: z.string().max(500),
    /** The Guidance as written, or `null` when the notebook has none. */
    guidance: z.string().nullable(),
    /** How its notes are drawn and printed (#493), from `1.7`; absent, the default. */
    style: notebookStyleSchema.optional(),
    /**
     * Its own tags (#601), from `1.10`; absent when it carries none. A
     * person's tags are theirs, and never travel.
     */
    tags: z.array(z.string()).optional(),
    /**
     * Its agent profiles (#586), from `1.9`, each its name, description and
     * definition as written; absent when it declares none.
     */
    agentProfiles: z
      .array(
        z.object({
          name: z.string().min(1).max(40),
          description: z.string().min(1).max(300),
          content: z.string(),
        }),
      )
      .max(20)
      .optional(),
  }),
  folders: z.array(documentFolderSchema),
  notes: z.array(documentNoteSchema),
  /**
   * Absent when the export was not asked for it, and absent from every `1.0`
   * document ever written.
   */
  history: documentHistorySchema.optional(),
  /**
   * The files the notebook keeps, absent from every document written before
   * `1.2`. They are NOT part of the selection: a file belongs to the notebook
   * rather than to a folder, any note carried may reference any of them, and
   * an embed that lands pending because the picture was left behind is a
   * worse default than a larger archive (RN-PRT-025).
   */
  files: z.array(documentFileSchema).optional(),
  /** The tables of the notebook, absent from every document written before `1.3`. */
  tables: z.array(documentTableSchema).optional(),
  /** The dashboards whose tables it carries. */
  dashboards: z.array(documentDashboardSchema).optional(),
});

/**
 * One version of the model, as a `1.4` document carried it (#397): what it
 * froze of the model and its snapshot. A model has no versions since `1.5`
 * (#431), so one is read and left out, and never written.
 */
export const documentModelVersionSchema = z.object({
  number: z.number().int().positive(),
  changelog: z.string().max(2000),
  createdAt: instantSchema,
  objective: z.string().min(1).max(500),
  description: z.string().max(500),
  audience: z.string().max(300),
  parameters: z.array(parameterDeclarationSchema),
  basedOn: z.string().max(200).nullable(),
  document: notebookContentSchema,
});

/**
 * The model a notebook is declared as (#397, RN-PRT-073): what it says of
 * itself. A publication in the community catalog belongs to the installation
 * it was made in and is never carried, and neither is its history, which is
 * the history of the notebook (#431).
 */
export const documentModelSchema = z.object({
  objective: z.string().min(1).max(500),
  description: z.string().max(500),
  audience: z.string().max(300),
  parameters: z.array(parameterDeclarationSchema).max(50),
  basedOn: z.string().max(200).nullable(),
  /** Written by `1.4` only, and left out when it is read (#431). */
  versions: z.array(documentModelVersionSchema).optional(),
});

export const notebookDocumentSchema = notebookContentSchema.extend({
  /** The model the notebook is declared as, absent from every document written before `1.4`. */
  model: documentModelSchema.optional(),
});

export type NotebookDocument = z.infer<typeof notebookDocumentSchema>;
export type DocumentModel = z.infer<typeof documentModelSchema>;
export type DocumentFile = z.infer<typeof documentFileSchema>;
export type DocumentTable = z.infer<typeof documentTableSchema>;
export type DocumentDashboard = z.infer<typeof documentDashboardSchema>;
export type DocumentHistory = z.infer<typeof documentHistorySchema>;
export type DocumentHistoryEntry = z.infer<typeof documentHistoryEntrySchema>;
export type DocumentFolder = z.infer<typeof documentFolderSchema>;
export type DocumentNote = z.infer<typeof documentNoteSchema>;

/**
 * The entry of the `.notebook` container that holds the document. It is the
 * first entry, and since `1.6` each kept file follows it as an entry of its
 * own (RN-PRT-092).
 */
export const NOTEBOOK_DOCUMENT_ENTRY = 'notebook.json';
