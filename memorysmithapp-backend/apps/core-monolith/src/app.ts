/**
 * The HTTP app of the modular monolith. It mounts each bounded context under
 * its own prefix, which is exactly the routing CloudFront does when the
 * contexts become separate deployables: `api.memorysmith.app/knowledge/*` goes
 * on meaning the same thing (ADR-005).
 *
 * The middleware chain is the two-stage authorization (INV-09):
 *   1. authenticate  -> claims, and a SubscriptionContext when there is one;
 *   2. resolve       -> ownership and workspace roles, cached five minutes.
 * A third stage does not exist here: the decision about a notebook belongs to the
 * service that owns the notebook, and it happens inside its use cases.
 */

import { Hono, type Context, type Next } from 'hono';
import { bodyLimit } from 'hono/body-limit';
import { etag } from 'hono/etag';
import { DomainError, httpStatusFor, ok } from '@memorysmithapp/kernel';
import {
  DEPLOYMENT_HEADERS,
  type Deployment,
  type HealthDto,
  SIGN_IN_FAILURE_MAX_BYTES,
  INVITATION_REFUSALS_ROUTE,
  SIGN_IN_FAILURES_ROUTE,
  WORK_PROFILE_HEADER,
  WORK_SESSION_HEADER,
  CONNECTION_REVOKED,
} from '@memorysmithapp/contracts';
import { authenticate, type TokenVerifier } from '@memorysmithapp/svc-access/adapters/auth';
import {
  createAccessRoutes,
  createConnectorBindingRoutes,
  type AccessRequest,
  type AccessUseCases,
  type ConnectorBindingDependencies,
} from '@memorysmithapp/svc-access/adapters/http';
import {
  createKnowledgeRoutes,
  type KnowledgeRequest,
  type KnowledgeUseCases,
} from '@memorysmithapp/svc-knowledge/adapters/http';
import {
  createAuditRoutes,
  type AuditRequest,
  type AuditUseCases,
  type TimelineSource,
} from '@memorysmithapp/svc-audit/adapters/http';
import {
  createDiscoveryRoutes,
  type DiscoveryRequest,
  type DiscoveryUseCases,
} from '@memorysmithapp/svc-discovery/adapters/http';
import {
  createPortabilityRoutes,
  type PortabilityRequest,
  type PortabilityUseCases,
} from '@memorysmithapp/svc-portability/adapters/http';
import type { NotebookWriter } from '@memorysmithapp/svc-portability/application/import';
import type { FileKeeper } from '@memorysmithapp/svc-portability/application/uploads';
import {
  createPlatformCatalogRoutes,
  createPublicCatalogRoutes,
  type PlatformCaller,
  type PlatformCatalogUseCases,
  type PublicCatalogUseCases,
} from '@memorysmithapp/svc-portability/adapters/catalog-http';
import { annotate, type Channel, webClientOf } from '@memorysmithapp/observability';
import { operationErrorHandler, operationLog } from '@memorysmithapp/observability/hono';
import { signInFailureFieldsOf } from './sign-in-failures.js';
import { connectorRouteOf, targetsOf, WRITE_METHODS } from './work-gate.js';
import {
  freeWriteRefusal,
  isFreeSubscription,
  type DailyLimitRefusal,
} from '@memorysmithapp/svc-access/application/free';
import { isCommunityPath } from './catalog.js';

export interface AppDependencies {
  /** The environment, the version and the commit this function was deployed as (23.3). */
  readonly deployment: Deployment;
  readonly verifier: TokenVerifier;
  /** Factories: the repositories behind them are built per request. */
  readonly accessUseCases: AccessUseCases;
  readonly knowledgeUseCases: KnowledgeUseCases;
  readonly auditUseCases: AuditUseCases;
  readonly discoveryUseCases: DiscoveryUseCases;
  readonly portabilityUseCases: PortabilityUseCases;
  /**
   * The community catalog (#360): what anybody reads of it, served in
   * production by a handler of its own.
   */
  readonly publicCatalog: PublicCatalogUseCases;
  /**
   * What the platform administrator does to the catalog (RN-PRT-100):
   * withdrawing a published model, through the routes of the platform.
   */
  readonly platformCatalog: PlatformCatalogUseCases;
  /**
   * Whether this installation keeps a community catalog. Off, every path of the
   * community answers 404 before it reaches a route, whoever asks; absent, it
   * is on.
   */
  readonly community?: boolean;
  /**
   * Records that an address wants no other invitation, by the token of its
   * message (#741); absent where no person invites.
   */
  readonly refuseInvitations?: (token: unknown) => Promise<void>;
  /** The display name of an account, which the catalog shows of an author (#357). */
  readonly nameOf: (email: string) => Promise<string | null>;
  /** Stage 1 of authorization, for the routes that need a notebook decision. */
  readonly resolveContext: (
    request: AccessRequest,
  ) => Promise<{ ok: true; value: KnowledgeRequest } | { ok: false; error: DomainError }>;
  /**
   * Whether this session may read a given notebook. Discovery answers about
   * notebooks it does not own, so the decision comes from whoever does.
   */
  readonly canReadNotebook: (request: KnowledgeRequest, notebookId: string) => Promise<boolean>;
  /** The notebooks of the Audit page of this person, each read under its own subscription (#602). */
  readonly timelineSourcesFor?: (request: KnowledgeRequest) => Promise<TimelineSource[]>;
  /**
   * Whether the Work session a connector's write names is this person's and
   * open (#577). Only then is it recorded in the write's authorship.
   */
  readonly holdsWorkSession: (
    request: KnowledgeRequest,
    sessionId: string,
    /** The agent profile the connector says the write was made as (#586). */
    profile: string | null,
  ) => Promise<{ readonly profile: string | null } | null>;
  /**
   * Whether a notebook still holds a note, live. Audit asks it before answering
   * anything about a note, and only Knowledge can answer: a deleted folder
   * rewrites nothing under it, so the note that is out of reach looks untouched
   * from every other table (RN-KNW-046).
   */
  readonly notebookHoldsNote: (
    request: KnowledgeRequest,
    notebookId: string,
    noteId: string,
  ) => Promise<boolean>;
  /**
   * Why the content of a note is not given to an agent, or null when it is: an
   * archived note is refused (RN-KNW-121), and only Knowledge knows it is one.
   */
  readonly archivedNoteRefusal: (
    request: KnowledgeRequest,
    notebookId: string,
    noteId: string,
  ) => Promise<DomainError | null>;
  /**
   * What an import writes a notebook with. It is built here, per request, because
   * it joins two contexts that may not import each other.
   */
  readonly notebookWriterFor: (request: KnowledgeRequest) => NotebookWriter;
  /** What an upload in parts becomes a file with, built per request as well (RN-PRT-027). */
  readonly fileKeeperFor: (request: KnowledgeRequest) => FileKeeper;
  /** Where the connector proxy records the connector of a token (ADR-009). */
  readonly connectorBindings: ConnectorBindingDependencies;
  /**
   * The door through the boundary (RN-ACC-026): the request on a notebook of
   * another subscription that an accepted share opens to this session, or
   * null, and the request goes on in the session's own subscription.
   */
  readonly openSharedNotebook: (
    request: KnowledgeRequest,
    notebookId: string,
  ) => Promise<KnowledgeRequest | null>;
  /**
   * The app client of the connector proxy: a token issued to it came through
   * an agent's connector, and its requests are logged on the `mcp` channel.
   * Absent, every request is logged as the interface's.
   */
  readonly connectorClientId?: string;
  /**
   * Why a request made with a connector's token may not run because the person
   * disconnected its connection, recording the attempt, or null (#695).
   */
  readonly refuseDisconnected?: (
    session: AccessRequest,
    path: string,
  ) => Promise<DomainError | null>;
  /**
   * Counts a request of a person of the free subscription, answering why it
   * may not run today, or null (#705, RN-SUB-028). Absent, nothing is counted.
   */
  readonly countFreeRequest?: (session: AccessRequest) => Promise<DailyLimitRefusal | null>;
}

/** The notebook a Knowledge, Discovery or Audit path addresses, when it addresses one. */
const NOTEBOOK_PATH = /^\/(?:knowledge|discovery|audit)\/notebooks\/([^/]+)/;

type Variables = {
  access: AccessRequest;
  knowledge: KnowledgeRequest;
  audit: AuditRequest;
  discovery: DiscoveryRequest;
  portability: PortabilityRequest;
  platformCaller: PlatformCaller;
};

function fail(c: Context, error: DomainError): Response {
  return c.json(
    {
      code: error.code,
      message: error.message,
      ...(error.details ? { details: error.details } : {}),
    },
    httpStatusFor(error) as 400,
  );
}

/**
 * Whether a token was issued to the app client of the connector proxy, so an
 * agent holds it, whoever sends it: the same question `ResolveAuthorship` asks
 * before it looks the connector up.
 */
function isConnectorToken(deps: AppDependencies, session: AccessRequest): boolean {
  return (
    deps.connectorClientId !== undefined && session.credential.clientId === deps.connectorClientId
  );
}

/**
 * Who a request is, told to its log line as soon as it is known: identifiers
 * only, never a name or an address.
 */
function annotateCaller(deps: AppDependencies, session: AccessRequest): void {
  const channel: Channel = isConnectorToken(deps, session) ? 'mcp' : 'web';
  annotate({
    userId: session.profile.userId.value,
    channel,
    ...(session.context ? { subscriptionId: session.context.subscriptionId.value } : {}),
  });
}

/**
 * A request through a connection the person disconnected, answered 401 so the
 * assistant asks the person to connect again (#695), or null when it may run.
 */
async function disconnectedAnswer(
  c: Context,
  deps: AppDependencies,
  session: AccessRequest,
): Promise<Response | null> {
  if (!deps.refuseDisconnected || !isConnectorToken(deps, session)) return null;
  const refused = await deps.refuseDisconnected(session, c.req.path);
  if (!refused) return null;
  c.header('WWW-Authenticate', 'Bearer error="invalid_token", error_description="disconnected"');
  return c.json({ code: CONNECTION_REVOKED, message: refused.message }, 401);
}

/**
 * A request past the daily limit of the free subscription, answered 429 until
 * the day turns (#705, RN-SUB-028), or null when it may run.
 */
async function dailyLimitAnswer(
  c: Context,
  deps: AppDependencies,
  session: AccessRequest,
): Promise<Response | null> {
  if (!deps.countFreeRequest || !session.context) return null;
  if (!isFreeSubscription(session.context.subscriptionId.value)) return null;
  const refused = await deps.countFreeRequest(session);
  if (!refused) return null;
  const seconds = Math.max(1, Math.ceil((Date.parse(refused.retryAt) - Date.now()) / 1000));
  c.header('Retry-After', String(seconds));
  return c.json(
    { code: refused.code, message: refused.message, details: { retryAt: refused.retryAt } },
    429,
  );
}

/**
 * The routes that carry a read in the body of a POST, the only ones of that
 * method a person of the free subscription reaches (RN-SUB-027): a Work
 * session or a print reads nothing new and keeps something, and is refused.
 */
const FREE_READS: ReadonlySet<string> = new Set([
  'POST /knowledge/notebooks/:v/tables/:t/query',
  'POST /knowledge/notebooks/:v/dashboards/:d/data',
  'POST /discovery/notebooks/:v/search',
  'POST /portability/transfers/:t/download',
]);

/** Whether a request would keep something, by the map of every route that writes (#623). */
function keepsSomething(method: string, path: string): boolean {
  if (!WRITE_METHODS.has(method)) return false;
  const route = connectorRouteOf(method, path)?.route;
  return !route || !FREE_READS.has(`${route.method} ${route.path}`);
}

/** The methods that only read; every other one may change something. */
const READ_METHODS: ReadonlySet<string> = new Set(['GET', 'HEAD', 'OPTIONS']);

/** The routes of the platform's administrators (RN-SUB-016). */
const PLATFORM_PATH = /^\/access\/platform(?:\/|$)/;

/**
 * Why a request of the account made with a connector's token may not run, or
 * null when it may (#646, RN-AGT-086). An assistant never acts on the account,
 * whatever its Work session: every write under `/access` is the person's, in
 * the interface. Reading stays open, since the connector reads its identity
 * and the notebooks shared with the person, and the routes of the platform
 * answer a connector as they answer anybody who is not its administrator.
 */
function accountRefusal(method: string, path: string): DomainError | null {
  if (PLATFORM_PATH.test(path)) return DomainError.forbidden('Not found');
  if (READ_METHODS.has(method)) return null;
  return DomainError.preconditionFailed(
    'This changes the account, which an agent never does, whatever its Work session: the ' +
      'person makes it in MemorySmith. Nothing was done.',
    { reason: 'account' },
  );
}

/**
 * Why a connector's write may not run, or null when it may (#623): its route,
 * from the map of every route that writes, checked against the Work session
 * the write names. A route that only reads passes; one the map does not list,
 * or one no kind of work releases, is refused whatever the session.
 */
async function connectorWriteRefusal(
  c: Context,
  deps: AppDependencies,
  request: KnowledgeRequest,
  sessionId: string | null,
): Promise<DomainError | null> {
  const reached = connectorRouteOf(c.req.method, c.req.path);
  if (reached?.route.gate === 'read') return null;
  const route = reached?.route.gate === 'write' ? reached.route : null;
  let body: Record<string, unknown> | null = null;
  if (route?.body) {
    // Read once here and kept by the request, so the route reads it again.
    const parsed: unknown = await c.req.json().catch(() => null);
    body =
      typeof parsed === 'object' && parsed !== null ? (parsed as Record<string, unknown>) : null;
  }
  const targets = route && reached ? targetsOf(route, reached.params, body) : [{ notebook: null }];
  const gate = deps.knowledgeUseCases.checkWorkWrite(request);
  for (const target of targets) {
    const checked = await gate.execute({
      ctx: request.ctx,
      sessionId,
      write: { tools: route?.tools ?? [], ...target },
      // The profile the write is made as, which picks its intent when the
      // intents that release it work as different ones (#710).
      profile: c.req.header(WORK_PROFILE_HEADER)?.trim() || null,
    });
    if (!checked.ok) return checked.error;
  }
  return null;
}

export function createApp(deps: AppDependencies): Hono<{ Variables: Variables }> {
  const app = new Hono<{ Variables: Variables }>();

  /**
   * One line per request, written when its answer is known, under the
   * correlation id the connector handed or the one the gateway gave. First, so
   * a refusal and a preflight are written too.
   */
  app.use('*', operationLog());
  app.onError(operationErrorHandler);

  /**
   * Every response says what answered it, a refusal and a preflight included:
   * after a deploy, the version on the wire is the proof that the new artefact
   * is the one serving.
   */
  app.use('*', async (c, next) => {
    await next();
    c.res.headers.set(DEPLOYMENT_HEADERS.environment, deps.deployment.environment);
    c.res.headers.set(DEPLOYMENT_HEADERS.version, deps.deployment.version);
  });

  /**
   * The reads an open notebook repeats every half minute (#547): its
   * structure, its notes, its files and its names. Each answer carries the tag
   * of its body, the browser sends it back on the next read, and an answer
   * that did not change goes back as a `304` with no body, so a poll of a
   * notebook nobody touched transfers nothing. Every read is still
   * authenticated and authorized first: the tag only spares the bytes, and
   * `no-cache` has the browser ask every time, never answering from its cache
   * alone. `Vary: Authorization` keeps one session's copy from another's.
   */
  const tagged = etag();
  const revalidated = async (c: Context, next: Next) => {
    await tagged(c, next);
    if (c.req.method !== 'GET' || !(c.res.ok || c.res.status === 304)) return;
    c.res.headers.set('Cache-Control', 'private, no-cache');
    c.res.headers.set('Vary', 'Authorization');
  };
  for (const path of [
    '/knowledge/notebooks/:notebookId',
    '/knowledge/notebooks/:notebookId/notes',
    '/knowledge/notebooks/:notebookId/files',
    '/discovery/notebooks/:notebookId/names',
  ]) {
    app.use(path, revalidated);
  }

  app.get('/health', (c) =>
    c.json({
      status: 'ok',
      environment: deps.deployment.environment,
      version: deps.deployment.version,
      commit: deps.deployment.commit,
    } satisfies HealthDto),
  );

  /**
   * A sign-in that failed at the provider, told by the callback of the
   * interface (#735). Anybody may send it, since the sign-in failed and there
   * is no session: it reads a small body, writes what has a shape on the line
   * of this request, and answers the same whatever it held.
   */
  app.post(
    SIGN_IN_FAILURES_ROUTE,
    bodyLimit({
      maxSize: SIGN_IN_FAILURE_MAX_BYTES,
      onError: (c) => c.body(null, 413),
    }),
    async (c) => {
      const report: unknown = await c.req.json().catch(() => null);
      annotate(signInFailureFieldsOf(report, c.req.header('user-agent')));
      return c.body(null, 204);
    },
  );

  /**
   * An address that asks for no other invitation (#741, RN-SUB-040). It has no
   * account, so there is no session: the token of the message it received says
   * which address it is, and the answer is the same whatever the token held.
   */
  app.post(
    INVITATION_REFUSALS_ROUTE,
    bodyLimit({ maxSize: 512, onError: (c) => c.body(null, 413) }),
    async (c) => {
      const body = (await c.req.json().catch(() => null)) as { token?: unknown } | null;
      await deps.refuseInvitations?.(body?.token);
      return c.body(null, 204);
    },
  );

  /**
   * The preflight. The HTTP API is what adds the CORS headers, but the default
   * route captures every method, so OPTIONS still reaches us and has to be
   * answered: a 404 here fails the preflight, and with it every browser call
   * that carries an Authorization header, which is all of them.
   *
   * No CORS header is written here on purpose. Two sources writing the same
   * header is worse than none: the browser rejects a duplicated
   * Access-Control-Allow-Origin outright.
   */
  app.options('*', () => new Response(null, { status: 204 }));

  /**
   * Mounted BEFORE the session middleware of Access, which it must never reach:
   * the connector proxy calls it signed with IAM and carries no session of its
   * own, and the token it binds travels in the body (ADR-009).
   */
  app.route('/access/connector-bindings', createConnectorBindingRoutes(deps.connectorBindings));

  /**
   * The community catalog as anybody reads it, an account or none (#360). In
   * production the gateway hands these paths to a handler of their own, with
   * permissions limited to the catalog; here they answer the same, for the
   * suite and a workstation.
   */
  if (deps.community === false) {
    app.use('*', async (c, next) => {
      if (isCommunityPath(c.req.path)) return fail(c, DomainError.notFound('Not found'));
      await next();
    });
  } else {
    app.route('/public/catalog', createPublicCatalogRoutes(deps.publicCatalog));
  }

  app.use('/access/*', async (c: Context<{ Variables: Variables }>, next: Next) => {
    const session = await authenticate(deps.verifier, c.req.header('authorization'));
    if (!session.ok) return fail(c, session.error);
    annotateCaller(deps, session.value);
    const disconnected = await disconnectedAnswer(c, deps, session.value);
    if (disconnected) return disconnected;
    const limited = await dailyLimitAnswer(c, deps, session.value);
    if (limited) return limited;
    // A connector's token acts on no account (#646): a write here is refused
    // whatever its session, and the platform is not there for it even when
    // its person administers it. The binding of the proxy never reaches this
    // point: it is answered above, carrying no session of its own.
    if (isConnectorToken(deps, session.value)) {
      const refused = accountRefusal(c.req.method, c.req.path);
      if (refused) return fail(c, refused);
    }
    // Each load of the web app asks for its session once: its line says which
    // browser opened it, as a family, so a person asked to sign in again can
    // be told apart from one moving between browsers (#526).
    if (c.req.method === 'GET' && c.req.path === '/access/session') {
      annotate({ webClient: webClientOf(c.req.header('user-agent')) });
    }
    c.set('access', session.value);
    await next();
  });

  /**
   * Knowledge, Discovery, Audit and Portability all need the notebook decision,
   * so they share the same second stage. A platform session carries no
   * subscription, so nothing downstream is even constructible: it fails HERE,
   * at composition, and not at a role check (RN-SUB-016).
   */
  app.use(
    '/:context{knowledge|discovery|audit|portability}/*',
    async (c: Context<{ Variables: Variables }>, next: Next) => {
      const session = await authenticate(deps.verifier, c.req.header('authorization'));
      if (!session.ok) return fail(c, session.error);
      annotateCaller(deps, session.value);
      const disconnected = await disconnectedAnswer(c, deps, session.value);
      if (disconnected) return disconnected;
      const limited = await dailyLimitAnswer(c, deps, session.value);
      if (limited) return limited;
      c.set('access', session.value);

      const found = await deps.resolveContext(session.value);
      if (!found.ok) return fail(c, found.error);
      // A connector's write names the Work session it was made in (#577): the
      // session must be this person's and open, and it is then recorded in the
      // write's authorship, which the audit trail keeps (RN-KNW-104). The
      // routes of the sessions themselves take none.
      const named = c.req.header(WORK_SESSION_HEADER)?.trim();
      let resolved = found;
      if (
        named &&
        !c.req.path.startsWith('/knowledge/work-sessions') &&
        found.value.authorship.ok &&
        found.value.authorship.value.agent
      ) {
        // The agent profile beside it (#586) is recorded only as an intent of
        // that session declared it: a name no intent works as records none.
        const held = await deps.holdsWorkSession(
          found.value,
          named,
          c.req.header(WORK_PROFILE_HEADER)?.trim() || null,
        );
        if (!held) {
          return fail(c, DomainError.notFound('Work session not found'));
        }
        resolved = {
          ok: true,
          value: {
            ...found.value,
            authorship: ok(
              found.value.authorship.value.inWorkSession(named.toUpperCase(), held.profile),
            ),
          },
        };
      }
      // And the write itself is checked against that session's plan (#623,
      // RN-KNW-101), whatever client sent it: the connector asked the same
      // question before it called, and a client calling the API directly is
      // held to the same answer. The interface's writes carry no agent.
      if (
        WRITE_METHODS.has(c.req.method) &&
        found.value.authorship.ok &&
        found.value.authorship.value.agent
      ) {
        const refused = await connectorWriteRefusal(c, deps, found.value, named || null);
        if (refused) return fail(c, refused);
      }
      // The connector the proxy bound this token to, by the name it gave itself.
      const authorship = resolved.value.authorship;
      if (authorship.ok && authorship.value.agent) {
        annotate({ channel: 'mcp', agentClient: authorship.value.agent.clientName });
      }
      // A notebook shared with this session reads under the subscription that
      // owns it, as this person, read-only (RN-ACC-026, RN-ACC-027). Portability
      // is not among the paths: an export of a shared notebook is kept where
      // the person asking is, and its use case reads the share itself.
      const addressed = NOTEBOOK_PATH.exec(c.req.path)?.[1];
      const request =
        (addressed ? await deps.openSharedNotebook(resolved.value, addressed) : null) ??
        resolved.value;
      // The free subscription keeps nothing of a person (#705, RN-SUB-027):
      // whatever the role and whoever sends it, a write that would land in it
      // is refused. A notebook shared with the person lands where it lives.
      if (
        isFreeSubscription(request.subscription.subscriptionId.value) &&
        keepsSomething(c.req.method, c.req.path)
      ) {
        return fail(c, freeWriteRefusal());
      }
      c.set('knowledge', request);
      const canRead = (notebookId: string): Promise<boolean> =>
        deps.canReadNotebook(request, notebookId);
      // A connector asks, whether its token is bound to a person or not: a
      // person's own session always has an authorship with no agent.
      const forAgent = !authorship.ok || authorship.value.agent !== null;
      const contentRefusal = async (notebookId: string, noteId: string) =>
        forAgent ? deps.archivedNoteRefusal(request, notebookId, noteId) : null;
      c.set('audit', {
        subscription: request.subscription,
        canRead,
        // A request opened through a share is a guest's (RN-ACC-026).
        guest: request.ctx.share !== undefined,
        // The whole chain in one question: the notebook the caller addressed,
        // and the note that notebook holds at this instant.
        holdsNote: async (notebookId: string, noteId: string) =>
          (await canRead(notebookId)) &&
          (await deps.notebookHoldsNote(request, notebookId, noteId)),
        contentRefusal,
        timelineSources: async () =>
          deps.timelineSourcesFor ? deps.timelineSourcesFor(request) : [],
      });
      c.set('discovery', {
        subscription: request.subscription,
        // Discovery holds no notebook, so whether the caller may read one is
        // answered by the context that owns it.
        canRead,
        forAgent,
        // The person and the connector of an agent's request, which is what
        // records an agent's activity for the graph (#495, RN-AGT-001).
        agent:
          authorship.ok && authorship.value.agent
            ? {
                userId: authorship.value.user.value,
                client: authorship.value.agent.clientName,
                session: authorship.value.workSession,
                profile: authorship.value.agentProfile,
              }
            : null,
      });
      // Portability holds no notebook either, and asks the same question — plus
      // one more, because an import WRITES: whoever is importing is who every
      // write of it is attributed to (INV-07).
      c.set('portability', {
        subscription: resolved.value.subscription,
        // A notebook shared with this person reads too, for an export: the
        // use case reads it through the share, and keeps the archive here
        // (RN-ACC-027). Every write of Portability stays in this subscription.
        canRead: async (notebookId: string) =>
          (await canRead(notebookId)) ||
          (await deps.openSharedNotebook(resolved.value, notebookId)) !== null,
        contentRefusal,
        authorship: resolved.value.authorship,
        write: deps.notebookWriterFor(resolved.value),
        files: deps.fileKeeperFor(resolved.value),
        // A print is drawn as the person who asked (RN-PRT-031): the renderer
        // opens the page with the very token this request was authenticated by.
        accessToken: (c.req.header('authorization') ?? '').replace(/^Bearer\s+/i, ''),
        // Declaring a model is the owner's (#353).
        isOwner: resolved.value.ctx.isOwner,
        // The catalog shows the name of an author, never the e-mail (#357).
        author: async () => ({
          name: await deps.nameOf(session.value.profile.email.value),
          email: session.value.profile.email.value,
        }),
      });
      await next();
    },
  );

  /**
   * The platform administrator withdraws a published model (RN-PRT-100). It is
   * a route of the platform, behind the session of Access, whose session
   * carries no subscription (INV-12): the catalog entry names the one the
   * withdrawal writes in, and a connector's token never reaches it (#646).
   */
  app.use(
    '/access/platform/catalog/*',
    async (c: Context<{ Variables: Variables }>, next: Next) => {
      const session = c.get('access');
      c.set('platformCaller', {
        userId: session.profile.userId,
        isPlatformAdmin: session.profile.isPlatformAdmin,
      });
      await next();
    },
  );
  app.route('/access/platform/catalog', createPlatformCatalogRoutes(deps.platformCatalog));
  app.route('/access', createAccessRoutes(deps.accessUseCases));
  app.route('/knowledge', createKnowledgeRoutes(deps.knowledgeUseCases));
  app.route('/discovery', createDiscoveryRoutes(deps.discoveryUseCases));
  app.route('/audit', createAuditRoutes(deps.auditUseCases));
  app.route('/portability', createPortabilityRoutes(deps.portabilityUseCases));

  return app;
}
