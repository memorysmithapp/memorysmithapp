import { WORK_KIND_SPECS, type WorkKind, type WorkSessionDto } from '@memorysmithapp/contracts';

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

/** The steps of every intent of a session, done and in all. */
export function stepCount(session: WorkSessionDto): { done: number; of: number } {
  const steps = session.intents.flatMap((intent) => intent.steps);
  return { done: steps.filter((step) => step.done).length, of: steps.length };
}

/** The skill a kind reads first, which its read step names. */
export function skillOfKind(kind: WorkKind): string | null {
  return WORK_KIND_SPECS[kind]?.skill ?? null;
}
