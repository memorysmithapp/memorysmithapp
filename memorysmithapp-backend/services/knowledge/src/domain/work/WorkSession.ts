/**
 * A Work session (#577): an agent's piece of work, declared as a plan before
 * it writes, and closed with its own account of how it went.
 *
 * The plan is the intents the agent declared. Each intent is a kind, and a
 * kind brings the reads it takes and the operations it releases. The session
 * lets a write through only when an intent releases it and that intent's
 * reads are done (RN-KNW-100, RN-KNW-101); anything else is refused, and the
 * refusal says what to declare or what to read. It is not a transaction:
 * what a write wrote stays, whatever the session ends as (INV-08).
 *
 * The kinds are data the composition root hands in (`WorkRules`): the table
 * lives in the published language, where the connector and the interface
 * read it too, and the domain never imports it.
 */

import {
  type AgentIdentity,
  DomainError,
  err,
  Instant,
  ok,
  type Result,
  type UserId,
  ulid,
} from '@memorysmithapp/kernel';

/** One step of a kind: a read, or one of the operations that do the work. */
export interface WorkStepRule {
  readonly id: string;
  readonly does: string;
  readonly read?: 'skill' | 'context' | 'profile';
  readonly tools?: readonly string[];
}

/** A kind of work, as the table of kinds declares it. */
export interface WorkKindRule {
  readonly kind: string;
  readonly skill: string | null;
  readonly createsNotebook: boolean;
  readonly releases: readonly string[];
  readonly steps: readonly WorkStepRule[];
}

/** What the session is checked against, handed in by the composition root. */
export interface WorkRules {
  readonly kinds: Readonly<Record<string, WorkKindRule>>;
  /** The writes of a note, which take the Template of their folder too. */
  readonly noteWrites: readonly string[];
  /** The tools that match an intent whatever notebooks it names. */
  readonly notebookless: readonly string[];
  readonly idleMs: number;
  readonly intentLimit: number;
  /**
   * The step an intent that works as an agent profile takes first (#586):
   * reading the profile. It joins the steps of the intent, not of its kind.
   */
  readonly profileStep?: WorkStepRule;
}

/** The step of reading the profile, when the rules hand in none. */
const PROFILE_STEP: WorkStepRule = {
  id: 'read-profile',
  does: 'Read the agent profile the intent works as',
  read: 'profile',
};

export type WorkSessionResult = 'done' | 'partial' | 'given-up';
export type WorkSessionStatus = 'open' | 'closed' | 'abandoned';

/** The read a skill makes, as a session records it. */
export function skillRead(name: string): string {
  return `skill:${name}`;
}
/** The read of a notebook's context. */
export function contextRead(notebookId: string): string {
  return `context:${notebookId}`;
}
/** The read of the Template of a folder. */
export function templateRead(notebookId: string, folderId: string): string {
  return `template:${notebookId}/${folderId}`;
}
/** The read of an agent profile of a notebook (#586), whatever the case of its name. */
export function profileRead(notebookId: string, name: string): string {
  return `profile:${notebookId}/${name.trim().toLowerCase()}`;
}

/**
 * The agent profile an intent works as (#586): the notebook that declares it
 * and its name as that notebook declares it.
 */
export interface WorkIntentProfile {
  readonly notebook: string;
  readonly name: string;
}

/** What an intent is declared with. */
export interface WorkIntentDeclaration {
  readonly kind: string;
  readonly description: string;
  readonly notebooks: readonly string[];
  /** The profile it works as, already resolved against its notebooks (RN-KNW-106). */
  readonly profile?: WorkIntentProfile | null;
}

export interface WorkIntent {
  readonly kind: string;
  readonly description: string;
  /** The notebooks the agent declared it touches. */
  readonly notebooks: readonly string[];
  /** The agent profile it works as, or null (#586). */
  readonly profile: WorkIntentProfile | null;
  /** The notebooks the intent created, which it reached without reading. */
  readonly created: readonly string[];
  /** The operations it ran, each once, in the order first run. */
  readonly ran: readonly string[];
  readonly addedAt: Instant;
}

export interface WorkStepView {
  readonly id: string;
  readonly does: string;
  readonly done: boolean;
  readonly missing?: readonly string[];
  readonly tools?: readonly string[];
}

/** A write the gate is asked about: the tool, where it lands and the folder it writes in. */
export interface WorkCall {
  readonly tool: string;
  readonly notebook: string | null;
  /** The folder a note write lands in, and whether it carries a Template. */
  readonly folder?: { readonly folderId: string; readonly hasTemplate: boolean } | null;
  /**
   * The agent profile the write is made as, by name, whatever its case (#710):
   * only an intent that works as it lets the write through. Left out, the
   * write is made as the profile every intent that releases it works as.
   */
  readonly profile?: string | null;
}

/** A write that ran, with the intent the gate let it through by, when the connector names it (#710). */
export interface WorkDone extends WorkCall {
  readonly intent?: number | null;
  readonly createdNotebook?: string | null;
}

/** Why the gate refused, for the connector to word its answer. */
export type WorkRefusal =
  | { readonly reason: 'closed' | 'abandoned'; readonly sessionId: string }
  | {
      readonly reason: 'outside-plan';
      readonly tool: string;
      readonly notebook: string | null;
      /** The profile the write named, which no intent that releases it works as (#710). */
      readonly profile?: string;
    }
  | {
      readonly reason: 'profile-required';
      readonly tool: string;
      /** The profiles the intents that release it work as, null for one that works as none. */
      readonly profiles: readonly (string | null)[];
    }
  | {
      readonly reason: 'reads-missing';
      readonly tool: string;
      readonly intent: number;
      readonly missing: readonly string[];
    };

export interface WorkSessionSnapshot {
  readonly sessionId: string;
  readonly userId: UserId;
  readonly agent: AgentIdentity;
  readonly intents: readonly WorkIntent[];
  readonly reads: readonly string[];
  readonly startedAt: Instant;
  readonly lastCallAt: Instant;
  readonly finishedAt: Instant | null;
  readonly result: WorkSessionResult | null;
  readonly summary: string | null;
  readonly version: number;
}

/** A ULID, the way a session and a notebook are named. */
const SESSION_ID = /^[0-9A-HJKMNP-TV-Z]{26}$/;

/** Whether a text names a session the way the server names one. */
export function isWorkSessionId(value: string): boolean {
  return SESSION_ID.test(value);
}

function refused(message: string, details: WorkRefusal): DomainError {
  return DomainError.preconditionFailed(message, details);
}

export class WorkSession {
  private constructor(
    readonly sessionId: string,
    readonly userId: UserId,
    readonly agent: AgentIdentity,
    private _intents: WorkIntent[],
    private _reads: string[],
    readonly startedAt: Instant,
    private _lastCallAt: Instant,
    private _finishedAt: Instant | null,
    private _result: WorkSessionResult | null,
    private _summary: string | null,
    /** The version it was loaded at; the repository writes only over it. */
    readonly version: number,
  ) {}

  /** A session opened with its first intent, by an agent working for a person. */
  static begin(input: {
    rules: WorkRules;
    userId: UserId;
    agent: AgentIdentity;
    intent: WorkIntentDeclaration;
    now?: Instant;
  }): Result<WorkSession, DomainError> {
    const now = input.now ?? Instant.now();
    const intent = intentOf(input.rules, input.intent, now);
    if (!intent.ok) return intent;
    return ok(
      new WorkSession(
        ulid(),
        input.userId,
        input.agent,
        [intent.value],
        [],
        now,
        now,
        null,
        null,
        null,
        0,
      ),
    );
  }

  static restore(snapshot: WorkSessionSnapshot): WorkSession {
    return new WorkSession(
      snapshot.sessionId,
      snapshot.userId,
      snapshot.agent,
      [...snapshot.intents],
      [...snapshot.reads],
      snapshot.startedAt,
      snapshot.lastCallAt,
      snapshot.finishedAt,
      snapshot.result,
      snapshot.summary,
      snapshot.version,
    );
  }

  get intents(): readonly WorkIntent[] {
    return this._intents;
  }
  get reads(): readonly string[] {
    return this._reads;
  }
  get lastCallAt(): Instant {
    return this._lastCallAt;
  }
  get finishedAt(): Instant | null {
    return this._finishedAt;
  }
  get result(): WorkSessionResult | null {
    return this._result;
  }
  get summary(): string | null {
    return this._summary;
  }

  /** Every notebook the session touches: declared, or created by it. */
  get notebooks(): string[] {
    return [...new Set(this._intents.flatMap((each) => [...each.notebooks, ...each.created]))];
  }

  /** When it is abandoned if nothing calls it. */
  expiresAt(rules: WorkRules): Instant {
    const at = Instant.fromEpochMillis(this._lastCallAt.epochMillis + rules.idleMs);
    return at.ok ? at.value : this._lastCallAt;
  }

  /** Open, closed by the agent, or abandoned: open and quiet past the idle time. */
  statusAt(rules: WorkRules, now: Instant = Instant.now()): WorkSessionStatus {
    if (this._finishedAt) return 'closed';
    return now.epochMillis - this._lastCallAt.epochMillis > rules.idleMs ? 'abandoned' : 'open';
  }

  /** Another intent in the same plan (RN-KNW-100). */
  addIntent(
    rules: WorkRules,
    input: WorkIntentDeclaration,
    now: Instant = Instant.now(),
  ): Result<void, DomainError> {
    const open = this.mustBeOpen(rules, now);
    if (!open.ok) return open;
    if (this._intents.length >= rules.intentLimit) {
      return err(
        DomainError.limitExceeded(
          `A Work session holds at most ${rules.intentLimit} intents. Finish this one with finish_work and begin another.`,
        ),
      );
    }
    const intent = intentOf(rules, input, now);
    if (!intent.ok) return intent;
    this._intents = [...this._intents, intent.value];
    this._lastCallAt = now;
    return ok(undefined);
  }

  /**
   * The gate (RN-KNW-101): the intent that lets this write through, or why
   * none does. An operation no intent releases is outside the plan; one an
   * intent releases runs once that intent's reads are done. When the intents
   * that release it work as different agent profiles, the write names the one
   * it is made as, since the server cannot tell which the agent wrote as
   * (#710, RN-KNW-107).
   */
  check(
    rules: WorkRules,
    call: WorkCall,
    now: Instant = Instant.now(),
  ): Result<number, DomainError> {
    const open = this.mustBeOpen(rules, now);
    if (!open.ok) return open;
    const releasing = this.candidatesFor(rules, call);
    if (releasing.length === 0) {
      return err(
        refused(
          `${call.tool} is not in the plan of this Work session` +
            (call.notebook ? ` for the notebook ${call.notebook}` : '') +
            '. Revise the intent: declare it with add_intent, naming the kind that releases it and the notebook, and read what that kind asks before going on.',
          { reason: 'outside-plan', tool: call.tool, notebook: call.notebook },
        ),
      );
    }
    const wanted = call.profile?.trim() || null;
    const candidates = wanted
      ? releasing.filter((index) => this.profileKeyOf(index) === wanted.toLowerCase())
      : releasing;
    if (wanted && candidates.length === 0) {
      return err(
        refused(
          `No intent of this Work session that releases ${call.tool}` +
            (call.notebook ? ` in the notebook ${call.notebook}` : '') +
            ` works as the agent profile ${wanted}; they work as ${this.profilesOf(releasing).join(', ')}. ` +
            `Write as the profile of one of them, or declare an intent that works as ${wanted} with add_intent.`,
          {
            reason: 'outside-plan',
            tool: call.tool,
            notebook: call.notebook,
            profile: wanted,
          },
        ),
      );
    }
    if (!wanted && new Set(candidates.map((index) => this.profileKeyOf(index))).size > 1) {
      const profiles = [
        ...new Map(
          candidates.map((index) => [
            this.profileKeyOf(index),
            this._intents[index]?.profile?.name ?? null,
          ]),
        ).values(),
      ];
      return err(
        refused(
          `${call.tool} is released by intents of this Work session that work as different agent profiles: ` +
            candidates
              .map(
                (index) =>
                  `intent ${index + 1} as ${this._intents[index]?.profile?.name ?? 'no profile'}`,
              )
              .join(', ') +
            `. Name the one you write as in profile, and call ${call.tool} again.`,
          { reason: 'profile-required', tool: call.tool, profiles },
        ),
      );
    }
    let first: { intent: number; missing: string[] } | null = null;
    for (const index of candidates) {
      const missing = this.missingFor(rules, index, call);
      if (missing.length === 0) {
        this._lastCallAt = now;
        return ok(index);
      }
      first ??= { intent: index, missing };
    }
    const { intent, missing } = first ?? { intent: candidates[0] ?? 0, missing: [] };
    return err(
      refused(
        `${call.tool} waits on reads this Work session has not made: ${missing.join(', ')}. Make them with the session, then call ${call.tool} again.`,
        { reason: 'reads-missing', tool: call.tool, intent, missing },
      ),
    );
  }

  /**
   * The intents a write that ran is credited to (#710): the one the gate let
   * it through by, and every other whose reads were done that releases it as
   * the same agent profile, so a note that is the step of keeping a file and
   * of writing notes counts for both. A write made as another profile counts
   * for none of that profile's intents. With no intent named, the first that
   * the gate would have let it through by.
   */
  credited(rules: WorkRules, call: WorkDone): { by: number; intents: number[] } | null {
    const wanted = call.profile?.trim().toLowerCase() || null;
    const releasing = this.candidatesFor(rules, call).filter(
      (index) => !wanted || this.profileKeyOf(index) === wanted,
    );
    const ready = releasing.filter((index) => this.missingFor(rules, index, call).length === 0);
    const named =
      typeof call.intent === 'number' && releasing.includes(call.intent) ? call.intent : undefined;
    const by = named ?? ready[0] ?? releasing[0];
    if (by === undefined) return null;
    const as = this.profileKeyOf(by);
    return {
      by,
      intents: [
        by,
        ...ready.filter((index) => index !== by && this.profileKeyOf(index) === as),
      ].sort((a, b) => a - b),
    };
  }

  /**
   * A write that ran: its step is done in each intent it is credited to, and
   * a notebook it created joins the intent that created it, read by the very
   * act of creating it.
   */
  done(rules: WorkRules, call: WorkDone, now: Instant = Instant.now()): void {
    const credited = this.credited(rules, call);
    if (!credited) return;
    this._intents = this._intents.map((intent, at) => {
      if (!credited.intents.includes(at)) return intent;
      return {
        ...intent,
        ran: intent.ran.includes(call.tool) ? intent.ran : [...intent.ran, call.tool],
        created:
          at === credited.by &&
          call.createdNotebook &&
          !intent.created.includes(call.createdNotebook)
            ? [...intent.created, call.createdNotebook]
            : intent.created,
      };
    });
    if (!this._finishedAt) this._lastCallAt = now;
  }

  /** A read made with the session: a skill, a notebook's context, a folder's Template. */
  read(rules: WorkRules, key: string, now: Instant = Instant.now()): Result<void, DomainError> {
    const open = this.mustBeOpen(rules, now);
    if (!open.ok) return open;
    if (!this._reads.includes(key)) this._reads = [...this._reads, key];
    this._lastCallAt = now;
    return ok(undefined);
  }

  /**
   * The agent's account, which is never refused (RN-KNW-102): done with a
   * step still open is recorded partial, and given up stays given up.
   */
  finish(
    rules: WorkRules,
    input: { result: WorkSessionResult; summary: string },
    now: Instant = Instant.now(),
  ): void {
    if (this._finishedAt) return;
    const open = this.pending(rules).length > 0;
    this._result = input.result === 'done' && open ? 'partial' : input.result;
    this._summary = input.summary;
    this._finishedAt = now;
  }

  /** The steps of an intent, each done or not. */
  stepsOf(rules: WorkRules, index: number): WorkStepView[] {
    const intent = this._intents[index];
    const kind = intent ? rules.kinds[intent.kind] : undefined;
    if (!intent || !kind) return [];
    const steps = intent.profile ? [rules.profileStep ?? PROFILE_STEP, ...kind.steps] : kind.steps;
    return steps.map((step) => {
      if (step.read === 'profile') {
        const key = intent.profile ? profileRead(intent.profile.notebook, intent.profile.name) : '';
        const missing = key !== '' && !this._reads.includes(key);
        return {
          id: step.id,
          does: step.does,
          done: !missing,
          ...(missing ? { missing: [key] } : {}),
        };
      }
      if (step.read === 'skill') {
        const missing = kind.skill && !this._reads.includes(skillRead(kind.skill));
        return {
          id: step.id,
          does: step.does,
          done: !missing,
          ...(missing && kind.skill ? { missing: [skillRead(kind.skill)] } : {}),
        };
      }
      if (step.read === 'context') {
        const missing = intent.notebooks
          .filter((notebook) => !intent.created.includes(notebook))
          .map(contextRead)
          .filter((key) => !this._reads.includes(key));
        return {
          id: step.id,
          does: step.does,
          done: missing.length === 0,
          ...(missing.length ? { missing } : {}),
        };
      }
      const tools = step.tools ?? [];
      return {
        id: step.id,
        does: step.does,
        done: tools.some((tool) => intent.ran.includes(tool)),
        tools,
      };
    });
  }

  /** The steps still open, per intent. */
  pending(rules: WorkRules): Array<{ intent: number; kind: string; steps: WorkStepView[] }> {
    return this._intents
      .map((intent, index) => ({
        intent: index,
        kind: intent.kind,
        steps: this.stepsOf(rules, index).filter((step) => !step.done),
      }))
      .filter((each) => each.steps.length > 0);
  }

  snapshot(): WorkSessionSnapshot {
    return {
      sessionId: this.sessionId,
      userId: this.userId,
      agent: this.agent,
      intents: this._intents,
      reads: this._reads,
      startedAt: this.startedAt,
      lastCallAt: this._lastCallAt,
      finishedAt: this._finishedAt,
      result: this._result,
      summary: this._summary,
      version: this.version,
    };
  }

  /**
   * The session as one notebook shows it (RN-KNW-103): the intents that
   * touched that notebook, each naming it alone and keeping its profile only
   * when that notebook declares it; the reads of that notebook and of the
   * skills, which belong to none; and the agent's closing summary only when
   * every intent touched that notebook and no other, since it may speak of
   * them. Whoever reads the notebook reads this, the owner included. It is a
   * view and is never saved.
   */
  narrowedTo(notebookId: string): WorkSession {
    const only = (list: readonly string[]): string[] =>
      list.includes(notebookId) ? [notebookId] : [];
    const intents = this._intents
      .filter(
        (intent) => intent.notebooks.includes(notebookId) || intent.created.includes(notebookId),
      )
      .map((intent) => ({
        ...intent,
        notebooks: only(intent.notebooks),
        created: only(intent.created),
        profile: intent.profile?.notebook === notebookId ? intent.profile : null,
      }));
    const reads = this._reads.filter(
      (key) =>
        key.startsWith(skillRead('')) ||
        key === contextRead(notebookId) ||
        key.startsWith(templateRead(notebookId, '')) ||
        key.startsWith(profileRead(notebookId, '')),
    );
    const alone = this._intents.every((intent) => {
      const touched = new Set([...intent.notebooks, ...intent.created]);
      return touched.size === 1 && touched.has(notebookId);
    });
    return new WorkSession(
      this.sessionId,
      this.userId,
      this.agent,
      intents,
      reads,
      this.startedAt,
      this._lastCallAt,
      this._finishedAt,
      this._result,
      alone ? this._summary : null,
      this.version,
    );
  }

  private mustBeOpen(rules: WorkRules, now: Instant): Result<void, DomainError> {
    const status = this.statusAt(rules, now);
    if (status === 'open') return ok(undefined);
    const reason = status === 'closed' ? 'closed' : 'abandoned';
    return err(
      refused(
        status === 'closed'
          ? `The Work session ${this.sessionId} is closed. Begin another with begin_work.`
          : `The Work session ${this.sessionId} went quiet for longer than it stays open and is abandoned. Begin another with begin_work, declaring what is left to do.`,
        { reason, sessionId: this.sessionId },
      ),
    );
  }

  /** The profile an intent works as, as the gate compares it: its name in lower case, or null. */
  private profileKeyOf(index: number): string | null {
    return this._intents[index]?.profile?.name.toLowerCase() ?? null;
  }

  /** The profiles some intents work as, each once, as a refusal names them. */
  private profilesOf(indexes: readonly number[]): string[] {
    return [
      ...new Set(indexes.map((index) => this._intents[index]?.profile?.name ?? 'no profile')),
    ];
  }

  private candidatesFor(rules: WorkRules, call: WorkCall): number[] {
    const anywhere = call.notebook === null || rules.notebookless.includes(call.tool);
    return this._intents
      .map((intent, index) => ({ intent, index }))
      .filter(({ intent }) => rules.kinds[intent.kind]?.releases.includes(call.tool))
      .filter(
        ({ intent }) =>
          anywhere ||
          intent.notebooks.includes(call.notebook ?? '') ||
          intent.created.includes(call.notebook ?? ''),
      )
      .map(({ index }) => index);
  }

  private missingFor(rules: WorkRules, index: number, call: WorkCall): string[] {
    const intent = this._intents[index];
    const kind = intent ? rules.kinds[intent.kind] : undefined;
    if (!intent || !kind) return [];
    const needed: string[] = [];
    // The profile it works as comes first: its body is what the work is done as (#586).
    if (intent.profile) needed.push(profileRead(intent.profile.notebook, intent.profile.name));
    if (kind.skill) needed.push(skillRead(kind.skill));
    const notebook = call.notebook;
    if (notebook && !rules.notebookless.includes(call.tool) && !intent.created.includes(notebook)) {
      needed.push(contextRead(notebook));
      if (rules.noteWrites.includes(call.tool) && call.folder?.hasTemplate) {
        needed.push(templateRead(notebook, call.folder.folderId));
      }
    }
    return needed.filter((key) => !this._reads.includes(key));
  }
}

function intentOf(
  rules: WorkRules,
  input: WorkIntentDeclaration,
  now: Instant,
): Result<WorkIntent, DomainError> {
  const kind = rules.kinds[input.kind];
  if (!kind) {
    return err(
      DomainError.validation(
        `There is no kind of work "${input.kind}". The kinds are: ${Object.keys(rules.kinds).join(', ')}.`,
      ),
    );
  }
  const description = input.description.trim();
  if (!description) return err(DomainError.validation('An intent says what it is for'));
  const notebooks = [...new Set(input.notebooks.map((each) => each.trim().toUpperCase()))];
  if (notebooks.some((each) => !SESSION_ID.test(each))) {
    return err(DomainError.validation('An intent names its notebooks by their identifiers'));
  }
  if (notebooks.length === 0 && !kind.createsNotebook) {
    return err(
      DomainError.validation(`An intent of the kind ${kind.kind} names the notebooks it touches.`),
    );
  }
  const profile = input.profile
    ? { notebook: input.profile.notebook.trim().toUpperCase(), name: input.profile.name }
    : null;
  if (profile && !notebooks.includes(profile.notebook)) {
    return err(
      DomainError.validation('An intent works as an agent profile of a notebook it names'),
    );
  }
  return ok({
    kind: kind.kind,
    description,
    notebooks,
    profile,
    created: [],
    ran: [],
    addedAt: now,
  });
}
