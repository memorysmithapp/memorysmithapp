/**
 * Inviting a person to a subscription of the open edition (#705, RN-SUB-031).
 *
 * The platform administrator prepares the account and its subscription from
 * `tools`, already approved, and the invitation is the message that tells the
 * person: signing in with Google or Microsoft of that address, they land in
 * it, never in the free subscription. The invitation is recorded beside the
 * subscription, and holds for the window of the maintenance job that removes
 * the accounts that never signed in.
 */

import {
  DomainError,
  err,
  ok,
  type Result,
  type SubscriptionId,
  type UserId,
} from '@memorysmithapp/kernel';
import { AccountLocale, Email } from '../domain/values.js';
import type {
  AccountLookup,
  Invitation,
  InvitationStore,
  PlatformNotices,
  SubscriptionOnboarding,
} from '../domain/ports/index.js';

interface PlatformActor {
  readonly userId: UserId;
  readonly isPlatformAdmin: boolean;
}

function refuseOthers(actor: PlatformActor): DomainError | null {
  return actor.isPlatformAdmin ? null : DomainError.forbidden('Not found');
}

export class InviteToSubscription {
  constructor(
    private readonly accounts: AccountLookup,
    private readonly onboarding: SubscriptionOnboarding,
    private readonly invitations: InvitationStore,
    private readonly notices: PlatformNotices | null,
    /** Whether this installation is of the open edition. */
    private readonly openEdition: boolean,
  ) {}

  async execute(input: {
    actor: PlatformActor;
    email: string;
    locale: string;
    at: string;
  }): Promise<Result<{ subscriptionId: SubscriptionId }, DomainError>> {
    const refused = refuseOthers(input.actor);
    if (refused) return err(refused);
    if (!this.openEdition) {
      return err(
        DomainError.conflict(
          'Only an installation of the open edition invites by e-mail: this one is enterprise',
        ),
      );
    }
    if (!this.notices) {
      return err(
        DomainError.preconditionFailed(
          'This installation sends no message of its own: declare the address of its platform administrator to invite',
        ),
      );
    }
    const email = Email.create(input.email);
    if (!email.ok) return email;
    const locale = AccountLocale.create(input.locale);
    if (!locale.ok) return locale;

    const userId = await this.accounts.userIdOf(email.value);
    if (!userId) {
      return err(DomainError.notFound(`${email.value.value} has no account: prepare it first`));
    }
    const subscriptionId = await this.onboarding.ownedBy(userId);
    if (!subscriptionId) {
      return err(
        DomainError.notFound(
          `${email.value.value} holds no subscription of its own to be invited to`,
        ),
      );
    }
    await this.invitations.record({
      email: email.value.value,
      userId,
      subscriptionId,
      invitedAt: input.at,
    });
    await this.notices.invitation({ email: email.value.value, locale: locale.value });
    return ok({ subscriptionId });
  }
}

export class ListInvitations {
  constructor(private readonly invitations: InvitationStore) {}

  async execute(input: { actor: PlatformActor }): Promise<Result<Invitation[], DomainError>> {
    const refused = refuseOthers(input.actor);
    if (refused) return err(refused);
    return ok(await this.invitations.list());
  }
}

export class ForgetInvitation {
  constructor(private readonly invitations: InvitationStore) {}

  async execute(input: {
    actor: PlatformActor;
    subscriptionId: SubscriptionId;
  }): Promise<Result<void, DomainError>> {
    const refused = refuseOthers(input.actor);
    if (refused) return err(refused);
    if (!(await this.invitations.forget(input.subscriptionId))) {
      return err(DomainError.notFound('That subscription has no invitation'));
    }
    return ok();
  }
}
