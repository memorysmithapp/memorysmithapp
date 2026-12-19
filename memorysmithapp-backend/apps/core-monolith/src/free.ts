/**
 * The edition of the installation, its free subscription and the messages it
 * sends of its own (#705), as the variables of the function declare them.
 *
 * Shared by the API and the token trigger of the pool, which both need to know
 * whether the installation is open, where its free subscription is and how a
 * message leaves.
 */

import type { DynamoDBDocumentClient } from '@aws-sdk/lib-dynamodb';
import {
  ConfigureFree,
  DescribeFree,
  ListFreePeople,
  ReleaseFreeSeat,
} from '@memorysmithapp/svc-access/application/free';
import {
  ForgetInvitation,
  InviteToSubscription,
  ListInvitations,
} from '@memorysmithapp/svc-access/application/invitations';
import {
  DynamoFreeSubscription,
  DynamoInvitations,
} from '@memorysmithapp/svc-access/adapters/free';
import { editionOf, noticesOf } from '@memorysmithapp/svc-access/adapters/notices';
import type { AccessUseCases } from '@memorysmithapp/svc-access/adapters/http';
import type {
  AccountLookup,
  PlatformNotices,
  SubscriptionOnboarding,
} from '@memorysmithapp/svc-access/domain/ports';
import type { OutboxSink } from '@memorysmithapp/svc-access/adapters/items';

type Variables = Readonly<Record<string, string | undefined>>;

export { editionOf, noticesOf };

/** The routes of the free subscription and of invitations, for the open edition. */
export function freeUseCasesOf(input: {
  env: Variables;
  db: DynamoDBDocumentClient;
  accessTable: string;
  outbox: OutboxSink;
  accounts: AccountLookup;
  onboarding: SubscriptionOnboarding;
  notices: PlatformNotices | null;
}): NonNullable<AccessUseCases['free']> {
  const edition = editionOf(input.env);
  const store = new DynamoFreeSubscription(input.db, input.accessTable, input.outbox);
  const invitations = new DynamoInvitations(input.db, input.accessTable);
  const open = edition === 'open';
  return {
    edition,
    describe: () => new DescribeFree(store),
    configure: () => new ConfigureFree(store, open),
    people: () => new ListFreePeople(store),
    release: () => new ReleaseFreeSeat(store),
    invite: () =>
      new InviteToSubscription(input.accounts, input.onboarding, invitations, input.notices, open),
    invitations: () => new ListInvitations(invitations),
    forgetInvitation: () => new ForgetInvitation(invitations),
  };
}
