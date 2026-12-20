/**
 * The members of the enterprise subscription, as a member reads them (#707):
 * in the order of their names, and offered to share with by name or e-mail,
 * never the person sharing.
 */

import type { EnterpriseMemberDto } from '@memorysmithapp/contracts';
import { describe, expect, it } from 'vitest';
import { memberName, shareCandidates, sortedMembers } from './members';

const member = (userId: string, email: string, name: string | null): EnterpriseMemberDto => ({
  userId,
  email,
  name,
  picture: null,
  avatarSource: 'initials',
});

const ANA = member('u-ana', 'ana@example.com', 'Ana Souza');
const BEA = member('u-bea', 'bea@example.com', 'Beatriz Araújo');
const NAMELESS = member('u-x', 'carlos@example.com', null);

describe('the members of the organization', () => {
  it('are called by their name, or by their e-mail when they have none', () => {
    expect(memberName(ANA)).toBe('Ana Souza');
    expect(memberName(NAMELESS)).toBe('carlos@example.com');
    expect(memberName({ name: '  ', email: 'blank@example.com' })).toBe('blank@example.com');
  });

  it('are listed in the order of what they are called', () => {
    expect(sortedMembers([NAMELESS, BEA, ANA], 'pt-BR').map((each) => each.userId)).toEqual([
      'u-ana',
      'u-bea',
      'u-x',
    ]);
  });

  it('are offered to share with by every word typed, in the name or the e-mail, accents aside', () => {
    const all = [ANA, BEA, NAMELESS];
    expect(shareCandidates(all, '', undefined)).toEqual(all);
    expect(shareCandidates(all, 'araujo', undefined)).toEqual([BEA]);
    expect(shareCandidates(all, 'BEA example', undefined)).toEqual([BEA]);
    expect(shareCandidates(all, 'carlos@', undefined)).toEqual([NAMELESS]);
    expect(shareCandidates(all, 'nobody', undefined)).toEqual([]);
  });

  it('never offers the person sharing, who already holds the notebook', () => {
    expect(shareCandidates([ANA, BEA], '', 'u-ana')).toEqual([BEA]);
  });
});
