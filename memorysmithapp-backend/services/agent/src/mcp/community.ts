/**
 * The community catalog as the connector meets it: the tools of it, which an
 * installation with its community off does not serve, and the connector's own
 * texts with them taken out. A module of its own, read by the catalogue and by
 * the skills, which the catalogue itself reads.
 */

/**
 * The tools of the community catalog, which an installation with its
 * community off does not serve: they are left out of its catalogue, so a call
 * to one is answered as a tool that is not there.
 */
export const COMMUNITY_TOOLS: ReadonlySet<string> = new Set([
  'publish_model',
  'withdraw_model',
  'search_community_models',
  'read_community_model',
  'create_notebook_from_community_model',
]);

const NAMES = [...COMMUNITY_TOOLS].join('|');
/** One of them after another in a list, and one that opens a list. */
const AFTER_ANOTHER = new RegExp(`, \`(?:${NAMES})\``, 'g');
const OPENING = new RegExp(`\`(?:${NAMES})\`, `, 'g');

/**
 * A text of the connector with the community's tools taken out of the lists
 * that name them — what a kind of work releases, in whoami, a skill or a
 * session's plan — for an installation that serves none of them. Only the
 * connector's own texts go through it, never what a notebook holds.
 */
export function withoutCommunityTools(text: string): string {
  return text.replace(AFTER_ANOTHER, '').replace(OPENING, '');
}
