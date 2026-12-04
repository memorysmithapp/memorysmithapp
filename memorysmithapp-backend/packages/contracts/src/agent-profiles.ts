/**
 * Agent profiles (#586): the roles a notebook declares for the assistant that
 * works in it, each shaping a generic agent on purpose into one of the
 * notebook's domain, with a name, a description and a body in four parts.
 *
 * The assistant is the client, Claude or ChatGPT; the agent profile is the role
 * it takes in a notebook. An intent of a Work session names the profile it
 * works as (RN-AGT-082), and every view of authorship shows it beside the
 * person and the client. A profile is taught, never enforced: the server holds
 * no limit it writes (RN-KNW-106).
 */

import { z } from 'zod';

/**
 * A profile's name: one word, a letter first, then letters, digits or
 * hyphens, as a person calls the agent (`Smith`, `Alfred`, `blue`). Two
 * profiles of a notebook never share a name, whatever its case.
 */
export const AGENT_PROFILE_NAME = /^[A-Za-z][A-Za-z0-9-]{0,39}$/;
/** The longest description of a profile. */
export const AGENT_PROFILE_DESCRIPTION_MAX = 300;
/** The profiles one notebook may declare. */
export const AGENT_PROFILE_LIMIT = 20;

/**
 * The four parts a profile's body is written in, as the skills teach them
 * (#577, #586): the headings `design-notebook` writes, in this order. The
 * server reads none of them (INV-05).
 */
export const AGENT_PROFILE_PARTS = [
  'Role',
  'Knowledge context',
  'Behavioural constraints',
  'Limits',
] as const;

export const agentProfileNameSchema = z
  .string()
  .trim()
  .regex(
    AGENT_PROFILE_NAME,
    'A profile name is one word: a letter, then letters, digits or hyphens',
  );

/** The key a profile is found by: its name, whatever its case. */
export function agentProfileKey(name: string): string {
  return name.trim().toLowerCase();
}

export const putAgentProfileRequestSchema = z.object({
  description: z.string().trim().min(1).max(AGENT_PROFILE_DESCRIPTION_MAX),
  content: z.string(),
  /** The revision read, or null for a profile that does not exist yet (RN-KNW-034). */
  baseRevision: z.string().nullable().default(null),
});
export type PutAgentProfileRequest = z.infer<typeof putAgentProfileRequestSchema>;

/** A profile as a list shows it: no body. */
export interface AgentProfileSummaryDto {
  readonly name: string;
  readonly description: string;
  readonly revision: string;
  readonly updatedAt: string;
}

/** A profile whole: its body, and the revision a write of it states. */
export interface AgentProfileDto extends AgentProfileSummaryDto {
  readonly content: string;
}
