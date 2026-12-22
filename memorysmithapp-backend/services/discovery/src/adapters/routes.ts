/**
 * HTTP surface of svc-discovery:
 *
 *   GET  /notebooks/:v/graph
 *   GET  /notebooks/:v/notes/:n/graph?depth=
 *   GET  /notebooks/:v/notes/:n/backlinks
 *   GET  /notebooks/:v/notes/:n/links     where the links of a note go
 *   GET  /notebooks/:v/links/:target      what one wikilink target resolves to
 *   GET  /notebooks/:v/names              what the notebook answers to: names and aliases
 *   GET  /notebooks/:v/attachments        the kept files, with the notes that show each
 *   GET  /notebooks/:v/table-uses         the tables named by notes, with those notes
 *   GET  /notebooks/:v/health
 *   GET  /notebooks/:v/facets
 *   GET  /notebooks/:v/note-facets       what each note declares in its frontmatter
 *   POST /notebooks/:v/search   { query }   lexical, over names and folders
 *   POST /notebooks/:v/activity            what an agent read or wrote (#495)
 *   GET  /notebooks/:v/activity?after=     what agents did since, for the graph
 *
 * Every route reads a projection. None of them touches a note, and none of
 * them is consulted by the Knowledge context (ADR-013).
 */

import { Hono, type Context } from 'hono';
import {
  canonicalUlid,
  DomainError,
  highlightedTerms,
  httpStatusFor,
  type Result,
  type SubscriptionContext,
} from '@memorysmithapp/kernel';
import type {
  AttachmentUses,
  TableUses,
  Backlinks,
  GetFacetStats,
  GetNoteFacets,
  NoteLinks,
  RelatedNotes,
  NotebookNames,
  ResolveLinkTarget,
  SearchNotes,
  NotebookGraphQuery,
  NotebookHealth,
  ReadActivity,
  RecordActivity,
} from '../application/queries.js';

export interface DiscoveryRequest {
  readonly subscription: SubscriptionContext;
  /**
   * Whether the caller may read that notebook. Discovery holds no notebook, so the
   * decision belongs to the context that owns it, and it arrives as a
   * question this request can ask (INV-09).
   */
  readonly canRead: (notebookId: string) => Promise<boolean>;
  /**
   * The person and the connector this request was bound to, when it is an
   * agent's (RN-AGT-001); null for a person in the interface (#495).
   */
  readonly agent?:
    | {
        readonly userId: string;
        readonly client: string;
        /** The Work session and the profile the core verified (#602). */
        readonly session?: string | null | undefined;
        readonly profile?: string | null | undefined;
      }
    | null
    | undefined;
  /**
   * Whether a connector asks, bound to a person or not: what an archived note
   * holds is not given to one (RN-DSC-079).
   */
  readonly forAgent?: boolean | undefined;
}

export interface DiscoveryUseCases {
  readonly related: (request: DiscoveryRequest) => RelatedNotes;
  readonly backlinks: (request: DiscoveryRequest) => Backlinks;
  readonly noteLinks: (request: DiscoveryRequest) => NoteLinks;
  readonly resolveLinkTarget: (request: DiscoveryRequest) => ResolveLinkTarget;
  readonly names: (request: DiscoveryRequest) => NotebookNames;
  readonly attachments: (request: DiscoveryRequest) => AttachmentUses;
  readonly tableUses: (request: DiscoveryRequest) => TableUses;
  readonly health: (request: DiscoveryRequest) => NotebookHealth;
  readonly graph: (request: DiscoveryRequest) => NotebookGraphQuery;
  readonly search: (request: DiscoveryRequest) => SearchNotes;
  readonly facets: (request: DiscoveryRequest) => GetFacetStats;
  readonly noteFacets: (request: DiscoveryRequest) => GetNoteFacets;
  readonly recordActivity: (request: DiscoveryRequest) => RecordActivity;
  readonly readActivity: (request: DiscoveryRequest) => ReadActivity;
}

type Variables = { discovery: DiscoveryRequest };

function fail(c: Context, error: DomainError): Response {
  return c.json({ code: error.code, message: error.message }, httpStatusFor(error) as 400);
}

function present<T, U>(c: Context, result: Result<T, DomainError>, map: (value: T) => U): Response {
  return result.ok ? c.json(map(result.value) as object, 200) : fail(c, result.error);
}

/**
 * An identifier of the path in its canonical form: the web writes identifiers
 * in lower case, and both cases name the same thing (#247). A segment that is
 * not an identifier is left as written, for the guard to refuse.
 */
function idParam(c: Context, name: string): string {
  const raw = c.req.param(name) ?? '';
  return canonicalUlid(raw) ?? raw;
}

/**
 * A notebook the caller cannot read is indistinguishable from a missing one.
 * A segment that is not an identifier names no notebook at all, and says so
 * rather than answering it as one the caller cannot see (#248).
 */
async function guard(request: DiscoveryRequest, notebookId: string): Promise<DomainError | null> {
  if (canonicalUlid(notebookId) === null) {
    return DomainError.validation(`Not a valid NotebookId: ${notebookId}`);
  }
  return (await request.canRead(notebookId)) ? null : DomainError.forbidden('Notebook not found');
}

export function createDiscoveryRoutes(useCases: DiscoveryUseCases): Hono<{ Variables: Variables }> {
  const app = new Hono<{ Variables: Variables }>();

  /**
   * The whole link graph of the notebook. It is a different question from the
   * route below, which walks OUT from one note under a depth ceiling: here
   * there is no root, and the ceiling is on how many notes come back.
   */
  app.get('/notebooks/:v/graph', async (c) => {
    const request = c.get('discovery');
    const notebookId = idParam(c, 'v');
    const denied = await guard(request, notebookId);
    if (denied) return fail(c, denied);

    const graph = await useCases.graph(request).execute({ notebookId });
    return present(c, graph, (value) => value);
  });

  app.get('/notebooks/:v/notes/:n/graph', async (c) => {
    const request = c.get('discovery');
    const notebookId = idParam(c, 'v');
    const denied = await guard(request, notebookId);
    if (denied) return fail(c, denied);

    const depth = Number(c.req.query('depth') ?? '2');
    const tree = await useCases.related(request).execute({
      notebookId,
      noteId: idParam(c, 'n'),
      ...(Number.isFinite(depth) ? { depth } : {}),
    });
    return present(c, tree, (node) => node);
  });

  /** Every target a note writes and what each reaches (RN-AGT-034). */
  app.get('/notebooks/:v/notes/:n/links', async (c) => {
    const request = c.get('discovery');
    const notebookId = idParam(c, 'v');
    const denied = await guard(request, notebookId);
    if (denied) return fail(c, denied);

    const found = await useCases
      .noteLinks(request)
      .execute({ notebookId, noteId: idParam(c, 'n') });
    return present(c, found, (links) => ({ links }));
  });

  app.get('/notebooks/:v/notes/:n/backlinks', async (c) => {
    const request = c.get('discovery');
    const notebookId = idParam(c, 'v');
    const denied = await guard(request, notebookId);
    if (denied) return fail(c, denied);

    const found = await useCases
      .backlinks(request)
      .execute({ notebookId, noteId: idParam(c, 'n') });
    return present(c, found, (backlinks) => ({ backlinks }));
  });

  /**
   * The target is percent-decoded by the router before it reaches here, which
   * is the first of the three steps §5.2 fixes; the other two — NFC and
   * case-exact — belong to the resolver, so both surfaces compare the same
   * way (RN-DSC-056).
   */
  app.get('/notebooks/:v/links/:target', async (c) => {
    const request = c.get('discovery');
    const notebookId = idParam(c, 'v');
    const denied = await guard(request, notebookId);
    if (denied) return fail(c, denied);

    const resolved = await useCases
      .resolveLinkTarget(request)
      .execute({ notebookId, target: c.req.param('target') ?? '' });
    return present(c, resolved, (answer) => answer);
  });

  /**
   * What the notebook answers to, which a reading surface reads ONCE and then
   * resolves every link of a page against: how many notes a target reaches,
   * by name or by the spellings a note declares (RN-DSC-046).
   */
  app.get('/notebooks/:v/names', async (c) => {
    const request = c.get('discovery');
    const notebookId = idParam(c, 'v');
    const denied = await guard(request, notebookId);
    if (denied) return fail(c, denied);

    const found = await useCases.names(request).execute({ notebookId });
    return present(c, found, (answer) => answer);
  });

  app.get('/notebooks/:v/attachments', async (c) => {
    const request = c.get('discovery');
    const notebookId = idParam(c, 'v');
    const denied = await guard(request, notebookId);
    if (denied) return fail(c, denied);

    const found = await useCases.attachments(request).execute({ notebookId });
    return present(c, found, (answer) => answer);
  });

  app.get('/notebooks/:v/table-uses', async (c) => {
    const request = c.get('discovery');
    const notebookId = idParam(c, 'v');
    const denied = await guard(request, notebookId);
    if (denied) return fail(c, denied);

    const found = await useCases.tableUses(request).execute({ notebookId });
    return present(c, found, (answer) => answer);
  });

  app.get('/notebooks/:v/health', async (c) => {
    const request = c.get('discovery');
    const notebookId = idParam(c, 'v');
    const denied = await guard(request, notebookId);
    if (denied) return fail(c, denied);

    const health = await useCases.health(request).execute({ notebookId });
    // Once, under the name RN-DSC-004 gives them: this route used to answer the
    // same list twice, the second time as broken links, which nothing here is.
    return present(c, health, (value) => ({
      orphans: value.orphans,
      pendingLinks: value.pending,
      unshownFiles: value.unshownFiles,
    }));
  });

  app.get('/notebooks/:v/facets', async (c) => {
    const request = c.get('discovery');
    const notebookId = idParam(c, 'v');
    const denied = await guard(request, notebookId);
    if (denied) return fail(c, denied);

    const stats = await useCases.facets(request).execute({ notebookId });
    return present(c, stats, (value) => value);
  });

  app.get('/notebooks/:v/note-facets', async (c) => {
    const request = c.get('discovery');
    const notebookId = idParam(c, 'v');
    const denied = await guard(request, notebookId);
    if (denied) return fail(c, denied);

    const found = await useCases.noteFacets(request).execute({ notebookId });
    return present(c, found, (notes) => ({ notes }));
  });

  /**
   * What an agent read or wrote, posted by the connector with the token it
   * called the tool with (#495, RN-DSC-068). The person and the connector come
   * from the token and its binding; the name the connector gives its person is
   * shown on the screen and decides nothing.
   */
  app.post('/notebooks/:v/activity', async (c) => {
    const request = c.get('discovery');
    const notebookId = idParam(c, 'v');
    const denied = await guard(request, notebookId);
    if (denied) return fail(c, denied);
    const body = (await c.req.json().catch(() => ({}))) as Record<string, unknown>;
    const text = (key: string): string | undefined =>
      typeof body[key] === 'string' && body[key] !== '' ? (body[key] as string) : undefined;
    const id = (key: string): string | undefined => {
      const raw = text(key);
      return raw === undefined ? undefined : (canonicalUlid(raw) ?? undefined);
    };
    const recorded = await useCases.recordActivity(request).execute({
      notebookId,
      who: request.agent
        ? {
            userId: request.agent.userId,
            client: request.agent.client,
            person: (text('person') ?? '').slice(0, 60),
            // The agent profile it worked as (#586), shown beside the client.
            ...(text('profile') ? { profile: (text('profile') ?? '').slice(0, 40) } : {}),
            // What the Audit page lists the read under (#602): only what the core verified.
            ...(request.agent.session ? { session: request.agent.session } : {}),
            ...(request.agent.profile ? { verifiedProfile: request.agent.profile } : {}),
          }
        : null,
      kind: text('kind') ?? '',
      tool: text('tool') ?? '',
      noteId: id('noteId'),
      folderId: id('folderId'),
      query: text('query'),
      table: text('table'),
      dashboard: text('dashboard'),
      fileId: id('fileId'),
      // The notes a search returned (#506): identifiers alone, at most fifty.
      noteIds: Array.isArray(body['noteIds'])
        ? (body['noteIds'] as unknown[])
            .map((each) => (typeof each === 'string' ? canonicalUlid(each) : null))
            .filter((each): each is string => each !== null)
            .slice(0, 50)
        : undefined,
      version: typeof body['version'] === 'number' ? body['version'] : undefined,
    });
    return recorded.ok ? c.body(null, 204) : fail(c, recorded.error);
  });

  /**
   * What agents did in the notebook after the entry the page saw last, oldest
   * first: the graph asks every few seconds while it is open (#495).
   */
  app.get('/notebooks/:v/activity', async (c) => {
    const request = c.get('discovery');
    const notebookId = idParam(c, 'v');
    const denied = await guard(request, notebookId);
    if (denied) return fail(c, denied);
    const after = canonicalUlid(c.req.query('after') ?? '');
    const found = await useCases.readActivity(request).execute({ notebookId, after });
    return present(c, found, (entries) => ({ entries }));
  });

  app.post('/notebooks/:v/search', async (c) => {
    const request = c.get('discovery');
    const notebookId = idParam(c, 'v');
    const denied = await guard(request, notebookId);
    if (denied) return fail(c, denied);

    const body = (await c.req.json().catch(() => ({}))) as {
      query?: string;
      k?: number;
    };
    const found = await useCases.search(request).execute({
      notebookId,
      query: String(body.query ?? ''),
      forAgent: request.forAgent,
      ...(typeof body.k === 'number' ? { k: body.k } : {}),
    });
    // What the query looks for, so a note opened from a hit shows where (#610).
    return present(c, found, (hits) => ({
      mode: 'lexical',
      hits,
      terms: highlightedTerms(String(body.query ?? '')),
    }));
  });

  return app;
}
