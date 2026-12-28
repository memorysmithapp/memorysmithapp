/**
 * Every route of the core that does not only read, as the gate of a
 * connector's write sees it (#623, ADR-033): the operations of the table of
 * kinds the route does, and where it lands.
 *
 * A write made with a connector's token is let through only when the person's
 * open Work session releases one of the operations of its route, after the
 * reads that operation waits on (RN-KNW-101). The connector asks the same
 * question before it calls, and is one client of this gate among any other.
 *
 * Every route that is not a GET is listed here, in one of three classes:
 *   - `write`: it does one or more operations of `WORK_KIND_SPECS`, and a
 *     route that serves several tools lets the write through when the plan
 *     releases any of them;
 *   - `read`: a POST that changes nothing of a notebook, or a route of the
 *     sessions themselves, and is never gated;
 *   - `interface`: a write no kind of work releases, which a connector is
 *     refused, since only the person makes it, in the interface.
 * A route that is not listed is refused to a connector as well, and the test
 * of the map fails on it, so a new route never skips the gate unseen.
 */

/** Where a write lands, from its path and its body. */
export interface WriteTarget {
  readonly notebook: string | null;
  readonly folder?: string | null;
  readonly note?: string | null;
}

type Params = Readonly<Record<string, string>>;
type Body = Readonly<Record<string, unknown>> | null;

interface RouteOf {
  readonly method: 'POST' | 'PUT' | 'PATCH' | 'DELETE';
  /** The path as the app registers it, its parameters named as there. */
  readonly path: string;
}

export type ConnectorRoute =
  | (RouteOf & {
      readonly gate: 'write';
      /** The operations of the table of kinds the route does. */
      readonly tools: readonly string[];
      /** Whether where it lands is read from the body. */
      readonly body?: true;
      /**
       * Where it lands, when it is not the notebook of its path: a write that
       * lands in two notebooks is let through only when it may land in both.
       */
      readonly targets?: (params: Params, body: Body) => readonly WriteTarget[];
    })
  | (RouteOf & { readonly gate: 'read' | 'interface'; readonly why: string });

const text = (body: Body, key: string): string | null => {
  const value = body?.[key];
  return typeof value === 'string' && value !== '' ? value : null;
};

/** It lands in no notebook it names, or in one it creates. */
const nowhere = (): readonly WriteTarget[] => [{ notebook: null }];

const write = (
  method: RouteOf['method'],
  path: string,
  tools: readonly string[],
  extra: Partial<Pick<Extract<ConnectorRoute, { gate: 'write' }>, 'body' | 'targets'>> = {},
): ConnectorRoute => ({ method, path, gate: 'write', tools, ...extra });

const read = (method: RouteOf['method'], path: string, why: string): ConnectorRoute => ({
  method,
  path,
  gate: 'read',
  why,
});

const person = (method: RouteOf['method'], path: string, why: string): ConnectorRoute => ({
  method,
  path,
  gate: 'interface',
  why,
});

const NB = '/knowledge/notebooks/:v';
const SESSIONS = 'A route of the Work sessions themselves: the plan, never gated by it.';

export const CONNECTOR_ROUTES: readonly ConnectorRoute[] = [
  // ---- Knowledge: the notebook, its Guidance, its tags and its style
  write('POST', '/knowledge/notebooks', ['create_notebook'], { targets: nowhere }),
  write('PATCH', NB, ['update_notebook']),
  write('DELETE', NB, ['delete_notebook']),
  write('PATCH', `${NB}/style`, ['set_style']),
  write('PUT', `${NB}/tags`, ['set_tags']),
  person('PUT', '/knowledge/personal-tags/:v', "The person's own tags on a notebook (#601)."),
  person(
    'PUT',
    '/knowledge/community-tags/:p',
    "The person's own tags on a model of the community (#653).",
  ),
  write('PUT', `${NB}/guidance`, ['set_guidance']),
  write('DELETE', `${NB}/guidance`, ['delete_guidance']),
  write('PUT', `${NB}/agent-profiles/:p`, ['set_agent_profile']),
  write('DELETE', `${NB}/agent-profiles/:p`, ['delete_agent_profile']),
  person('PUT', `${NB}/limits/:user`, 'The ceiling of a member on a notebook (RN-ACC-006).'),
  person('DELETE', `${NB}/limits/:user`, 'The ceiling of a member on a notebook (RN-ACC-006).'),

  // ---- Knowledge: folders and their Templates
  write('POST', `${NB}/folders`, ['create_folder']),
  write('PATCH', `${NB}/folders/:f`, ['update_folder', 'set_note_order']),
  write('POST', `${NB}/folders/:f/reorder`, ['reorder_folder']),
  write('DELETE', `${NB}/folders/:f`, ['delete_folder']),
  write('PUT', `${NB}/folders/:f/template`, ['set_template']),
  write('DELETE', `${NB}/folders/:f/template`, ['delete_template']),
  write('POST', `${NB}/folders/:f/numbers`, ['next_number']),

  // ---- Knowledge: notes, which land in a folder and wait on its Template
  write('POST', `${NB}/notes`, ['create_note'], {
    body: true,
    targets: (params, body) => [{ notebook: params['v'] ?? null, folder: text(body, 'folderId') }],
  }),
  write('PUT', `${NB}/notes/:n`, ['update_note'], {
    targets: (params) => [{ notebook: params['v'] ?? null, note: params['n'] ?? null }],
  }),
  write('POST', `${NB}/notes/:n/move`, ['move_note'], {
    body: true,
    // A note moved to another notebook leaves one and lands in the other.
    targets: (params, body) => {
      const from = params['v'] ?? null;
      const to = text(body, 'toNotebookId');
      const folder = text(body, 'toFolderId');
      const note = params['n'] ?? null;
      return to && to.toUpperCase() !== from?.toUpperCase()
        ? [
            { notebook: from, note },
            { notebook: to, folder },
          ]
        : [{ notebook: from, folder, note }];
    },
  }),
  write('POST', `${NB}/notes/:n/reorder`, ['reorder_note']),
  write('POST', `${NB}/notes/:n/archive`, ['archive_note']),
  write('POST', `${NB}/notes/:n/unarchive`, ['unarchive_note']),
  write('DELETE', `${NB}/notes/:n`, ['delete_note']),

  // ---- Knowledge: files, tables and dashboards
  write('POST', `${NB}/files`, ['keep_file']),
  write('DELETE', `${NB}/files/:f`, ['delete_file']),
  write('POST', `${NB}/tables`, ['create_table']),
  write('POST', `${NB}/tables/import`, ['import_table']),
  write('PATCH', `${NB}/tables/:t`, ['alter_table']),
  write('DELETE', `${NB}/tables/:t`, ['delete_table']),
  read('POST', `${NB}/tables/:t/query`, 'query_table: a query of the rows, carried in its body.'),
  write('POST', `${NB}/tables/:t/rows`, ['insert_rows']),
  write('PATCH', `${NB}/tables/:t/rows`, ['update_rows']),
  write('POST', `${NB}/tables/:t/rows/delete`, ['delete_rows']),
  write('POST', `${NB}/dashboards`, ['create_dashboard']),
  write('PATCH', `${NB}/dashboards/:d`, ['update_dashboard']),
  write('DELETE', `${NB}/dashboards/:d`, ['delete_dashboard']),
  read('POST', `${NB}/dashboards/:d/data`, 'read_dashboard: the data of a dashboard, filtered.'),

  // ---- Knowledge: the Work sessions
  read('POST', '/knowledge/work-sessions', SESSIONS),
  read('POST', '/knowledge/work-sessions/:w/intents', SESSIONS),
  read('POST', '/knowledge/work-sessions/:w/calls', SESSIONS),
  read('POST', '/knowledge/work-sessions/:w/finish', SESSIONS),

  // ---- Discovery
  read('POST', '/discovery/notebooks/:v/search', 'search_notes: a search, carried in its body.'),
  read(
    'POST',
    '/discovery/notebooks/:v/activity',
    'What a connector read or wrote, for the graph (RN-DSC-068): it changes nothing of the notebook.',
  ),

  // ---- Portability: models and the community
  write('PUT', '/portability/models/:v', ['declare_model']),
  write('POST', '/portability/models/:v/notebooks', ['create_notebook_from_model']),
  write('PUT', '/portability/models/:v/publication', ['publish_model']),
  write('DELETE', '/portability/models/:v/publication', ['withdraw_model']),
  write('POST', '/portability/catalog/:p/notebooks', ['create_notebook_from_community_model'], {
    targets: nowhere,
  }),

  // ---- Portability: uploads in parts
  write('POST', '/portability/uploads', ['begin_file_upload'], {
    body: true,
    targets: (_params, body) => [{ notebook: text(body, 'notebookId') }],
  }),
  write('POST', '/portability/uploads/:t/finish', ['finish_file_upload'], { targets: nowhere }),
  write('DELETE', '/portability/transfers/:t', ['discard_file_upload'], { targets: nowhere }),
  person('POST', '/portability/uploads/:t/link', 'An upload of the interface given a notebook.'),

  // ---- Portability: renders, exports, imports and the notices of a transfer
  read(
    'POST',
    '/portability/notebooks/:v/previews',
    'preview_note and preview_dashboard: a page drawn as the person, kept nowhere.',
  ),
  read('POST', '/portability/notebooks/:v/notes/:n/pdf', 'A print of a note, as the person.'),
  person('POST', '/portability/notebooks/:v/folders/:f/pdf', 'A file of a whole folder.'),
  person('POST', '/portability/notebooks/:v/pdf', 'A file of a whole notebook.'),
  read('POST', '/portability/transfers/:t/download', 'A link to an archive, minted.'),
  person('POST', '/portability/notebooks/:v/export', 'An export of a notebook.'),
  person('POST', '/portability/transfers/:t/read', 'The notice of a transfer, read.'),
  person('POST', '/portability/transfers/:t/cancel', 'A transfer of the person, cancelled.'),
  person('POST', '/portability/imports', 'An import of a notebook from a file.'),
  person('POST', '/portability/imports/from-export', 'An import from a kept export.'),
  person('POST', '/portability/imports/apply', 'An import, started.'),
];

/** The methods that may write; anything else is a read. */
export const WRITE_METHODS: ReadonlySet<string> = new Set(['POST', 'PUT', 'PATCH', 'DELETE']);

interface Compiled {
  readonly route: ConnectorRoute;
  readonly pattern: RegExp;
  readonly names: readonly string[];
  /** Its literal segments: the more, the more specific. */
  readonly literals: number;
}

const COMPILED: readonly Compiled[] = CONNECTOR_ROUTES.map((route) => {
  const segments = route.path.split('/').filter(Boolean);
  const names = segments.filter((each) => each.startsWith(':')).map((each) => each.slice(1));
  const pattern = new RegExp(
    `^/${segments.map((each) => (each.startsWith(':') ? '([^/]+)' : each)).join('/')}/?$`,
  );
  return { route, pattern, names, literals: segments.length - names.length };
});

/** The route a request reaches, and its parameters, or null when none is listed. */
export function connectorRouteOf(
  method: string,
  path: string,
): { route: ConnectorRoute; params: Params } | null {
  let found: { compiled: Compiled; match: RegExpExecArray } | null = null;
  for (const compiled of COMPILED) {
    if (compiled.route.method !== method) continue;
    const match = compiled.pattern.exec(path);
    if (match && (!found || compiled.literals > found.compiled.literals)) {
      found = { compiled, match };
    }
  }
  if (!found) return null;
  const params: Record<string, string> = {};
  found.compiled.names.forEach((name, index) => {
    params[name] = decodeURIComponent(found.match[index + 1] ?? '');
  });
  return { route: found.compiled.route, params };
}

/** Where a write of a route lands: its targets, or the notebook of its path. */
export function targetsOf(
  route: Extract<ConnectorRoute, { gate: 'write' }>,
  params: Params,
  body: Body,
): readonly WriteTarget[] {
  return route.targets ? route.targets(params, body) : [{ notebook: params['v'] ?? null }];
}
