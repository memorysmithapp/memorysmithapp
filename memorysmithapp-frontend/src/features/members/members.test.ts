/**
 * The members of the enterprise subscription, as a member reads them (#707,
 * #738): called by their name or e-mail, asked of the server only from two
 * letters typed, and drawn by their initials until their face arrives.
 */

import { describe, expect, it } from 'vitest';
import { faceProps, memberName, searchOf } from './members';

describe('the members of the organization', () => {
  it('are called by their name, or by their e-mail when they have none', () => {
    expect(memberName({ name: 'Ana Souza', email: 'ana@example.com' })).toBe('Ana Souza');
    expect(memberName({ name: null, email: 'carlos@example.com' })).toBe('carlos@example.com');
    expect(memberName({ name: '  ', email: 'blank@example.com' })).toBe('blank@example.com');
  });

  it('are searched from two letters, accents and case set aside (#738)', () => {
    expect(searchOf('')).toBeNull();
    expect(searchOf(' a ')).toBeNull();
    expect(searchOf('a b')).toBe('a b');
    expect(searchOf('  Araújo   BEA ')).toBe('araujo bea');
  });

  it('are drawn by their initials until their face arrives, never asking Gravatar (#738)', () => {
    const faces = new Map([
      ['u-bea', { userId: 'u-bea', avatarSource: 'upload' as const, picture: 'data:x' }],
    ]);
    expect(faceProps({ userId: 'u-bea' }, faces)).toEqual({
      avatarSource: 'upload',
      picture: 'data:x',
    });
    expect(faceProps({ userId: 'u-ana' }, faces)).toEqual({
      avatarSource: 'initials',
      picture: null,
    });
  });
});
