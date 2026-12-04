import {
  WORK_KIND_SPECS,
  type WorkIntentDto,
  type WorkKind,
  type WorkSessionDto,
} from '@memorysmithapp/contracts';

/**
 * How a Work session stands, as the notebook's list says it (#577): open
 * while an agent works in it, how it ended once closed, and abandoned when
 * it went quiet and was never closed (RN-KNW-102).
 */
export type WorkSessionState = 'open' | 'done' | 'partial' | 'given-up' | 'abandoned';

export function sessionState(session: WorkSessionDto): WorkSessionState {
  if (session.status === 'closed') return session.result ?? 'done';
  return session.status;
}

/**
 * The intents of a session that belong in the tab of one notebook (#588):
 * those that name it, and those that name no notebook, which may be the one
 * that created it. A session listed there with none of them keeps them all,
 * rather than drawing an empty card.
 */
export function intentsOf(session: WorkSessionDto, notebookId: string): readonly WorkIntentDto[] {
  const wanted = notebookId.trim().toUpperCase();
  const own = session.intents.filter(
    (intent) =>
      intent.notebooks.length === 0 ||
      intent.notebooks.some((notebook) => notebook.trim().toUpperCase() === wanted),
  );
  return own.length > 0 ? own : session.intents;
}

/**
 * The agent profile a card says beside the agent (#586, #588): the one every
 * intent it shows worked as, and none when any of them worked as another or
 * as none, which the chip of each intent then says.
 */
export function profileOf(intents: readonly WorkIntentDto[]): string | null {
  const first = intents[0]?.profile ?? null;
  if (!first) return null;
  return intents.every((intent) => intent.profile === first) ? first : null;
}

/** The steps of the given intents, done and in all. */
export function stepCount(intents: readonly WorkIntentDto[]): { done: number; of: number } {
  const steps = intents.flatMap((intent) => intent.steps);
  return { done: steps.filter((step) => step.done).length, of: steps.length };
}

/** The skill a kind reads first, which its read step names. */
export function skillOfKind(kind: WorkKind): string | null {
  return WORK_KIND_SPECS[kind]?.skill ?? null;
}
