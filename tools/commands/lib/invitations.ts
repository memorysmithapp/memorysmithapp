/**
 * The invitations people of an open installation make by sharing a notebook
 * (#741), as the command `invitations` reads them. Nothing here reaches an
 * environment: the command does, and hands these functions what it read.
 */

/** An invitation, as `GET /access/platform/member-invitations` lists it. */
export interface MemberInvitation {
  readonly invitationId: string;
  readonly inviterUserId: string;
  readonly inviterEmail: string;
  readonly inviterSubscriptionId: string;
  /** Null once erased, 30 days after an invitation nobody accepted expired. */
  readonly email: string | null;
  readonly invitedAt: string;
  readonly expiresAt: string;
  readonly outcome: 'waiting' | 'joined' | 'expired' | 'canceled';
  readonly joinedAt: string | null;
  readonly joinedUserId: string | null;
}

export interface MemberInvitationsView {
  readonly dailyEmails: number;
  readonly invitations: readonly MemberInvitation[];
}

/** The daily number of e-mails as typed: a whole number from 1 to 1000. */
export function parseDailyEmails(
  raw: string,
): { ok: true; value: number } | { ok: false; error: string } {
  const value = Number(raw);
  return /^\d+$/.test(raw) && value >= 1 && value <= 1000
    ? { ok: true, value }
    : { ok: false, error: `--daily-emails is a whole number from 1 to 1000, and not "${raw}"` };
}

const plural = (count: number, one: string, many: string): string =>
  `${String(count)} ${count === 1 ? one : many}`;

/** Who invited whom, the person who brought most first, their invitations under them. */
export function invitationLines(view: MemberInvitationsView): string[] {
  const inviters = new Map<string, MemberInvitation[]>();
  for (const each of view.invitations) {
    inviters.set(each.inviterUserId, [...(inviters.get(each.inviterUserId) ?? []), each]);
  }
  const joined = (list: readonly MemberInvitation[]): number =>
    list.filter((each) => each.outcome === 'joined').length;
  const ranked = [...inviters.values()].sort(
    (a, b) => joined(b) - joined(a) || b.length - a.length,
  );
  return [
    `A person shares with at most ${plural(view.dailyEmails, 'e-mail', 'different e-mails')} a day.`,
    `${plural(view.invitations.length, 'invitation', 'invitations')}, ${String(joined(view.invitations))} came in.`,
    ...ranked.flatMap((list) => [
      '',
      `${list[0]?.inviterEmail ?? ''}  invited ${String(list.length)}, brought ${String(joined(list))}`,
      ...list.map((each) => {
        const when = each.joinedAt
          ? `came in ${each.joinedAt.slice(0, 10)}`
          : each.outcome === 'waiting'
            ? `waiting until ${each.expiresAt.slice(0, 10)}`
            : each.outcome;
        return `  ${each.invitedAt.slice(0, 10)}  ${each.email ?? '(e-mail erased)'}  ${when}`;
      }),
    ]),
  ];
}
