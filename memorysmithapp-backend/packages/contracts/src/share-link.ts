/**
 * The link an assistant hands the person to share a notebook (#747,
 * RN-AGT-093): the address of the notebook, and after the `#` the e-mail and
 * the access the share dialog opens filled in with. It shares nothing by
 * itself. The connector writes it and the interface reads it, so its form lives
 * here once; and it goes after the `#` because a browser never sends that part,
 * so no server log keeps the e-mail.
 */

/** What such a link may ask for: the accesses of a share, a model's reader left out. */
export const SHARE_LINK_ACCESSES = ['reader', 'content-editor', 'notebook-editor'] as const;
export type ShareLinkAccess = (typeof SHARE_LINK_ACCESSES)[number];

export interface ShareLinkRequest {
  readonly email: string;
  readonly access: ShareLinkAccess;
}

const MARK = 'share';
/** The longest address a mailbox has. */
const MOST = 254;

/**
 * One address and nothing around it, in plain ASCII and with a dot in its
 * domain: what the person reads before confirming is what is sent.
 */
export function isShareLinkEmail(text: string): boolean {
  return (
    text.length <= MOST &&
    !/[<>,;"]/.test(text) &&
    text.split('@').length === 2 &&
    /^[!-~]+@[a-z0-9-]+(\.[a-z0-9-]+)+$/i.test(text)
  );
}

export function isShareLinkAccess(text: string): text is ShareLinkAccess {
  return (SHARE_LINK_ACCESSES as readonly string[]).includes(text);
}

/** The part after the `#`, without it. */
export function shareLinkFragment(request: ShareLinkRequest): string {
  return new URLSearchParams({
    [MARK]: request.access,
    email: request.email,
  }).toString();
}

/** What a fragment asks to share, or null when it is no such link or is malformed. */
export function readShareLinkFragment(fragment: string): ShareLinkRequest | null {
  const read = new URLSearchParams(fragment.replace(/^#/, ''));
  const access = read.get(MARK) ?? '';
  const email = read.get('email') ?? '';
  if (!isShareLinkAccess(access) || !isShareLinkEmail(email)) return null;
  return { email, access };
}
