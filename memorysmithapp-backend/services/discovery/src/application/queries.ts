/**
 * Discovery reads. Everything here answers from a projection: no query walks
 * notes, and none of them reaches the Knowledge context (ADR-013).
 */

import { DomainError, err, ok, type Result } from '@memorysmithapp/kernel';
import {
  GRAPH_LIMITS,
  type AnnotatedNotebookGraph,
  type ContentIndex,
  type FacetIndex,
  type FacetStats,
  type GraphNode,
  type IndexedNote,
  type LinkGraph,
  type NoteCatalog,
  type NoteRef,
  type ResolvedTarget,
  type ScoredNote,
  type PendingLink,
  type ScanMeter,
  type SearchLog,
  type ActivityEntry,
  type ActivityLog,
  type ActivityWho,
} from '../domain/ports.js';
import type { StructureProjection } from './projections.js';
import { dashboardNamed } from '../domain/LinkResolver.js';
import {
  QuerySyntaxError,
  comparedFacets,
  excerptAround,
  firstTerm,
  matches,
  parseQuery,
  score,
  type Candidate,
} from '../domain/SearchQuery.js';

export interface QueryDependencies {
  readonly graph: LinkGraph;
  readonly facets: FacetIndex;
  readonly catalog: NoteCatalog;
  readonly content: ContentIndex;
  /** Where every search is measured (ADR-012). */
  readonly searchLog?: SearchLog | undefined;
  /** The shape of the notebook, which names the folders of a trail. */
  readonly structure?: StructureProjection | undefined;
  /** What agents did in a notebook, for its graph (#495). */
  readonly activity?: ActivityLog | undefined;
}

function candidateOf(note: IndexedNote): Candidate {
  return {
    name: note.name,
    folder: note.folderName,
    content: note.normalized,
    sections: note.sections,
    // Both default rather than being required: an index written before these
    // were carried answers without them, and a search that stops working
    // while a projection is rebuilt is worse than one that finds a little
    // less for a few minutes.
    aliases: note.aliases ?? [],
    facets: note.facets,
    facetKinds: note.facetKinds ?? {},
  };
}

/**
 * The heading the match fell under: the last one that opens before it. A hit
 * that cites no section is one that landed above the first heading, and saying
 * null is more honest than naming a section it did not come from.
 */
function sectionOf(note: IndexedNote, needle: string): string | null {
  const at = note.normalized.indexOf(needle);
  if (at === -1) return null;

  let found: string | null = null;
  let cursor = 0;
  for (const section of note.sections) {
    const position = note.normalized.indexOf(section, cursor);
    if (position === -1 || position > at) break;
    found = section;
    cursor = position + section.length;
  }
  return found;
}

export class RelatedNotes {
  constructor(private readonly deps: QueryDependencies) {}

  async execute(input: {
    notebookId: string;
    noteId: string;
    depth?: number | undefined;
  }): Promise<Result<GraphNode, DomainError>> {
    // Without a ceiling a dense notebook returns the whole notebook and drowns the
    // agent (RN-DSC-007).
    const depth = Math.min(Math.max(input.depth ?? 2, 1), GRAPH_LIMITS.maxDepth);
    const tree = await this.deps.graph.dependencyTree(input.notebookId, input.noteId, depth);
    return tree ? ok(tree) : err(DomainError.notFound('Note not found'));
  }
}

export class Backlinks {
  constructor(private readonly deps: QueryDependencies) {}

  async execute(input: {
    notebookId: string;
    noteId: string;
  }): Promise<Result<NoteRef[], DomainError>> {
    return ok(await this.deps.graph.backlinks(input.notebookId, input.noteId));
  }
}

/**
 * What a link target names, for the interface that has to show it.
 *
 * A wikilink that resolves to exactly one note navigates to that note; when it
 * resolves to none or to several, the target itself gets an address, and this
 * is what answers it (RN-DSC-046). The comparison is the one §5.2 fixes —
 * NFC, case-exact — so the URL and the wikilink cannot disagree about which
 * note is which.
 */
/**
 * The dashboard a target no note answers names (§5.10, #721), beside it, when
 * it names one. The dashboards are kept by Knowledge and this context reaches
 * none of them (ADR-013), and a link to one is never an edge, so the graph
 * keeps the target pending; whoever shows it, holding the notebook's
 * dashboards, tells the one it leads to from a pending one.
 */
function namingADashboard(target: string): { dashboard?: string } {
  const dashboard = dashboardNamed(target.normalize('NFC'));
  return dashboard === null ? {} : { dashboard };
}

/**
 * Where the links of a note go (RN-AGT-034): every target the note writes, what
 * each reaches, and the folder trail of each note reached, so a target carried
 * by notes in two folders tells them apart. It reads the projections and never
 * the note, and is exactly as recent as they are.
 */
export class NoteLinks {
  constructor(private readonly deps: QueryDependencies) {}

  async execute(input: { notebookId: string; noteId: string }): Promise<
    Result<
      Array<{
        target: string;
        kind: 'note' | 'attachment' | 'pending';
        by: 'name' | 'alias' | null;
        notes: Array<NoteRef & { folderTrail: string[] }>;
        /** The dashboard a pending target names (§5.10). */
        dashboard?: string;
      }>,
      DomainError
    >
  > {
    const [targets, structure] = await Promise.all([
      this.deps.graph.outgoingOf(input.notebookId, input.noteId),
      this.deps.structure?.get(input.notebookId) ?? Promise.resolve(null),
    ]);
    const trailOf = (folderId: string): string[] => {
      const trail: string[] = [];
      const seen = new Set<string>();
      let current: string | null = folderId;
      while (current && !seen.has(current)) {
        seen.add(current);
        const folder: { name: string; parentFolderId: string | null } | undefined =
          structure?.folders.get(current);
        if (!folder) break;
        trail.unshift(folder.name);
        current = folder.parentFolderId;
      }
      return trail;
    };
    return ok(
      targets.map((each) => ({
        target: each.target,
        // Declared by the contract and computed by the graph, and it used to be
        // dropped right here: an embedded file and a pending link answered the
        // same object, and `read_note` told an agent its picture was pending
        // (#186).
        kind: each.kind,
        by: each.by,
        notes: each.notes.map((note) => ({ ...note, folderTrail: trailOf(note.folderId) })),
        ...(each.kind === 'pending' ? namingADashboard(each.target) : {}),
      })),
    );
  }
}

/**
 * What the notebook answers to: the name each note states and the spellings it
 * declares (RN-DSC-046, RN-DSC-053).
 *
 * A reading surface draws a wikilink by what it REACHES, and both halves are
 * read by this context alone: an alias, because Knowledge interprets nothing
 * of a note beyond its `name:` (INV-05), and the name of a file the notebook
 * keeps, which is the third thing a target can reach (#166). It used to have only the names, from the structure it drew
 * the page with, so a link an alias answered was painted as a link to nothing
 * and an embed of one expanded nothing.
 */
export class NotebookNames {
  constructor(private readonly deps: QueryDependencies) {}

  async execute(input: {
    notebookId: string;
  }): Promise<Result<{ notes: NoteRef[]; attachments: string[] }, DomainError>> {
    const [notes, attachments] = await Promise.all([
      this.deps.graph.notesOf(input.notebookId),
      this.deps.graph.attachmentsOf(input.notebookId),
    ]);
    return ok({ notes, attachments });
  }
}

/** The tables the notes of a notebook name, each with the notes that name it (#366, §5.9). */
export class TableUses {
  constructor(private readonly deps: QueryDependencies) {}

  async execute(input: {
    notebookId: string;
  }): Promise<Result<{ tables: Array<{ table: string; notes: NoteRef[] }> }, DomainError>> {
    return ok({ tables: await this.deps.graph.tableUses(input.notebookId) });
  }
}

/**
 * The files of a notebook with the notes that show each one (#307,
 * RN-DSC-066), in one read: what a page listing them needs, and nothing a
 * person could not already reach by opening every note.
 */
export class AttachmentUses {
  constructor(private readonly deps: QueryDependencies) {}

  async execute(input: {
    notebookId: string;
  }): Promise<Result<{ attachments: Array<{ name: string; notes: NoteRef[] }> }, DomainError>> {
    const uses = await this.deps.graph.attachmentUses(input.notebookId);
    return ok({ attachments: uses.map((use) => ({ name: use.name, notes: [...use.notes] })) });
  }
}

export class ResolveLinkTarget {
  constructor(private readonly deps: QueryDependencies) {}

  async execute(input: {
    notebookId: string;
    target: string;
  }): Promise<Result<ResolvedTarget, DomainError>> {
    const target = input.target.trim();
    if (target.length === 0) return err(DomainError.validation('A link target cannot be empty'));
    return ok(await this.deps.graph.resolveTarget(input.notebookId, target));
  }
}

/** Which notes are archived, as Knowledge holds them now and not as last projected. */
function archivedOf(notes: readonly NoteRef[]): ReadonlySet<string> {
  return new Set(notes.filter((note) => note.archived).map((note) => note.noteId));
}

export class NotebookHealth {
  constructor(private readonly deps: QueryDependencies) {}

  async execute(input: { notebookId: string }): Promise<
    Result<
      {
        pending: Array<PendingLink & { dashboard?: string }>;
        orphans: NoteRef[];
        unshownFiles: string[];
      },
      DomainError
    >
  > {
    const notes = await this.deps.catalog.listNotes(input.notebookId);
    // An archived note was set aside (RN-DSC-079): it is no orphan to link, and
    // the links it writes are no work left. A link TO it reaches it, as ever.
    const setAside = archivedOf(notes);
    const pending = (await this.deps.graph.pending(input.notebookId)).filter(
      (link) => !setAside.has(link.fromNote.noteId),
    );
    const live = notes.filter((note) => !note.archived);
    return ok({
      pending: pending.map((link) => ({ ...link, ...namingADashboard(link.targetName) })),
      orphans: await this.deps.graph.orphans(input.notebookId, live),
      unshownFiles: await this.deps.graph.unshownAttachments(input.notebookId),
    });
  }
}

/**
 * The shape of the whole notebook, which the graph view draws. It reads one
 * projection and nothing else: Discovery never asks Knowledge for a note
 * (ADR-013), and the notes it names are the ones its own projection knows.
 */
export class NotebookGraphQuery {
  constructor(private readonly deps: QueryDependencies) {}

  async execute(input: {
    notebookId: string;
  }): Promise<Result<AnnotatedNotebookGraph, DomainError>> {
    // Two prefix queries in the same partition, in parallel: the shape of the
    // notebook, and what each note says about itself. The second is what lets the
    // view color by an attribute; a note with no frontmatter carries `{}` and
    // is drawn as any other.
    const [graph, portraits] = await Promise.all([
      this.deps.graph.wholeGraph(input.notebookId),
      this.deps.facets.notebookNoteFacets(input.notebookId),
    ]);

    return ok({
      ...graph,
      nodes: graph.nodes.map((note) => ({
        ...note,
        facets: portraits.get(note.noteId) ?? {},
      })),
    });
  }
}

export class SearchNotes {
  constructor(private readonly deps: QueryDependencies) {}

  /**
   * The search reads the content index of the notebook and evaluates the query
   * against every note in it. A hit always cites the note it came from, and
   * the section when the match fell under a heading (RN-DSC-010).
   *
   * Scanning the whole notebook is a deliberate choice, not a shortcut: a scan
   * is far simpler than an inverted index that would have to be kept in step
   * with every write. A notebook has no ceiling of notes (RN-KNW-010), so the
   * cost grows with the notebook, and every search is measured — notes, items,
   * bytes, read units and time — so the day that cost becomes a real reason is
   * seen in the logs rather than guessed (ADR-012). What the scan may never
   * do is stop early: `scanNotebook` walks every page, and a test proves it.
   */
  async execute(input: {
    notebookId: string;
    query: string;
    k?: number | undefined;
    /** Whether an agent asks, to whom no archived note is returned (RN-DSC-079). */
    forAgent?: boolean | undefined;
  }): Promise<Result<ScoredNote[], DomainError>> {
    let tree;
    try {
      tree = parseQuery(input.query);
    } catch (error) {
      if (error instanceof QuerySyntaxError) return err(DomainError.validation(error.message));
      throw error;
    }

    const started = Date.now();
    const meter: ScanMeter = { items: 0, bytes: 0, readUnits: 0 };
    /**
     * The index keeps the name folded, lowercased and without accents, which is
     * what a query compares against and never what a reader is shown. The note
     * of a hit travels as the catalog names it, as written, the way every other
     * answer of this context names a note. The catalog also says which notes are
     * archived at this instant: the projection is a moment behind, and in that
     * moment an agent would be given what the person just set aside.
     */
    const [indexed, listed] = await Promise.all([
      this.deps.content.scanNotebook(input.notebookId, meter),
      this.deps.catalog.listNotes(input.notebookId),
    ]);
    const catalog = new Map(listed.map((ref) => [ref.noteId, ref]));
    const setAside = archivedOf(listed);
    const notes = input.forAgent ? indexed.filter((note) => !setAside.has(note.noteId)) : indexed;
    const measured = (hits: number) =>
      this.deps.searchLog?.record({
        notebookId: input.notebookId,
        notesRead: indexed.length,
        itemsRead: meter.items,
        bytesRead: meter.bytes,
        readUnits: meter.readUnits,
        durationMs: Date.now() - started,
        hits,
      });

    /**
     * An interval only means something over a date, and whether an attribute
     * IS a date is a fact about this notebook rather than about the query string
     * — so it is checked here, once, with the notebook in hand (RN-DSC-034).
     *
     * It is refused rather than answered empty. An empty result reads as
     * "there is nothing filed under that", and `maturity:>=evergreen` does
     * not mean that: it means the question has no answer, and being told so
     * is the difference between fixing the query and doubting the notebook.
     */
    const dated = new Set(
      notes.flatMap((note) =>
        Object.entries(note.facetKinds ?? {})
          .filter(([, kind]) => kind === 'date')
          .map(([facet]) => facet),
      ),
    );
    const undatable = [...new Set(comparedFacets(tree))].filter((facet) => !dated.has(facet));
    if (undatable.length > 0) {
      return err(
        DomainError.validation(
          `An interval only works over a date. In this notebook, ${undatable.join(' and ')} ` +
            `${undatable.length === 1 ? 'is' : 'are'} not one.`,
        ),
      );
    }

    const needle = firstTerm(tree);

    const scored = notes
      .map((note) => ({ note, candidate: candidateOf(note) }))
      .filter(({ candidate }) => matches(tree, candidate))
      .map(({ note, candidate }) => ({ note, points: score(tree, candidate) }))
      // For the person, an archived note comes after every other (RN-DSC-079).
      .sort(
        (left, right) =>
          Number(setAside.has(left.note.noteId)) - Number(setAside.has(right.note.noteId)) ||
          right.points - left.points,
      )
      .slice(0, input.k ?? 10);
    measured(scored.length);
    if (scored.length === 0) return ok([]);

    return ok(
      scored.map(({ note, points }) => {
        const named = catalog.get(note.noteId);
        return {
          note: {
            noteId: note.noteId,
            name: named?.name ?? '',
            aliases: named?.aliases ?? note.aliases ?? [],
            folderId: named?.folderId ?? note.folderId,
            ...(named?.archived ? { archived: true as const } : {}),
          },
          section: needle ? sectionOf(note, needle) : null,
          excerpt: needle
            ? excerptAround(note.original, note.normalized, needle)
            : (named?.name ?? ''),
          score: points,
        };
      }),
    );
  }
}

/** The curation panel: one Query over the counters, no note is touched. */
export class GetFacetStats {
  constructor(private readonly deps: QueryDependencies) {}

  async execute(input: { notebookId: string }): Promise<Result<FacetStats, DomainError>> {
    return ok(await this.deps.facets.notebookFacetStats(input.notebookId));
  }
}

/**
 * What each note of a notebook declares in its frontmatter, the same portraits
 * the graph is colored by, without the graph (#416): a folder shows a property
 * of its notes as a column. One prefix query; no note is read (INV-05).
 */
export class GetNoteFacets {
  constructor(private readonly deps: QueryDependencies) {}

  async execute(input: {
    notebookId: string;
  }): Promise<Result<Array<{ noteId: string; facets: Record<string, string[]> }>, DomainError>> {
    const portraits = await this.deps.facets.notebookNoteFacets(input.notebookId);
    return ok([...portraits].map(([noteId, facets]) => ({ noteId, facets })));
  }
}

/**
 * A read or a write an agent made through the connector, recorded for the
 * notebook's graph to show (#495, RN-DSC-068). Only a request bound to a
 * connector records one: what a person does in the interface is not activity
 * of an agent. Nothing is written to the trail (INV-06).
 */
export class RecordActivity {
  constructor(private readonly deps: QueryDependencies) {}

  async execute(input: {
    notebookId: string;
    who: ActivityWho | null;
    kind: string;
    tool: string;
    noteId?: string | undefined;
    folderId?: string | undefined;
    query?: string | undefined;
    table?: string | undefined;
    dashboard?: string | undefined;
    fileId?: string | undefined;
    noteIds?: readonly string[] | undefined;
    version?: number | undefined;
  }): Promise<Result<void, DomainError>> {
    if (!input.who) {
      return err(DomainError.forbiddenVisible('Only a connector records what an agent did'));
    }
    if (input.kind !== 'read' && input.kind !== 'write') {
      return err(DomainError.validation('An activity is a read or a write'));
    }
    if (!/^[a-z_]{1,40}$/.test(input.tool)) {
      return err(DomainError.validation('An activity names the tool it was'));
    }
    await this.deps.activity?.record(input.notebookId, {
      kind: input.kind,
      tool: input.tool,
      noteId: input.noteId,
      folderId: input.folderId,
      query: input.query?.slice(0, 200),
      // A name or an identifier, as the tool was given it (#502).
      table: input.table?.slice(0, 120),
      dashboard: input.dashboard?.slice(0, 120),
      fileId: input.fileId,
      noteIds: input.noteIds,
      version: input.version,
      who: input.who,
    });
    return ok(undefined);
  }
}

/** What agents did in a notebook after the entry a page saw last, oldest first (#495). */
export class ReadActivity {
  constructor(private readonly deps: QueryDependencies) {}

  async execute(input: {
    notebookId: string;
    after: string | null;
  }): Promise<Result<ActivityEntry[], DomainError>> {
    return ok((await this.deps.activity?.since(input.notebookId, input.after)) ?? []);
  }
}
