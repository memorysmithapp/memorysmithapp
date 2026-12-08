/**
 * What a name a person reads and types must hold (#624): the name of a file,
 * a table or a dashboard is drawn in lists and written in notes, so it holds
 * no control character, no control of the direction of text — which draws
 * the rest of a name reversed and lets one name pass for another — and at
 * least one character a person sees. An emoji joined by U+200D is kept.
 *
 * The answer is why it is refused, or `null` when it is kept.
 */
export function shownNameRefusal(name: string, what: string): string | null {
  // eslint-disable-next-line no-control-regex
  if (/\p{Cc}/u.test(name)) return `${what} holds a control character`;
  if (/[‪-‮⁦-⁩]/u.test(name)) {
    return `${what} holds a character that turns the direction of the text`;
  }
  if (name.replace(/[\p{Cf}\p{Z}\s]/gu, '') === '') {
    return `${what} has no character a person sees`;
  }
  return null;
}
