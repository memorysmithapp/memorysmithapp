/**
 * The Work sessions of an agent (#577): opened with a plan, checked before
 * every write the connector makes, and closed with the agent's account.
 *
 * A session is the person's, in the subscription their token names: only the
 * person who opened it reaches it, and one of anybody else answers as missing
 * (INV-09). The notebooks a session names are not loaded when it opens: a
 * write is authorized by its own route, and a notebook named in a plan
 * reveals nothing about it.
 */

import {
  type Authorship,
  ConcurrencyError,
  DomainError,
  err,
  FolderId,
  Instant,
  NoteId,
  NotebookId,
  ok,
  type Result,
} from '@memorysmithapp/kernel';
import type { RequestContext } from '../domain/access/AuthorizationPolicy.js';
import type {
  NotebookRepository,
  NoteRepository,
  WorkSessionRepository,
} from '../domain/ports/index.js';
import {
  contextRead,
  profileRead,
  skillRead,
  templateRead,
  type WorkCall,
  type WorkIntentDeclaration,
  type WorkIntentProfile,
  type WorkRules,
  WorkSession,
  type WorkSessionResult,
} from '../domain/work/WorkSession.js';
import { loadAuthorized, type NotebookDependencies } from './notebooks.js';

export interface WorkSessionRules extends WorkRules {
  /** The open sessions one person may hold at once. */
  readonly openLimit: number;
}

export interface WorkDependencies extends NotebookDependencies {
  readonly work: WorkSessionRepository;
  readonly workRules: WorkSessionRules;
  readonly notes: NoteRepository;
  readonly notebooks: NotebookRepository;
}

export interface WorkIntentInput {
  readonly kind: string;
  readonly description: string;
  readonly notebooks: readonly string[];
  /** The agent profile it works as, by name (#586). */
  readonly profile?: string | undefined;
}

/** A call the connector records: the gate before a write, the step after it, or a read. */
export interface WorkCallInput {
  readonly phase: 'check' | 'done' | 'read';
  readonly tool: string;
  readonly notebook?: string | undefined;
  readonly folder?: string | undefined;
  readonly note?: string | undefined;
  readonly skill?: string | undefined;
  /**
   * The agent profile a `get_agent_profile` read (#586), or the one a write
   * is made as (#710).
   */
  readonly profile?: string | undefined;
  /** The intent the gate let a write through by, which its step is credited to (#710). */
  readonly intent?: number | undefined;
  readonly createdNotebook?: string | undefined;
}

const NOT_FOUND = 'Work session not found';
/**
 * How many times a whole write of a session is done again when another call
 * changed the session in between. The calls an agent makes many of at once
 * are updates that never conflict (#712); what is left here is opening an
 * intent, closing and a notebook created, against those.
 */
const ATTEMPTS = 6;

/** A short wait, longer at each attempt and never the same twice, so writes that met part. */
function backoff(attempt: number): Promise<void> {
  const ms = Math.round(attempt * 15 * (0.5 + Math.random()));
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/** The session, when it is this person's. */
async function owned(
  deps: Pick<WorkDependencies, 'work'>,
  ctx: RequestContext,
  sessionId: string,
): Promise<Result<WorkSession, DomainError>> {
  const session = await deps.work.find(sessionId.trim().toUpperCase());
  if (!session || !session.userId.equals(ctx.user)) return err(DomainError.notFound(NOT_FOUND));
  return ok(session);
}

/**
 * A change of a session, loaded again and done again when another call
 * changed it in between: an agent may run two tools at once.
 */
async function changed<T>(
  deps: WorkDependencies,
  ctx: RequestContext,
  sessionId: string,
  change: (session: WorkSession) => Result<T, DomainError>,
): Promise<Result<{ session: WorkSession; value: T }, DomainError>> {
  for (let attempt = 1; ; attempt++) {
    const session = await owned(deps, ctx, sessionId);
    if (!session.ok) return session;
    const value = change(session.value);
    if (!value.ok) {
      // A refusal still counts as a call: the session saw the agent at work.
      return value;
    }
    const saved = await deps.work.save(session.value);
    if (saved.ok) return ok({ session: session.value, value: value.value });
    if (!(saved.error instanceof ConcurrencyError) || attempt >= ATTEMPTS) return saved;
    await backoff(attempt);
  }
}

/**
 * Whether a write may be recorded in this session (#577): it is the person's,
 * in the subscription the repository holds, and still open. With it, the
 * agent profile the write was made as (#586): the one the connector named,
 * as an intent of the session declared it, or none when no intent works as it.
 */
export async function holdsOpenWorkSession(
  work: WorkSessionRepository,
  rules: WorkRules,
  ctx: RequestContext,
  sessionId: string,
  now: Instant = Instant.now(),
  profile: string | null = null,
): Promise<{ readonly profile: string | null } | null> {
  const session = await work.find(sessionId.trim().toUpperCase());
  if (!session || !session.userId.equals(ctx.user) || session.statusAt(rules, now) !== 'open') {
    return null;
  }
  const wanted = profile?.trim().toLowerCase() ?? '';
  const declared = wanted
    ? session.intents.find((intent) => intent.profile?.name.toLowerCase() === wanted)
    : undefined;
  return { profile: declared?.profile?.name ?? null };
}

/**
 * The agent profile an intent works as (#586, RN-KNW-106), resolved against
 * the notebooks it names: the one it names, the only one they declare when it
 * names none, and a refusal listing them when they declare several. A notebook
 * the person cannot read, or one this subscription does not hold, declares
 * none, so a plan reveals nothing about it.
 */
async function resolveProfile(
  deps: WorkDependencies,
  ctx: RequestContext,
  intent: WorkIntentInput,
): Promise<Result<WorkIntentDeclaration, DomainError>> {
  const declared: WorkIntentProfile[] = [];
  for (const raw of new Set(intent.notebooks.map((each) => each.trim().toUpperCase()))) {
    const id = NotebookId.create(raw);
    if (!id.ok) continue;
    const readable = await loadAuthorized(deps, ctx, id.value, 'read');
    if (!readable.ok) continue;
    for (const profile of await deps.slots.listAgentProfiles(id.value)) {
      declared.push({ notebook: id.value.value, name: profile.name });
    }
  }
  const base = { kind: intent.kind, description: intent.description, notebooks: intent.notebooks };
  const names = declared.map((each) => each.name);
  const wanted = intent.profile?.trim();
  if (wanted) {
    const found = declared.find((each) => each.name.toLowerCase() === wanted.toLowerCase());
    if (found) return ok({ ...base, profile: found });
    return err(
      DomainError.validation(
        declared.length === 0
          ? `No notebook of this intent declares an agent profile, so it cannot work as ${wanted}. Leave profile out.`
          : `No notebook of this intent declares the agent profile ${wanted}. The profiles it declares are: ${names.join(', ')}.`,
        { reason: 'profile-unknown', profile: wanted, profiles: names },
      ),
    );
  }
  if (declared.length === 0) return ok({ ...base, profile: null });
  if (declared.length === 1) return ok({ ...base, profile: declared[0] ?? null });
  return err(
    DomainError.validation(
      `The notebooks of this intent declare several agent profiles: ${names.join(', ')}. ` +
        'Name the one the intent works as in profile, after reading their descriptions in get_notebook_context.',
      { reason: 'profile-required', profiles: names },
    ),
  );
}

export class BeginWorkSession {
  constructor(private readonly deps: WorkDependencies) {}

  async execute(input: {
    ctx: RequestContext;
    by: Authorship;
    intent: WorkIntentInput;
    now?: Instant;
  }): Promise<Result<WorkSession, DomainError>> {
    const now = input.now ?? Instant.now();
    const agent = input.by.agent;
    if (!agent) {
      return err(
        DomainError.validation('A Work session is opened by an agent, through the connector'),
      );
    }
    const rules = this.deps.workRules;
    const open = (await this.deps.work.unclosedOf(input.ctx.user.value)).filter(
      (each) => each.statusAt(rules, now) === 'open',
    );
    const intent = await resolveProfile(this.deps, input.ctx, input.intent);
    if (!intent.ok) return intent;
    if (open.length >= rules.openLimit) {
      // Named one by one, so the person can tell which to close (#711): a
      // session is one assistant's work, and never takes another's intents.
      const named = open
        .sort((a, b) => a.sessionId.localeCompare(b.sessionId))
        .map((each) => ({
          sessionId: each.sessionId,
          agent: each.agent.clientName,
          startedAt: each.startedAt.toISOString(),
          endsBy: each.expiresAt(rules).toISOString(),
          intents: each.intents.map((intent) => `${intent.kind}: ${intent.description}`),
        }));
      return err(
        DomainError.limitExceeded(
          [
            `This person already holds ${open.length} open Work sessions, the most at once:`,
            ...named.map(
              (each) =>
                `- ${each.sessionId}, opened by ${each.agent} at ${each.startedAt}, ending by itself at ${each.endsBy} if nothing calls it: ${each.intents.join('; ')}`,
            ),
            'A Work session is one assistant’s work: never add an intent to a session you did not open. ' +
              'Close one you opened and no longer need with finish_work, naming it, then begin again. ' +
              'A session another assistant opened is its work: tell the person which sessions are open, ' +
              'and close one only when they say so.',
          ].join('\n'),
          { open: named },
        ),
      );
    }
    const session = WorkSession.begin({
      rules,
      userId: input.ctx.user,
      agent,
      intent: intent.value,
      now,
    });
    if (!session.ok) return session;
    const saved = await this.deps.work.save(session.value);
    return saved.ok ? ok(session.value) : saved;
  }
}

export class AddWorkIntent {
  constructor(private readonly deps: WorkDependencies) {}

  async execute(input: {
    ctx: RequestContext;
    sessionId: string;
    intent: WorkIntentInput;
    now?: Instant;
  }): Promise<Result<WorkSession, DomainError>> {
    // The session is the person's before anything about the notebooks it names
    // is looked at: a session of somebody else answers as missing (INV-09).
    const session = await owned(this.deps, input.ctx, input.sessionId);
    if (!session.ok) return session;
    const intent = await resolveProfile(this.deps, input.ctx, input.intent);
    if (!intent.ok) return intent;
    const done = await changed(this.deps, input.ctx, input.sessionId, (session) =>
      session.addIntent(this.deps.workRules, intent.value, input.now ?? Instant.now()),
    );
    return done.ok ? ok(done.value.session) : done;
  }
}

/**
 * The gate (RN-KNW-101), the step after a write, and the reads. A note write
 * is checked against the folder it lands in: the Template of that folder is a
 * read it waits on, when the folder carries one.
 */
export class RecordWorkCall {
  constructor(private readonly deps: WorkDependencies) {}

  async execute(input: {
    ctx: RequestContext;
    sessionId: string;
    call: WorkCallInput;
    now?: Instant;
  }): Promise<Result<{ session: WorkSession; intent: number | null }, DomainError>> {
    const now = input.now ?? Instant.now();
    const rules = this.deps.workRules;
    const call = input.call;
    const notebook = call.notebook ? call.notebook.trim().toUpperCase() : null;

    if (call.phase === 'read') {
      const key = readOf(call, notebook);
      if (!key.ok) return key;
      const session = await owned(this.deps, input.ctx, input.sessionId);
      if (!session.ok) return session;
      const read = session.value.read(rules, key.value, now);
      if (!read.ok) return read;
      // Added to the session as it stands: reads made at once all land (#712).
      await this.deps.work.addRead(session.value, key.value, now);
      return ok({ session: session.value, intent: null });
    }

    const work: WorkCall = {
      tool: call.tool,
      notebook,
      folder:
        notebook && rules.noteWrites.includes(call.tool)
          ? await folderOf(this.deps, notebook, call)
          : null,
      profile: call.profile ?? null,
    };
    if (call.phase === 'check') {
      const session = await owned(this.deps, input.ctx, input.sessionId);
      if (!session.ok) return session;
      const checked = session.value.check(rules, work, now);
      if (!checked.ok) return checked;
      await this.deps.work.touch(session.value, now);
      return ok({ session: session.value, intent: checked.value });
    }
    const createdNotebook = call.createdNotebook ? call.createdNotebook.trim().toUpperCase() : null;
    const done = { ...work, createdNotebook, intent: call.intent ?? null };
    if (createdNotebook) {
      // A notebook created joins its intent, and the session's pointers: a whole write.
      const changedSession = await changed(this.deps, input.ctx, input.sessionId, (session) => {
        session.done(rules, done, now);
        return ok(undefined);
      });
      return changedSession.ok
        ? ok({ session: changedSession.value.session, intent: null })
        : changedSession;
    }
    const session = await owned(this.deps, input.ctx, input.sessionId);
    if (!session.ok) return session;
    const credited = session.value.credited(rules, done);
    if (credited) {
      session.value.done(rules, done, now);
      // Added to the intents as they stand: steps recorded at once all land (#712).
      await this.deps.work.addRan(session.value, credited.intents, call.tool);
    }
    return ok({ session: session.value, intent: null });
  }
}

/**
 * The folder a note write lands in, and whether it carries a Template: the
 * folder it names, or the one its note is in. A notebook this subscription
 * does not hold, as one shared from another is, answers none.
 */
async function folderOf(
  deps: Pick<WorkDependencies, 'notebooks' | 'notes'>,
  notebookId: string,
  call: { readonly folder?: string | null | undefined; readonly note?: string | null | undefined },
): Promise<{ folderId: string; hasTemplate: boolean } | null> {
  const id = NotebookId.create(notebookId);
  if (!id.ok) return null;
  const notebook = await deps.notebooks.findById(id.value, { for: 'read' });
  if (!notebook || notebook.isDeleted) return null;
  let folder: FolderId | null = null;
  if (call.folder) {
    const named = FolderId.create(call.folder.trim().toUpperCase());
    folder = named.ok ? named.value : null;
  } else if (call.note) {
    const noteId = NoteId.create(call.note.trim().toUpperCase());
    const note = noteId.ok ? await deps.notes.findById(id.value, noteId.value) : null;
    folder = note ? note.folderId : null;
  }
  if (!folder) return null;
  return { folderId: folder.value, hasTemplate: notebook.hasTemplate(folder) };
}

/**
 * A write that reaches the core with a connector's token (#623), as its route
 * says it: the operations of the table of kinds the route does, any one of
 * which may let it through, and where it lands. A route no kind releases
 * names none.
 */
export interface WorkWrite {
  readonly tools: readonly string[];
  readonly notebook: string | null;
  /** The folder a note write names, which it lands in. */
  readonly folder?: string | null;
  /** The note a note write changes, whose folder it lands in when it names none. */
  readonly note?: string | null;
}

/**
 * The gate the core puts before every write of a connector (#623, RN-KNW-101),
 * whatever client sent it: the connector's own, or one that calls the API
 * directly. It asks the session what the connector asks it with a `check`
 * call, through the same `WorkSession.check`, so the two answer alike; and it
 * records nothing, neither a step nor the call, because the connector records
 * the step once the write succeeded, as it did before.
 */
export class CheckWorkWrite {
  constructor(
    private readonly deps: Pick<WorkDependencies, 'work' | 'workRules' | 'notebooks' | 'notes'>,
  ) {}

  async execute(input: {
    ctx: RequestContext;
    /** The session the write names, or null when it names none. */
    sessionId: string | null;
    write: WorkWrite;
    /** The agent profile the write is made as, as the connector names it beside the session (#710). */
    profile?: string | null;
    now?: Instant;
  }): Promise<Result<{ intent: number; tool: string }, DomainError>> {
    const now = input.now ?? Instant.now();
    const rules = this.deps.workRules;
    const { tools } = input.write;
    const notebook = input.write.notebook ? input.write.notebook.trim().toUpperCase() : null;
    if (tools.length === 0) {
      return err(
        DomainError.preconditionFailed(
          'No kind of work releases this write, so an agent does not make it through the connector: the person makes it in MemorySmith.',
          { reason: 'outside-plan', tool: null, notebook },
        ),
      );
    }
    if (!input.sessionId) {
      const kinds = Object.values(rules.kinds)
        .filter((kind) => tools.some((tool) => kind.releases.includes(tool)))
        .map((kind) => kind.kind);
      const named = tools.join(' or ');
      return err(
        DomainError.preconditionFailed(
          `${named} writes, and every write runs in a Work session. Open one with begin_work, ` +
            `declaring what you are about to do as an intent of the kind ${kinds.join(' or ')} ` +
            'with the notebooks it touches, make the reads its answer lists, and send the write ' +
            'again naming the session.',
          { reason: 'session-required', tools, kinds },
        ),
      );
    }
    const session = await owned(this.deps, input.ctx, input.sessionId);
    if (!session.ok) return session;
    // The reads still missing, or the profile to name, say more than an
    // operation outside the plan, when one of the operations of the route is in it.
    const missing = (error: DomainError): boolean => {
      const reason = (error.details as { reason?: unknown } | undefined)?.reason;
      return reason === 'reads-missing' || reason === 'profile-required';
    };
    let refusal: DomainError | null = null;
    for (const tool of tools) {
      const call: WorkCall = {
        tool,
        notebook,
        folder:
          notebook && rules.noteWrites.includes(tool)
            ? await folderOf(this.deps, notebook, input.write)
            : null,
        profile: input.profile ?? null,
      };
      const checked = session.value.check(rules, call, now);
      if (checked.ok) return ok({ intent: checked.value, tool });
      if (!refusal || (missing(checked.error) && !missing(refusal))) refusal = checked.error;
    }
    return err(refusal ?? DomainError.notFound(NOT_FOUND));
  }
}

function readOf(call: WorkCallInput, notebook: string | null): Result<string, DomainError> {
  if (call.tool === 'get_skill' && call.skill) return ok(skillRead(call.skill));
  if (call.tool === 'get_notebook_context' && notebook) return ok(contextRead(notebook));
  if (call.tool === 'get_template' && notebook && call.folder) {
    return ok(templateRead(notebook, call.folder.trim().toUpperCase()));
  }
  if (call.tool === 'get_agent_profile' && notebook && call.profile) {
    return ok(profileRead(notebook, call.profile));
  }
  return err(DomainError.validation(`${call.tool} is not a read a Work session records`));
}

export class FinishWorkSession {
  constructor(private readonly deps: WorkDependencies) {}

  async execute(input: {
    ctx: RequestContext;
    sessionId: string;
    result: WorkSessionResult;
    summary: string;
    now?: Instant;
  }): Promise<Result<WorkSession, DomainError>> {
    const done = await changed(this.deps, input.ctx, input.sessionId, (session) => {
      session.finish(
        this.deps.workRules,
        { result: input.result, summary: input.summary },
        input.now ?? Instant.now(),
      );
      return ok(undefined);
    });
    return done.ok ? ok(done.value.session) : done;
  }
}

export class GetWorkSession {
  constructor(private readonly deps: WorkDependencies) {}

  execute(input: {
    ctx: RequestContext;
    sessionId: string;
  }): Promise<Result<WorkSession, DomainError>> {
    return owned(this.deps, input.ctx, input.sessionId);
  }
}

/**
 * The sessions that touched a notebook, for whoever reads it, as its history
 * is (RN-KNW-103), each narrowed to what concerns that notebook: a session
 * may have worked in other notebooks, which the reader may not reach.
 */
export class ListNotebookWorkSessions {
  constructor(private readonly deps: WorkDependencies) {}

  async execute(input: {
    ctx: RequestContext;
    notebookId: NotebookId;
  }): Promise<Result<WorkSession[], DomainError>> {
    const notebook = await loadAuthorized(this.deps, input.ctx, input.notebookId, 'read');
    if (!notebook.ok) return notebook;
    const id = input.notebookId.value;
    return ok((await this.deps.work.ofNotebook(id, 50)).map((session) => session.narrowedTo(id)));
  }
}
