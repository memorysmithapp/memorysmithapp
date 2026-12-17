/**
 * What the organization granted the app of its Microsoft Entra ID in
 * Microsoft Graph, read from the roles of a token the app gets as itself.
 * `install-account` says it; nothing refuses an installation for it.
 */

/** What each application permission lets the installation do. */
export const GRAPH_PERMISSIONS = [
  {
    role: 'User.Read.All',
    gives: 'a person disabled or removed in Entra ID loses MemorySmith within an hour',
    without: 'a person disabled in Entra ID keeps MemorySmith until removed from it there',
  },
  {
    role: 'ProfilePhoto.Read.All',
    gives: 'a person arrives with the photo of the directory',
    without: 'a person arrives with their initials',
  },
] as const;

/** The roles a token of Graph carries, or null when it is no token one can read. */
export function rolesOf(token: string): string[] | null {
  const payload = token.split('.')[1];
  if (!payload) return null;
  try {
    const claims = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8')) as {
      roles?: unknown;
    };
    return Array.isArray(claims.roles) ? claims.roles.map(String) : [];
  } catch {
    return null;
  }
}

/** One line for each permission, granted or not, with what it changes. */
export function graphPermissionLines(roles: readonly string[]): string[] {
  return GRAPH_PERMISSIONS.map((permission) =>
    roles.includes(permission.role)
      ? `  Entra ID grants ${permission.role}: ${permission.gives}.`
      : `  Entra ID does not grant ${permission.role} with admin consent: ${permission.without}.`,
  );
}
