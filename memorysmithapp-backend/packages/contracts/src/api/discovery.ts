/**
 * DTOs of svc-discovery: the projections over the same events (PE5).
 *
 * A hit always carries the note it came from (RN-DSC-010): whoever consumes it
 * decides with the source in sight, which is the answer to plausible-but-wrong
 * retrieval. `section` is kept nullable so a future index that cuts notes into
 * parts can fill it without moving the contract.
 */

import { z } from 'zod';
import { instantSchema, ulidSchema } from '../common.js';

/**
 * A note as the projections name it. There is no slug: a link resolves against
 * the name (RN-DSC-041) and the interface addresses a note by its identifier
 * (RN-DSC-045), so what travels is what each of the two reads.
 */
export const noteRefSchema = z.object({
  noteId: ulidSchema,
  name: z.string(),
  aliases: z.array(z.string()),
  folderId: ulidSchema,
  /** Whether the note is archived (#740); absent when it is not. */
  archived: z.boolean().optional(),
});

/**
 * What one wikilink target resolves to: every note whose name matches it or —
 * when none does — every note carrying it as an alias, with which of the two
 * answered. The two are not equally durable, and the interface says so
 * (RN-DSC-046, RN-DSC-053).
 */
export const resolvedTargetSchema = z.object({
  target: z.string().min(1),
  kind: z.enum(['note', 'attachment', 'pending']),
  by: z.enum(['name', 'alias']).nullable(),
  notes: z.array(noteRefSchema),
});

/**
 * What the notebook answers to: every note with the name it states and the
 * spellings it declares. A reading surface reads it once and draws every link
 * of a page by what it REACHES (RN-DSC-046).
 */
export const notebookNamesSchema = z.object({
  notes: z.array(noteRefSchema),
  /**
   * The names of the files the notebook keeps (#166). A reading surface draws
   * a link by what it REACHES, and a file is one of the three things a target
   * can reach.
   */
  attachments: z.array(z.string()),
});

/**
 * Every file the notebook keeps, by its name, with the notes that show it —
 * by an embed or by an image, never by a plain link (#307, RN-DSC-066). What
 * the file is, its type, size and description, is Knowledge's, and a screen
 * reads it from there.
 */
export const notebookAttachmentsSchema = z.object({
  attachments: z.array(z.object({ name: z.string().min(1), notes: z.array(noteRefSchema) })),
});

/**
 * The tables the notes of a notebook name (#366, §5.9), each with the notes
 * that name it: the table says who shows it, and a reference is never an edge.
 */
export const notebookTableUsesSchema = z.object({
  tables: z.array(z.object({ table: z.string(), notes: z.array(noteRefSchema) })),
});

export type NotebookTableUsesDto = z.infer<typeof notebookTableUsesSchema>;

/** BFS from a note: depth capped at 3, 200 nodes, cycles deduplicated. */
export const graphNodeSchema: z.ZodType<{
  note: z.infer<typeof noteRefSchema>;
  depth: number;
  children: unknown[];
}> = z.lazy(() =>
  z.object({
    note: noteRefSchema,
    depth: z.number().int().min(0).max(3),
    children: z.array(graphNodeSchema),
  }),
);

/**
 * A node of the whole-notebook graph: the note, plus the portrait the facet
 * projection keeps of it, so a reader can color the graph by an attribute the
 * notebook itself declares. The values were classified BY SHAPE (RN-DSC-020), so
 * the backend still interprets nothing: what an attribute means is a decision
 * of whoever authored the notebook. A note with no frontmatter carries `{}`.
 */
export const graphNoteRefSchema = noteRefSchema.extend({
  facets: z.record(z.string(), z.array(z.string())),
});

/**
 * The whole link graph of a notebook. Edges are index pairs into `nodes`, because
 * a graph repeats every identifier twice per edge and an index is two bytes
 * where a ULID is twenty-six.
 */
export const notebookGraphSchema = z.object({
  nodes: z.array(graphNoteRefSchema),
  edges: z.array(z.tuple([z.number().int().nonnegative(), z.number().int().nonnegative()])),
  pending: z.array(
    z.object({ from: z.number().int().nonnegative(), targetName: z.string().min(1) }),
  ),
  /** True when the node ceiling cut the graph short. Never truncate silently. */
  truncated: z.boolean(),
});

export const backlinksSchema = z.object({
  note: noteRefSchema,
  backlinks: z.array(noteRefSchema),
});

/**
 * Where the links of a note go (RN-AGT-034): every target it writes, the notes
 * each reaches with the folder trail of each, and whether a name or an alias
 * answered. `by` is null for a pending target, which reaches no note yet.
 */
export const noteLinksSchema = z.object({
  links: z.array(
    z.object({
      target: z.string().min(1),
      /**
       * What the target reaches: a note, a **file** the notebook keeps, or
       * nothing yet. An attachment is no edge and it is not nothing either
       * (§5.8, #166).
       */
      kind: z.enum(['note', 'attachment', 'pending']),
      by: z.enum(['name', 'alias']).nullable(),
      notes: z.array(noteRefSchema.extend({ folderTrail: z.array(z.string()) })),
      /**
       * The dashboard a pending target names, `[[dashboard:Name]]` (§5.10,
       * #721). Discovery reaches no dashboard, so whoever shows the link tells
       * one the notebook keeps from one it does not. Absent for any other.
       */
      dashboard: z.string().min(1).optional(),
    }),
  ),
});

/** A link from a note to a name no note carries yet (RN-DSC-004). */
export const pendingLinkSchema = z.object({
  fromNote: noteRefSchema,
  targetName: z.string().min(1),
  /**
   * The dashboard the target names, `[[dashboard:Name]]` (§5.10, #721): it is
   * pending only when the notebook keeps no dashboard of that name, which
   * Discovery cannot tell, so whoever lists it does. Absent for any other.
   */
  dashboard: z.string().min(1).optional(),
});

/**
 * What a notebook reports about its own links. There is no list of broken
 * links, because nothing in a notebook is ever broken: a link whose target does
 * not exist yet is pending (RN-DSC-004), and deleting a note returns the links
 * that pointed at it to pending (RN-DSC-005).
 */
export const notebookHealthSchema = z.object({
  orphans: z.array(noteRefSchema),
  pendingLinks: z.array(pendingLinkSchema),
  /**
   * The files the notebook keeps that no note names (#253, RN-DSC-064). Absent
   * from an answer of a server older than it.
   */
  unshownFiles: z.array(z.string()).optional(),
});

export const searchRequestSchema = z.object({
  query: z.string().min(1).max(500),
  mode: z.enum(['lexical']).default('lexical'),
  folderId: ulidSchema.optional(),
  k: z.number().int().min(1).max(50).default(10),
});

export const searchHitSchema = z.object({
  note: noteRefSchema,
  /** The heading a hit was cut at, when the index knows one. */
  section: z.string().nullable(),
  excerpt: z.string(),
  score: z.number(),
});

export const searchResultSchema = z.object({
  mode: z.enum(['lexical']),
  hits: z.array(searchHitSchema),
  /**
   * What the query looks for in the text of a note, normalized, longest first:
   * where a note opened from a hit is highlighted (#610, RN-DSC-074).
   */
  terms: z.array(z.string()),
});

/** The curation panel: one Query over the STAT# items, no note is scanned. */
export const facetStatsSchema = z.object({
  facets: z.array(
    z.object({
      facet: z.string(),
      kind: z.enum(['date', 'boolean', 'enum', 'list']),
      values: z.array(z.object({ value: z.string(), count: z.number().int().nonnegative() })),
      discarded: z.boolean(),
    }),
  ),
  noteCount: z.number().int().nonnegative(),
  updatedAt: instantSchema,
});

/** What each note of a notebook declares in its frontmatter (#416). */
export const noteFacetsSchema = z.object({
  notes: z.array(
    z.object({ noteId: ulidSchema, facets: z.record(z.string(), z.array(z.string())) }),
  ),
});

export type NoteRefDto = z.infer<typeof noteRefSchema>;
export type NotebookNamesDto = z.infer<typeof notebookNamesSchema>;
export type NotebookAttachmentsDto = z.infer<typeof notebookAttachmentsSchema>;
export type ResolvedTargetDto = z.infer<typeof resolvedTargetSchema>;
export type GraphNodeDto = z.infer<typeof graphNodeSchema>;
export type GraphNoteRefDto = z.infer<typeof graphNoteRefSchema>;
export type NotebookGraphDto = z.infer<typeof notebookGraphSchema>;
export type BacklinksDto = z.infer<typeof backlinksSchema>;
export type NoteLinksDto = z.infer<typeof noteLinksSchema>;
export type PendingLinkDto = z.infer<typeof pendingLinkSchema>;
export type NotebookHealthDto = z.infer<typeof notebookHealthSchema>;
export type SearchRequest = z.infer<typeof searchRequestSchema>;
export type SearchHitDto = z.infer<typeof searchHitSchema>;
export type SearchResultDto = z.infer<typeof searchResultSchema>;
export type FacetStatsDto = z.infer<typeof facetStatsSchema>;
export type NoteFacetsDto = z.infer<typeof noteFacetsSchema>;
