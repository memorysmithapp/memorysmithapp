/**
 * The members of the enterprise subscription, as a member reads them (#707,
 * RN-ACC-050): the Members page lists them, and the Share dialog offers them.
 * Who they are and their face, never their notebooks, activity or usage.
 */

import type { EnterpriseMemberDto } from '@memorysmithapp/contracts';
import { useQuery } from '@tanstack/react-query';
import { queryKeys } from '../../shared/api/query-keys';
import { listEnterpriseMembers } from '../../shared/api/source';

/** Asked only by a session of a member's storage; any other is answered 404. */
export function useEnterpriseMembers(enabled: boolean) {
  return useQuery({
    queryKey: queryKeys.enterpriseMembers(),
    queryFn: listEnterpriseMembers,
    enabled,
  });
}

/** What a member is called: their name, or their e-mail when they have none. */
export function memberName(member: Pick<EnterpriseMemberDto, 'name' | 'email'>): string {
  return member.name?.trim() || member.email;
}

/** By what they are called, in the order of the language of the interface. */
export function sortedMembers(
  members: readonly EnterpriseMemberDto[],
  locale: string,
): EnterpriseMemberDto[] {
  const collator = new Intl.Collator(locale, { sensitivity: 'base' });
  return [...members].sort(
    (a, b) => collator.compare(memberName(a), memberName(b)) || a.email.localeCompare(b.email),
  );
}

function fold(text: string): string {
  return text.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase();
}

/**
 * The members a person may share a notebook with, matching what was typed:
 * every word in the name or the e-mail, accents and case set aside, and never
 * the person themself, who already holds the notebook.
 */
export function shareCandidates(
  members: readonly EnterpriseMemberDto[],
  typed: string,
  self: string | undefined,
): EnterpriseMemberDto[] {
  const words = fold(typed).split(/\s+/).filter(Boolean);
  return members.filter((member) => {
    if (member.userId === self) return false;
    const haystack = fold(`${member.name ?? ''} ${member.email}`);
    return words.every((word) => haystack.includes(word));
  });
}
