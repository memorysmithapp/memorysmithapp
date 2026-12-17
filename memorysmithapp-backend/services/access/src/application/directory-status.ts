/**
 * Whether the organization's directory still holds a federated person, asked
 * on every refresh of their token. A refresh never reaches the provider, so a
 * person disabled there would otherwise keep MemorySmith for the life of the
 * refresh token.
 */

import type { Email } from '../domain/values.js';

/**
 * What the directory answered: `enabled`, `disabled`, `gone` when it holds
 * nobody of that address, or `unknown` when it could not be asked or did not
 * say, a missing permission included.
 */
export type DirectoryStanding = 'enabled' | 'disabled' | 'gone' | 'unknown';

export interface DirectoryStatus {
  standingOf(email: Email): Promise<DirectoryStanding>;
}

/**
 * Only an answer of the directory refuses a refresh. A directory that cannot
 * be asked keeps everybody in, so that an outage of the provider never signs
 * an organization out.
 */
export function refusesRefresh(standing: DirectoryStanding): boolean {
  return standing === 'disabled' || standing === 'gone';
}
