/**
 * The notebooks of the Audit page and how each one's lines are read (#602,
 * ADR-036). Which notebooks a person reaches, and under which subscription
 * each is read, is a question of Access and Knowledge; what a line says is
 * Audit's. This module is where they meet:
 *
 * - every notebook of the subscription the person reads today: its entries of
 *   the trail, its Work sessions and the reads the agents made in it;
 * - for the owner, every notebook the subscription ever had that is gone: the
 *   entries of its life alone, which the purge keeps (RN-AUD-011);
 * - every notebook shared with the person and open: the same three, read
 *   under the subscription that owns it, as the share reads (RN-ACC-026).
 */

import type { TimelineLineDto, TimelineNotebookDto } from '@memorysmithapp/contracts';
import type { Instant, NotebookId, SubscriptionContext } from '@memorysmithapp/kernel';
import { lineOfEvent, type TimelineSource } from '@memorysmithapp/svc-audit/adapters/http';
import type { AuditTrail, NotebookRegistry } from '@memorysmithapp/svc-audit/domain';
import type { ActivityEntry } from '@memorysmithapp/svc-discovery/domain';
import type { WorkSession } from '@memorysmithapp/svc-knowledge/domain';
import type { KnowledgeRequest } from '@memorysmithapp/svc-knowledge/adapters/http';
import { ListNotebooks } from '@memorysmithapp/svc-knowledge/application/notebooks';
import { ListNotebookWorkSessions } from '@memorysmithapp/svc-knowledge/application/work-sessions';
import type {
  ConnectorBindingRepository,
  SharedNotebooks,
  ShareRepository,
} from '@memorysmithapp/svc-access/domain/ports';
import { openShared, openSharesOf } from './shares.js';

/** What the composition hands this module, for production and the in-memory wiring alike. */
export interface TimelineDependencies {
  /** The notebooks of the request's subscription it reads, live. */
  readonly readable: (request: KnowledgeRequest) => Promise<Array<{ id: string; name: string }>>;
  /** Every notebook shared with the person and open, as the request that reads it. */
  readonly shared: (
    request: KnowledgeRequest,
  ) => Promise<Array<{ request: KnowledgeRequest; id: string; name: string }>>;
  readonly trailOf: (subscription: SubscriptionContext) => AuditTrail & NotebookRegistry;
  readonly sessionsOf: (request: KnowledgeRequest, notebookId: string) => Promise<WorkSession[]>;
  readonly readsOf: (
    subscription: SubscriptionContext,
    notebookId: string,
    from: string | null,
    to: string | null,
  ) => Promise<ActivityEntry[]>;
  /** The connections of the person, which the account's lines are read from (#695). */
  readonly connectionsOf?: (subscription: SubscriptionContext) => ConnectionsTrail;
}

/** What the Audit page reads of a person's connections (#695). */
export type ConnectionsTrail = Pick<ConnectorBindingRepository, 'connectionsOf' | 'refusalsOf'>;

/**
 * The lines of the person's account (#695): each assistant they disconnected,
 * and each hour in which a disconnected one was refused, with how many times.
 * They belong to no notebook.
 */
export async function linesOfConnections(
  trail: ConnectionsTrail,
  asking: string,
  from: Instant | null,
  to: Instant | null,
): Promise<TimelineLineDto[]> {
  const [connections, refusals] = await Promise.all([
    trail.connectionsOf(asking),
    trail.refusalsOf(asking, from, to),
  ]);
  const base = {
    notebookId: '',
    subject: 'CONNECTION',
    userId: asking,
    you: true,
    profile: null,
    session: null,
  };
  return [
    ...connections.flatMap((connection) =>
      connection.revokedAt && within(connection.revokedAt, from, to)
        ? [
            {
              ...base,
              id: `${connection.connectionId}#disconnected`,
              at: connection.revokedAt.toISOString(),
              kind: 'ConnectorDisconnected',
              subjectId: connection.connectionId,
              agent: connection.agent.clientName,
              detail: { connectedAt: connection.connectedAt.toISOString() },
            },
          ]
        : [],
    ),
    ...refusals.map((each) => ({
      ...base,
      id: `${each.connectionId}#refused#${each.hour.toISOString()}`,
      at: each.lastAt.toISOString(),
      kind: 'ConnectorRefused',
      subjectId: each.connectionId,
      agent: each.agent.clientName,
      detail: { count: each.count, path: each.lastPath },
    })),
  ];
}

const within = (at: Instant, from: Instant | null, to: Instant | null): boolean =>
  (!from || !at.isBefore(from)) && (!to || at.isAtOrBefore(to));

/**
 * The steps of a Work session that fall in the period, as lines (RN-AUD-017).
 * The session comes narrowed to the notebook (RN-KNW-103), so an intent is
 * named by when it was added rather than by its place: the same intent read
 * under two notebooks is one line.
 */
export function linesOfSession(
  session: WorkSession,
  notebookId: string,
  asking: string,
  from: Instant | null,
  to: Instant | null,
): TimelineLineDto[] {
  const base = {
    notebookId,
    subject: 'WORK_SESSION',
    subjectId: session.sessionId,
    userId: session.userId.value,
    you: session.userId.value === asking,
    agent: session.agent.clientName,
    session: session.sessionId,
  };
  const lines: TimelineLineDto[] = [];
  if (within(session.startedAt, from, to)) {
    lines.push({
      ...base,
      id: `${session.sessionId}#start`,
      at: session.startedAt.toISOString(),
      kind: 'WorkSessionStarted',
      profile: null,
      detail: {},
    });
  }
  session.intents.forEach((intent) => {
    if (!within(intent.addedAt, from, to)) return;
    lines.push({
      ...base,
      id: `${session.sessionId}#intent#${intent.addedAt.toISOString()}#${intent.kind}`,
      at: intent.addedAt.toISOString(),
      kind: 'WorkIntentAdded',
      profile: intent.profile?.name ?? null,
      detail: { intent: intent.kind, description: intent.description },
    });
  });
  const finished = session.finishedAt;
  if (finished && within(finished, from, to)) {
    lines.push({
      ...base,
      id: `${session.sessionId}#finish`,
      at: finished.toISOString(),
      kind: 'WorkSessionFinished',
      profile: null,
      detail: {
        ...(session.result ? { result: session.result } : {}),
        ...(session.summary ? { summary: session.summary } : {}),
      },
    });
  }
  return lines;
}

/** A read an agent made, as a line (RN-AUD-018). */
export function lineOfRead(
  entry: ActivityEntry,
  notebookId: string,
  asking: string,
): TimelineLineDto {
  const subject = entry.noteId
    ? ['NOTE', entry.noteId]
    : entry.folderId
      ? ['FOLDER', entry.folderId]
      : entry.fileId
        ? ['FILE', entry.fileId]
        : [null, null];
  return {
    id: entry.id,
    at: entry.at,
    kind: entry.tool === 'search_notes' || entry.query ? 'AgentSearch' : 'AgentRead',
    notebookId,
    subject: subject[0] ?? null,
    subjectId: subject[1] ?? null,
    userId: entry.who?.userId ?? '',
    you: entry.who?.userId === asking,
    agent: entry.who?.client ?? null,
    profile: entry.who?.verifiedProfile ?? null,
    session: entry.who?.session ?? null,
    detail: Object.fromEntries(
      Object.entries({
        tool: entry.tool,
        query: entry.query,
        table: entry.table,
        dashboard: entry.dashboard,
        hits: entry.noteIds?.length,
      }).filter(([, value]) => value !== undefined),
    ),
  };
}

function liveSource(
  deps: TimelineDependencies,
  reader: KnowledgeRequest,
  notebook: TimelineNotebookDto,
  asking: string,
): TimelineSource {
  const id = notebook.notebookId;
  return {
    notebook,
    lines: async (from, to) => {
      const [events, sessions, reads] = await Promise.all([
        deps.trailOf(reader.subscription).activityOf(id, from, to),
        deps.sessionsOf(reader, id).catch(() => []),
        deps
          .readsOf(reader.subscription, id, from?.toISOString() ?? null, to?.toISOString() ?? null)
          .catch(() => []),
      ]);
      return [
        ...events.map((event) => lineOfEvent(event, id, asking)),
        ...sessions.flatMap((session) => linesOfSession(session, id, asking, from, to)),
        ...reads.map((entry) => lineOfRead(entry, id, asking)),
      ];
    },
  };
}

/** The sources of one person's timeline, asked anew on every page. */
export async function timelineSourcesOf(
  request: KnowledgeRequest,
  deps: TimelineDependencies,
): Promise<TimelineSource[]> {
  const asking = request.subscription.userId.value;
  const [readable, shared] = await Promise.all([
    deps.readable(request),
    deps.shared(request).catch(() => []),
  ]);
  const sources = readable.map((notebook) =>
    liveSource(
      deps,
      request,
      { notebookId: notebook.id, name: notebook.name, deleted: false, shared: false },
      asking,
    ),
  );
  // The life of a notebook that is gone stays for the subscription, and the
  // owner answers for the subscription (RN-AUD-011).
  if (request.ctx.isOwner) {
    const live = new Set(readable.map((notebook) => notebook.id));
    const trail = deps.trailOf(request.subscription);
    for (const gone of await trail.notebooksEver(request.subscription.subscriptionId)) {
      if (live.has(gone.notebookId)) continue;
      sources.push({
        notebook: {
          notebookId: gone.notebookId,
          name: gone.name ?? gone.notebookId,
          deleted: true,
          shared: false,
        },
        lines: async (from, to) =>
          (await trail.activityOf(gone.notebookId, from, to)).map((event) =>
            lineOfEvent(event, gone.notebookId, asking),
          ),
      });
    }
  }
  const connections = deps.connectionsOf?.(request.subscription);
  if (connections) {
    sources.push({
      notebook: null,
      lines: (from, to) => linesOfConnections(connections, asking, from, to).catch(() => []),
    });
  }
  for (const each of shared) {
    sources.push(
      liveSource(
        deps,
        each.request,
        { notebookId: each.id, name: each.name, deleted: false, shared: true },
        asking,
      ),
    );
  }
  return sources;
}

type KnowledgeRepositories = ConstructorParameters<typeof ListNotebooks>[0] &
  ConstructorParameters<typeof ListNotebookWorkSessions>[0];

/** The dependencies of the timeline over the ordinary use cases, for production and the tests alike. */
export function timelineDependenciesOf(input: {
  readonly knowledgeOf: (subscription: SubscriptionContext) => KnowledgeRepositories;
  readonly sharing: { readonly shares: ShareRepository; readonly notebooks: SharedNotebooks };
  readonly parse: (raw: string) => NotebookId | null;
  readonly trailOf: TimelineDependencies['trailOf'];
  readonly readsOf: TimelineDependencies['readsOf'];
  readonly connectionsOf?: TimelineDependencies['connectionsOf'];
}): TimelineDependencies {
  return {
    readable: async (request) => {
      const listed = await new ListNotebooks(input.knowledgeOf(request.subscription)).execute({
        ctx: request.ctx,
      });
      return listed.ok
        ? listed.value.map((notebook) => ({ id: notebook.id.value, name: notebook.name.value }))
        : [];
    },
    shared: async (request) => {
      const shares = await openSharesOf(request.subscription.userId, input.sharing);
      const opened = await Promise.all(
        shares.map(async (share) => {
          const through = await openShared(request, share.notebookId.value, {
            ...input.sharing,
            parse: input.parse,
          });
          if (!through) return null;
          const notebook = await input
            .knowledgeOf(through.subscription)
            .notebooks.findById(share.notebookId);
          if (!notebook || notebook.isDeleted) return null;
          return { request: through, id: share.notebookId.value, name: notebook.name.value };
        }),
      );
      return opened.filter((each) => each !== null);
    },
    trailOf: input.trailOf,
    sessionsOf: async (request, notebookId) => {
      const parsed = input.parse(notebookId);
      if (!parsed) return [];
      const listed = await new ListNotebookWorkSessions(
        input.knowledgeOf(request.subscription),
      ).execute({ ctx: request.ctx, notebookId: parsed });
      return listed.ok ? listed.value : [];
    },
    readsOf: input.readsOf,
    ...(input.connectionsOf ? { connectionsOf: input.connectionsOf } : {}),
  };
}
