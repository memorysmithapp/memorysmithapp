import type { TFunction } from 'i18next';
import { AGENT_PROFILE_DESCRIPTION_MAX, AGENT_PROFILE_NAME } from '@memorysmithapp/contracts';

/** What the form of a profile holds before it is saved. */
export interface ProfileDraft {
  name: string;
  description: string;
  content: string;
}

/**
 * What keeps a draft from being saved, said before the server is asked: a
 * name that is not one word, or one the notebook already declares whatever
 * its case (RN-KNW-105), and a description that is empty or too long.
 */
export function profileDraftProblem(
  draft: ProfileDraft,
  taken: readonly string[],
): { key: string; values?: Record<string, unknown> } | null {
  const name = draft.name.trim();
  if (!AGENT_PROFILE_NAME.test(name)) return { key: 'agentProfiles.invalidName' };
  const same = taken.find((other) => other.toLowerCase() === name.toLowerCase());
  if (same) return { key: 'agentProfiles.taken', values: { name: same } };
  const description = draft.description.trim();
  if (description.length === 0 || description.length > AGENT_PROFILE_DESCRIPTION_MAX) {
    return { key: 'errors.validation' };
  }
  return null;
}

/** The four parts a new profile starts from, in the language of the interface (RN-AGT-084). */
export function profileSkeleton(t: TFunction): string {
  return (['role', 'knowledge', 'behavior', 'limits'] as const)
    .map((part) => `## ${t(`agentProfiles.parts.${part}`)}\n\n`)
    .join('')
    .trimEnd()
    .concat('\n');
}
