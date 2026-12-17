import { describe, expect, it } from 'vitest';
import { graphPermissionLines, rolesOf } from '../commands/lib/graph-permissions.js';

const tokenWith = (claims: Record<string, unknown>): string =>
  `h.${Buffer.from(JSON.stringify(claims)).toString('base64url')}.s`;

describe('what the app of Entra ID may read in Microsoft Graph', () => {
  it('reads the roles of a token of the app', () => {
    expect(rolesOf(tokenWith({ roles: ['User.Read.All'] }))).toEqual(['User.Read.All']);
    expect(rolesOf(tokenWith({}))).toEqual([]);
    expect(rolesOf('not-a-token')).toBeNull();
  });

  it('says what each permission granted gives, and what its absence leaves', () => {
    const lines = graphPermissionLines(['ProfilePhoto.Read.All']);
    expect(lines).toHaveLength(2);
    expect(lines[0]).toContain('does not grant User.Read.All');
    expect(lines[0]).toContain('keeps MemorySmith');
    expect(lines[1]).toContain('grants ProfilePhoto.Read.All');
  });
});
