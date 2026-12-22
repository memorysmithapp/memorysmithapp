import { INVITATION_REFUSALS_ROUTE } from '@memorysmithapp/contracts';
import { publicPost } from '../../shared/api/http';

/**
 * An address asks for no other invitation, by the token of its message (#741).
 * Beside its page and not with the other calls: those are in the entry of the
 * interface, where a value of the contracts brings all of them along.
 */
export async function refuseInvitations(token: string): Promise<void> {
  await publicPost(INVITATION_REFUSALS_ROUTE, { token });
}
