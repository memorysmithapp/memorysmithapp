import { useEffect, useMemo, useState } from 'react';
import { keepPreviousData, useInfiniteQuery, useQueries, useQuery } from '@tanstack/react-query';
import type { EnterpriseMemberDto, EnterpriseMemberFaceDto } from '@memorysmithapp/contracts';
import { queryKeys } from '../../shared/api/query-keys';
import { listEnterpriseMemberFaces, listEnterpriseMembers } from '../../shared/api/source';

/**
 * The members of the enterprise subscription, as a member reads them (#707,
 * RN-ACC-050): the Members page lists them, and the Share dialog offers them.
 * Who they are and their face, never their notebooks, activity or usage.
 *
 * The server searches them and answers a page at a time, and their pictures
 * come apart, a few at a time (#738): an organization of thousands answers as
 * fast as one of three.
 */

/** The fewest letters a search holds, as the server asks (#738). */
export const SEARCH_LETTERS = 2;
/** The most members the Share dialog offers at once (#738). */
export const OFFERED = 20;
/** The members a page of the Members page shows (#738). */
export const MEMBERS_PAGE = 50;
/** The most members whose pictures one request asks for (#738). */
const FACES_PER_REQUEST = 20;
/** How long typing rests before the server is asked. */
const TYPING_REST_MS = 250;

/** Accents and case set aside, as the server compares (RN-ACC-050). */
function fold(text: string): string {
  return text.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase();
}

/** What was typed, once it holds enough letters to ask the server, or null. */
export function searchOf(typed: string): string | null {
  const words = fold(typed).split(/\s+/).filter(Boolean);
  return words.join('').length >= SEARCH_LETTERS ? words.join(' ') : null;
}

/** The value, once it stopped changing for a moment. */
function useRested<T>(value: T): T {
  const [rested, setRested] = useState(value);
  useEffect(() => {
    const timer = setTimeout(() => setRested(value), TYPING_REST_MS);
    return () => clearTimeout(timer);
  }, [value]);
  return rested;
}

/**
 * The members the Share dialog offers for what was typed: nothing before two
 * letters, then at most 20, never the person themself, who already holds the
 * notebook. Asked only by a session of a member's storage.
 */
export function useMemberSearch(typed: string, enabled: boolean, self: string | undefined) {
  const search = useRested(searchOf(typed));
  const query = useQuery({
    queryKey: queryKeys.enterpriseMembers(`offer:${search ?? ''}`),
    // One more than offered, so leaving the person out still offers twenty.
    queryFn: () => listEnterpriseMembers({ q: search ?? '', limit: OFFERED + 1 }),
    enabled: enabled && search !== null,
    placeholderData: keepPreviousData,
  });
  const offered = useMemo(
    () =>
      search === null || searchOf(typed) === null
        ? []
        : (query.data?.members ?? []).filter((member) => member.userId !== self).slice(0, OFFERED),
    [query.data, search, typed, self],
  );
  return offered;
}

/**
 * The members the Members page reads, a page of 50 at a time in the order of
 * their names, narrowed by what was typed once it holds two letters.
 */
export function useMemberPages(typed: string) {
  const search = useRested(searchOf(typed));
  return useInfiniteQuery({
    queryKey: queryKeys.enterpriseMembers(`page:${search ?? ''}`),
    queryFn: ({ pageParam }) =>
      listEnterpriseMembers({
        ...(search !== null ? { q: search } : {}),
        ...(pageParam ? { cursor: pageParam } : {}),
        limit: MEMBERS_PAGE,
      }),
    initialPageParam: '',
    getNextPageParam: (last) => last.next ?? undefined,
    placeholderData: keepPreviousData,
  });
}

/**
 * The faces of the members on the screen, asked twenty at a time and kept
 * while the browser stays open: a face is what the member's own session shows,
 * and it changes only when they sign in again.
 */
export function useMemberFaces(
  members: readonly Pick<EnterpriseMemberDto, 'userId'>[],
): Map<string, EnterpriseMemberFaceDto> {
  const chunks = useMemo(() => {
    const ids = [...new Set(members.map((member) => member.userId))].sort();
    const found: string[][] = [];
    for (let at = 0; at < ids.length; at += FACES_PER_REQUEST) {
      found.push(ids.slice(at, at + FACES_PER_REQUEST));
    }
    return found;
  }, [members]);
  return useQueries({
    queries: chunks.map((ids) => ({
      queryKey: queryKeys.enterpriseMemberFaces(ids.join(',')),
      queryFn: () => listEnterpriseMemberFaces(ids),
      staleTime: Infinity,
      gcTime: Infinity,
    })),
    combine: (answers) => {
      const faces = new Map<string, EnterpriseMemberFaceDto>();
      for (const answer of answers)
        for (const face of answer.data ?? []) faces.set(face.userId, face);
      return faces;
    },
  });
}

/**
 * What the Avatar draws for a member: their face once it arrived, and their
 * initials until then, which asks nothing of anybody (RN-DSC-040).
 */
export function faceProps(
  member: Pick<EnterpriseMemberDto, 'userId'>,
  faces: ReadonlyMap<string, EnterpriseMemberFaceDto>,
): Pick<EnterpriseMemberFaceDto, 'avatarSource' | 'picture'> {
  const face = faces.get(member.userId);
  return face
    ? { avatarSource: face.avatarSource, picture: face.picture }
    : { avatarSource: 'initials', picture: null };
}

/** What a member is called: their name, or their e-mail when they have none. */
export function memberName(member: Pick<EnterpriseMemberDto, 'name' | 'email'>): string {
  return member.name?.trim() || member.email;
}
