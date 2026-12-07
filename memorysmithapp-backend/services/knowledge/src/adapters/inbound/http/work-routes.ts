/**
 * The HTTP surface of the Work sessions (#577). The connector opens one,
 * adds intents to it, records each call through it and closes it; the
 * interface lists the sessions that touched a notebook. A session is the
 * person's: anybody else's answers as missing (INV-09).
 */

import type { Context, Hono } from 'hono';
import {
  workCallRequestSchema,
  workFinishRequestSchema,
  workIntentRequestSchema,
  type WorkSessionDto,
  type WorkStepDto,
} from '@memorysmithapp/contracts';
import {
  type Authorship,
  DomainError,
  Instant,
  NotebookId,
  type Result,
} from '@memorysmithapp/kernel';
import type { RequestContext } from '../../../domain/access/AuthorizationPolicy.js';
import type { WorkSession, WorkStepView } from '../../../domain/work/WorkSession.js';
import type {
  AddWorkIntent,
  BeginWorkSession,
  CheckWorkWrite,
  FinishWorkSession,
  GetWorkSession,
  ListNotebookWorkSessions,
  RecordWorkCall,
  WorkSessionRules,
} from '../../../application/work-sessions.js';

export interface WorkRequest {
  readonly ctx: RequestContext;
  readonly authorship: Result<Authorship, DomainError>;
}

export interface WorkUseCases<R extends WorkRequest = WorkRequest> {
  readonly workRules: WorkSessionRules;
  readonly beginWorkSession: (request: R) => BeginWorkSession;
  readonly addWorkIntent: (request: R) => AddWorkIntent;
  readonly recordWorkCall: (request: R) => RecordWorkCall;
  /** The gate the core puts before every write of a connector, whatever client sent it (#623). */
  readonly checkWorkWrite: (request: R) => CheckWorkWrite;
  readonly finishWorkSession: (request: R) => FinishWorkSession;
  readonly getWorkSession: (request: R) => GetWorkSession;
  readonly listNotebookWorkSessions: (request: R) => ListNotebookWorkSessions;
}

type Fail = (c: Context, error: DomainError) => Response;

function stepDto(step: WorkStepView): WorkStepDto {
  return {
    id: step.id,
    does: step.does,
    done: step.done,
    ...(step.missing ? { missing: step.missing } : {}),
    ...(step.tools ? { tools: step.tools } : {}),
  };
}

export function workSessionToDto(
  session: WorkSession,
  rules: WorkSessionRules,
  now: Instant = Instant.now(),
): WorkSessionDto {
  const status = session.statusAt(rules, now);
  return {
    sessionId: session.sessionId,
    status,
    userId: session.userId.value,
    agent: session.agent.toJSON(),
    intents: session.intents.map((intent, index) => ({
      kind: intent.kind as WorkSessionDto['intents'][number]['kind'],
      description: intent.description,
      notebooks: [...new Set([...intent.notebooks, ...intent.created])],
      profile: intent.profile?.name ?? null,
      releases: rules.kinds[intent.kind]?.releases ?? [],
      steps: session.stepsOf(rules, index).map(stepDto),
      ran: intent.ran,
      addedAt: intent.addedAt.toISOString(),
    })),
    reads: session.reads,
    startedAt: session.startedAt.toISOString(),
    lastCallAt: session.lastCallAt.toISOString(),
    expiresAt: session.expiresAt(rules).toISOString(),
    finishedAt: session.finishedAt?.toISOString() ?? null,
    result: session.result,
    summary: session.summary,
    pending:
      session.result === 'done'
        ? []
        : session.pending(rules).map((each) => ({
            intent: each.intent,
            kind: each.kind as WorkSessionDto['intents'][number]['kind'],
            steps: each.steps.map(stepDto),
          })),
  };
}

interface BodySchema<T> {
  safeParse(value: unknown):
    | { success: true; data: T }
    | {
        success: false;
        error: { issues: ReadonlyArray<{ path: PropertyKey[]; message: string }> };
      };
}

async function bodyOf<T>(c: Context, schema: BodySchema<T>): Promise<Result<T, DomainError>> {
  const parsed = schema.safeParse((await c.req.json().catch(() => undefined)) ?? {});
  if (!parsed.success) {
    const issue = parsed.error.issues[0];
    const where = issue?.path.length ? `${issue.path.map(String).join('.')}: ` : '';
    return {
      ok: false,
      error: DomainError.validation(`${where}${issue?.message ?? 'The request is not readable'}`),
    };
  }
  return { ok: true, value: parsed.data };
}

export function registerWorkRoutes<R extends WorkRequest>(
  app: Hono<{ Variables: { knowledge: R } }>,
  useCases: WorkUseCases<R>,
  fail: Fail,
): void {
  const rules = useCases.workRules;
  const sessionOf = (c: Context): string => c.req.param('w') ?? '';

  app.post('/work-sessions', async (c) => {
    const request = c.get('knowledge');
    if (!request.authorship.ok) return fail(c, request.authorship.error);
    const body = await bodyOf(c, workIntentRequestSchema);
    if (!body.ok) return fail(c, body.error);
    const begun = await useCases.beginWorkSession(request).execute({
      ctx: request.ctx,
      by: request.authorship.value,
      intent: body.value,
    });
    return begun.ok ? c.json(workSessionToDto(begun.value, rules), 201) : fail(c, begun.error);
  });

  app.get('/work-sessions/:w', async (c) => {
    const request = c.get('knowledge');
    const found = await useCases
      .getWorkSession(request)
      .execute({ ctx: request.ctx, sessionId: sessionOf(c) });
    return found.ok ? c.json(workSessionToDto(found.value, rules)) : fail(c, found.error);
  });

  app.post('/work-sessions/:w/intents', async (c) => {
    const request = c.get('knowledge');
    if (!request.authorship.ok) return fail(c, request.authorship.error);
    const body = await bodyOf(c, workIntentRequestSchema);
    if (!body.ok) return fail(c, body.error);
    const added = await useCases
      .addWorkIntent(request)
      .execute({ ctx: request.ctx, sessionId: sessionOf(c), intent: body.value });
    return added.ok ? c.json(workSessionToDto(added.value, rules)) : fail(c, added.error);
  });

  /** The gate before a write, the step after it, or a read (RN-KNW-101). */
  app.post('/work-sessions/:w/calls', async (c) => {
    const request = c.get('knowledge');
    const body = await bodyOf(c, workCallRequestSchema);
    if (!body.ok) return fail(c, body.error);
    const recorded = await useCases
      .recordWorkCall(request)
      .execute({ ctx: request.ctx, sessionId: sessionOf(c), call: body.value });
    return recorded.ok
      ? c.json({
          sessionId: recorded.value.session.sessionId,
          intent: recorded.value.intent,
          // The profile the write is made as, which the connector names in the
          // header beside the session (#586).
          profile:
            recorded.value.intent === null
              ? null
              : (recorded.value.session.intents[recorded.value.intent]?.profile?.name ?? null),
        })
      : fail(c, recorded.error);
  });

  app.post('/work-sessions/:w/finish', async (c) => {
    const request = c.get('knowledge');
    const body = await bodyOf(c, workFinishRequestSchema);
    if (!body.ok) return fail(c, body.error);
    const finished = await useCases.finishWorkSession(request).execute({
      ctx: request.ctx,
      sessionId: sessionOf(c),
      result: body.value.result,
      summary: body.value.summary,
    });
    return finished.ok ? c.json(workSessionToDto(finished.value, rules)) : fail(c, finished.error);
  });

  app.get('/notebooks/:v/work-sessions', async (c) => {
    const request = c.get('knowledge');
    const notebookId = NotebookId.create(c.req.param('v') ?? '');
    if (!notebookId.ok) return fail(c, notebookId.error);
    const listed = await useCases
      .listNotebookWorkSessions(request)
      .execute({ ctx: request.ctx, notebookId: notebookId.value });
    return listed.ok
      ? c.json({ sessions: listed.value.map((each) => workSessionToDto(each, rules)) })
      : fail(c, listed.error);
  });
}
