/**
 * The projections, fed by the same events (PE5).
 *
 * Discovery is never consulted by the core: it only ever receives what the
 * core publishes. That one-way direction is what makes every projection
 * rebuildable from zero (PE5), and it is why this service keeps its own small
 * projection of the notebook structure instead of asking the Knowledge context
 * for it: the searchable portrait of a note carries the name of its folder, and
 * querying the core for the folder tree would invert the arrow.
 */

import { bodyWithoutFrontmatter, noteName } from '@memorysmithapp/kernel';

import { extractReferences } from '../domain/LinkExtractor.js';
import { tableReferences } from '@memorysmithapp/kernel';
import { extractFacets } from '../domain/FacetExtractor.js';
import { extractFrontmatterAliases } from '../domain/Aliases.js';
import { spellingsLost } from '../domain/LinkResolver.js';
import { normalize } from '../domain/SearchQuery.js';
import type {
  ActivityLog,
  ContentIndex,
  FacetIndex,
  LinkGraph,
  NoteRef,
  ProjectedNote,
  ProjectedVersions,
} from '../domain/ports.js';

/**
 * The frontmatter is the facet projector's business (RN-DSC-028) and has no
 * place in the searchable body: leaving it in would make every note match its
 * own metadata, and `maturity` would be findable as prose. Where the block
 * ends is the kernel's answer, which is the one reader of it in this
 * repository and the one the name of a note is read through.
 */
const stripFrontmatter = bodyWithoutFrontmatter;

/** Headings, which are universal Markdown syntax and so fair game (PP4). */
function headingsOf(markdown: string): string[] {
  const headings: string[] = [];
  for (const line of markdown.split(/\r?\n/)) {
    const match = /^#{1,6}\s+(.*)$/.exec(line);
    if (match) headings.push((match[1] ?? '').trim());
  }
  return headings;
}

/** What the projector knows about the shape of a notebook, from events. */
export interface NotebookStructure {
  readonly notebookId: string;
  readonly notebookName: string;
  readonly folders: Map<
    string,
    { name: string; description: string; parentFolderId: string | null }
  >;
}

export interface StructureProjection {
  get(notebookId: string): Promise<NotebookStructure | null>;
  upsertNotebook(notebookId: string, name: string): Promise<void>;
  upsertFolder(
    notebookId: string,
    folder: { folderId: string; name: string; description: string; parentFolderId: string | null },
  ): Promise<void>;
  removeFolders(notebookId: string, folderIds: string[]): Promise<void>;
  /** The notebook is gone: its whole portrait goes with it (RN-DSC-013). */
  removeNotebook(notebookId: string): Promise<void>;
}

/** Reads one revision of content, by the ref the event carried. */
export interface ContentReader {
  read(ref: { contentId: string; versionId: string }): Promise<string>;
}

export interface ProjectionDependencies {
  readonly graph: LinkGraph;
  readonly facets: FacetIndex;
  readonly index: ContentIndex;
  readonly structure: StructureProjection;
  readonly content: ContentReader;
  /** What was last projected of each note, and at which version (#141). */
  readonly versions: ProjectedVersions;
  /**
   * Where a projection says what a write changed in the frontmatter, for the
   * graph to show it and to read the graph again (#495). Absent, nothing is said.
   */
  readonly activity?: ActivityLog | undefined;
}

/**
 * The version a purge is recorded at: above any version a note can reach, so
 * nothing about a purged note is ever projected again.
 */
const PURGED = Number.MAX_SAFE_INTEGER;

/**
 * What a note event carries. It does NOT carry a name: the name is read from
 * the content, by the same function Knowledge derives it with, so the two
 * cannot disagree about what a note is called (RN-KNW-035). An event that
 * arrives without a content reference — a deletion — is answering about a note
 * that no longer takes part in the graph anyway.
 */
export interface NoteEvent {
  readonly notebookId: string;
  readonly noteId: string;
  readonly folderId: string;
  readonly contentRef: { contentId: string; versionId: string } | null;
  /**
   * The version of the note the write produced (#141). Absent only on an event
   * written before versions existed, which is projected as it comes.
   */
  readonly version?: number | undefined;
  /** Whether the note is archived (#740); every event of one says it. */
  readonly archived?: boolean | undefined;
}

/**
 * The note as the projections address it: what it is called and what else it
 * answers to. A link resolves against the first (RN-DSC-041) and the second
 * fills what no name matched (RN-DSC-052), which is why a note points with
 * its body and answers with both.
 */
function refOf(event: NoteEvent, name: string, aliases: readonly string[]): NoteRef {
  return {
    noteId: event.noteId,
    name,
    aliases: [...aliases],
    folderId: event.folderId,
    ...(event.archived ? { archived: true } : {}),
  };
}

/** A note whose table references are forgotten, for which only its identifier matters. */
function forgotten(noteId: string): NoteRef {
  return { noteId, name: '', aliases: [], folderId: '' };
}

/** Every spelling a note answers to, its name and its aliases, after NFC. */
function spellingsOf(note: NoteRef | null): string[] {
  return spellingsLost(note, { name: null, aliases: [] });
}

export class ProjectNote {
  constructor(private readonly deps: ProjectionDependencies) {}

  /**
   * The one door of a note event: a write, a move, a deletion or a purge,
   * projected only when it is newer than what was projected (#141).
   *
   * 1. The claim is one conditional write. An event whose version is not newer
   *    changes nothing, which also makes a redelivered event a no-op.
   * 2. The projection is several writes, and a newer event of the same note
   *    may be projecting at the same time. So once this one is done it reads
   *    the claim back, and when a newer state was claimed meanwhile it projects
   *    THAT state and looks again. Whichever projector finishes last leaves the
   *    projections on the newest note, whatever order the writes landed in.
   */
  async project(
    event: NoteEvent & {
      kind: 'written' | 'moved' | 'deleted' | 'purged';
      fromNotebookId?: string;
    },
  ): Promise<void> {
    if (event.version === undefined && event.kind !== 'purged') {
      await this.apply(event);
      return;
    }
    const state: ProjectedNote = {
      version: event.kind === 'purged' ? PURGED : (event.version as number),
      notebookId: event.notebookId,
      folderId: event.folderId,
      contentRef: event.contentRef,
      gone: event.kind === 'deleted' || event.kind === 'purged',
      ...(event.archived ? { archived: true } : {}),
    };
    if (!(await this.deps.versions.claim(event.noteId, state))) return;
    await this.apply(event);

    let projected = state.version;
    for (let round = 0; round < 5; round++) {
      const newest = await this.deps.versions.current(event.noteId);
      if (!newest || newest.version <= projected) return;
      projected = newest.version;
      await this.apply({
        kind: newest.gone ? 'deleted' : 'written',
        notebookId: newest.notebookId,
        noteId: event.noteId,
        folderId: newest.folderId,
        contentRef: newest.contentRef,
        archived: newest.archived,
      });
    }
  }

  private async apply(
    event: NoteEvent & {
      kind: 'written' | 'moved' | 'deleted' | 'purged';
      fromNotebookId?: string;
    },
  ): Promise<void> {
    switch (event.kind) {
      case 'written':
        return this.onWritten(event);
      case 'moved':
        return this.onMoved({ ...event, fromNotebookId: event.fromNotebookId ?? event.notebookId });
      default:
        return this.onDeleted(event);
    }
  }

  /**
   * Runs on NoteCreated and NoteUpdated, on NoteMoved, because a note that
   * changes folder changes the portrait the notebook shows of it (RN-DSC-012),
   * and on NoteArchived and NoteUnarchived, which change its mark (RN-DSC-078).
   */
  async onWritten(event: NoteEvent): Promise<void> {
    const markdown = event.contentRef ? await this.deps.content.read(event.contentRef) : '';
    const name = noteName(markdown) ?? '';
    const note = refOf(event, name, extractFrontmatterAliases(markdown));
    // A name or an alias the note drops may be what another note's link
    // reached it by (RN-DSC-053, #316). Who links here is read before the
    // write, which is the graph those links were resolved in.
    const before = await this.deps.graph.noteOf(event.notebookId, event.noteId);
    const linking =
      spellingsLost(before, note).length > 0
        ? await this.deps.graph.backlinks(event.notebookId, event.noteId)
        : [];

    // 1. Links. A target that does not exist yet becomes PENDING and resolves
    // on its own when the note is created (RN-DSC-004). Each goes with the
    // form it was written in, which decides what it may reach (#305).
    await this.deps.graph.replaceOutgoing(event.notebookId, note, extractReferences(markdown));
    await this.deps.graph.replaceTableReferences(event.notebookId, note, tableReferences(markdown));
    await this.deps.graph.resolvePending(event.notebookId, note);
    await this.resolveAgain(event.notebookId, event.noteId, linking);

    // 2. Facets, from the frontmatter block and nothing else.
    const facets = extractFacets(markdown);
    await this.deps.facets.replaceFacets(event.notebookId, event.noteId, facets);
    // The graph re-reads itself when this arrives, so it never reads the
    // projection a step behind; it draws nothing for it, since the write was
    // drawn already (#504). Failing to say it never fails the projection.
    await this.deps.activity
      ?.record(event.notebookId, {
        kind: 'projected',
        noteId: event.noteId,
        folderId: event.folderId,
        version: event.version,
      })
      .catch(() => undefined);

    // 3. The searchable portrait, normalized once here so no search ever
    // normalizes on the hot path.
    const structure = await this.deps.structure.get(event.notebookId);
    const body = stripFrontmatter(markdown);
    await this.deps.index.replaceNote(event.notebookId, {
      noteId: event.noteId,
      name: normalize(name),
      folderId: event.folderId,
      folderName: normalize(structure?.folders.get(event.folderId)?.name ?? ''),
      sections: headingsOf(body).map(normalize),
      normalized: normalize(body),
      original: body,
      facets: Object.fromEntries(
        Object.entries(facets ?? {}).map(([name, facet]) => [
          normalize(name),
          facet.values.map(normalize),
        ]),
      ),
      // The reserved `aliases`, indexed as other spellings of the name
      // (RN-DSC-032). It is the one reserved key with an effect of its own:
      // the other three are named so every notebook spells them alike, and this
      // one changes what the search finds.
      aliases: (facets?.['aliases']?.values ?? []).map(normalize),
      facetKinds: Object.fromEntries(
        Object.entries(facets ?? {}).map(([name, facet]) => [normalize(name), facet.kind]),
      ),
    });
  }

  /**
   * Every note that links to this one, resolved again from the content last
   * projected of it (#316).
   *
   * An edge does not say which spelling it was written in when a name held it,
   * so the graph alone cannot tell a link that reached a renamed note by its
   * old name from one that reached it by an alias it kept. The note that wrote
   * the link can, and it is resolved the way its own write resolves it: every
   * target against what the notebook answers to now, so a spelling nobody
   * carries goes back to pending and one another note carries lands there.
   * It runs only when a spelling was lost, which a rename or a dropped alias
   * is, and costs one read of content per note linking here. A note last
   * projected before versions were kept (0.6.0) has no content to be read from
   * here, and keeps its edge until `reproject-links` rebuilds the notebook.
   */
  private async resolveAgain(
    notebookId: string,
    noteId: string,
    linking: readonly NoteRef[],
  ): Promise<void> {
    for (const source of linking) {
      if (source.noteId === noteId) continue;
      const projected = await this.deps.versions.current(source.noteId);
      if (!projected || projected.gone || !projected.contentRef) continue;
      if (projected.notebookId !== notebookId) continue;
      const markdown = await this.deps.content.read(projected.contentRef);
      await this.deps.graph.replaceOutgoing(notebookId, source, extractReferences(markdown));
    }
  }

  /**
   * Deleting a note removes its edges, returns the backlinks that pointed at
   * it to pending (RN-DSC-005), and withdraws its facet portrait, the moment
   * its deletion is projected (RN-DSC-013).
   */
  async onDeleted(event: NoteEvent): Promise<void> {
    // A note that carries a spelling of the one going may have embedded that
    // spelling, reaching this note because an embed never reaches its own
    // (RN-DSC-067). With this note gone it reaches the file of that name, else
    // nothing, and only its content says it was an embed and not a link to
    // itself, so it is resolved again from it. Read before the removal, while
    // the edges still say who links here.
    const gone = await this.deps.graph.noteOf(event.notebookId, event.noteId);
    const spellings = spellingsOf(gone);
    const sharing =
      spellings.length === 0
        ? []
        : (await this.deps.graph.backlinks(event.notebookId, event.noteId)).filter((source) =>
            spellingsOf(source).some((each) => spellings.includes(each)),
          );

    await this.deps.graph.replaceTableReferences(event.notebookId, forgotten(event.noteId), []);
    await this.deps.graph.removeNote(event.notebookId, event.noteId);
    await this.resolveAgain(event.notebookId, event.noteId, sharing);
    await this.deps.facets.replaceFacets(event.notebookId, event.noteId, null);
    await this.deps.index.removeNote(event.notebookId, event.noteId);
  }

  /**
   * Every note of these folders leaves the projections, because a note whose
   * folder was removed is invalid (RN-KNW-046) and what leaves the listing
   * leaves the search (RN-DSC-013).
   *
   * Which notes those are is read from the index itself: Discovery is never
   * consulted by the core and never consults it, so the portrait it keeps is
   * the only place it can ask. The folders of the event are removed from the
   * structure by `ProjectStructure`; this is about the notes under them.
   */
  async onFoldersRemoved(notebookId: string, folderIds: readonly string[]): Promise<void> {
    const removed = new Set(folderIds);
    const indexed = await this.deps.index.scanNotebook(notebookId);
    for (const note of indexed) {
      if (!removed.has(note.folderId)) continue;
      await this.onDeleted({
        notebookId,
        noteId: note.noteId,
        folderId: note.folderId,
        contentRef: null,
      });
    }
  }

  /**
   * The notebook is gone, and so is every note it held: each projection wipes
   * what it holds of that notebook in one sweep.
   *
   * It used to walk the notes one by one and delete each as if it were a
   * deletion of its own, which left the notebook's partition dirty in two ways
   * at once. Every deletion returned the links pointing at that note to
   * pending, so a link between two notes of the notebook WROTE a pending item
   * the moment the first one went — and the source of that link was removed
   * right after, leaving an item nothing would ever read or collect. And the
   * work was pointless either way: nothing under a deleted notebook is coming
   * back to be re-resolved (RN-KNW-047, RN-DSC-013).
   */
  async onNotebookDeleted(notebookId: string): Promise<void> {
    await this.deps.graph.removeNotebook(notebookId);
    await this.deps.facets.removeNotebook(notebookId);
    await this.deps.index.removeNotebook(notebookId);
  }

  /**
   * A cross-notebook move, which the API accepts and no client offers, prunes the
   * edges in the origin notebook, since no link crosses notebooks (RN-DSC-006), and
   * re-resolves the outgoing ones against the names of the destination.
   */
  async onMoved(event: NoteEvent & { fromNotebookId: string }): Promise<void> {
    if (event.fromNotebookId !== event.notebookId) {
      await this.deps.graph.replaceTableReferences(
        event.fromNotebookId,
        forgotten(event.noteId),
        [],
      );
      await this.deps.graph.removeNote(event.fromNotebookId, event.noteId);
      await this.deps.facets.replaceFacets(event.fromNotebookId, event.noteId, null);
      await this.deps.index.removeNote(event.fromNotebookId, event.noteId);
    }
    await this.onWritten(event);
  }
}

/** Keeps the structure projection in step with the tree events. */
/**
 * What a notebook keeps beside its notes (#166).
 *
 * It is not indexed and it makes no edge: what the graph has to learn is that
 * the NAME answers, so a note referencing a file stops being told that its
 * picture does not exist, and so a reading surface can draw it.
 */
export class ProjectFiles {
  constructor(private readonly graph: LinkGraph) {}

  async onKept(notebookId: string, name: string): Promise<void> {
    await this.graph.keepAttachment(notebookId, name);
  }

  async onDeleted(notebookId: string, name: string): Promise<void> {
    await this.graph.forgetAttachment(notebookId, name);
  }
}

export class ProjectStructure {
  constructor(private readonly structure: StructureProjection) {}

  async onNotebook(notebookId: string, name: string): Promise<void> {
    await this.structure.upsertNotebook(notebookId, name);
  }

  async onFolder(
    notebookId: string,
    folder: { folderId: string; name: string; description: string; parentFolderId: string | null },
  ): Promise<void> {
    await this.structure.upsertFolder(notebookId, folder);
  }

  async onFoldersRemoved(notebookId: string, folderIds: string[]): Promise<void> {
    await this.structure.removeFolders(notebookId, folderIds);
  }

  async onNotebookDeleted(notebookId: string): Promise<void> {
    await this.structure.removeNotebook(notebookId);
  }
}
