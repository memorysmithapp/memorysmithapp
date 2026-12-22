/**
 * Sharing a notebook with a person who holds another subscription
 * (RN-ACC-024 to RN-ACC-030).
 *
 * The owner shares, lists and revokes from their own subscription, the one of
 * their token. The grantee answers, leaves and dismisses from their own side,
 * which is keyed by their own identifier; the owner's subscription they reach
 * through is read from the stored share and never from the request.
 */

import {
  type Authorship,
  ConcurrencyError,
  DomainError,
  err,
  Instant,
  type NotebookId,
  ok,
  type Result,
  type SubscriptionContext,
  type UserId,
} from '@memorysmithapp/kernel';
import { Share, type ShareProfile } from '../domain/share/Share.js';
import { Email } from '../domain/values.js';
import type {
  AccountLookup,
  SharedNotebooks,
  SharedNotebookView,
  ShareRepository,
  SubscriptionRepository,
} from '../domain/ports/index.js';
import { requireOwner } from './members.js';
import { notInvitable, type MemberInvitations } from './member-invitations.js';

/** What every use case of this file is built from. */
export interface ShareDependencies {
  readonly shares: ShareRepository;
  readonly notebooks: SharedNotebooks;
  readonly accounts: AccountLookup;
  /** The subscription of the session, for the owner's acts; null for a platform session. */
  readonly subscriptions: SubscriptionRepository | null;
  /**
   * The invitations of an open installation (#741), or null where there are
   * none, and sharing answers the same whatever the e-mail is (RN-ACC-025).
   */
  readonly invitations?: MemberInvitations | null;
}

/**
 * Whether the owner's subscription of a share grants access (RN-SUB-007),
 * asked once per subscription for one answer however many of the person's
 * shares it owns (#420). It is built per execution and never kept: a status
 * changes, and the next answer has to see it.
 */
export function ownerGrantsOnce(notebooks: SharedNotebooks): (share: Share) => Promise<boolean> {
  const asked = new Map<string, Promise<boolean>>();
  return (share) => {
    const key = share.ownerSubscriptionId.value;
    let answer = asked.get(key);
    if (!answer) {
      answer = notebooks.ownerGrantsAccess(share);
      asked.set(key, answer);
    }
    return answer;
  };
}

/**
 * Runs a change of a share again, from a fresh read, when the share changed
 * between reading it and saving it, up to three times before answering the
 * conflict. Each run reads what it decides on, so a revocation that landed in
 * between is what the next run finds: an acceptance read before it answers
 * that the notebook is not found, and the revocation itself still revokes
 * (RN-ACC-028).
 */
async function onFreshRead(
  run: () => Promise<Result<void, DomainError>>,
): Promise<Result<void, DomainError>> {
  let result = await run();
  for (let attempt = 1; attempt < 3; attempt++) {
    if (result.ok || !(result.error instanceof ConcurrencyError)) return result;
    result = await run();
  }
  return result;
}

async function ownerOf(
  deps: ShareDependencies,
  context: SubscriptionContext,
): Promise<Result<void, DomainError>> {
  if (!deps.subscriptions) {
    return err(DomainError.forbidden('This session carries no active subscription'));
  }
  const owned = await requireOwner(deps.subscriptions, context.userId);
  return owned.ok ? ok() : err(owned.error);
}

/**
 * Whether the owner may distribute this notebook with this profile (#355): a
 * model reader is offered only a notebook declared as a model, and sharing a
 * model distributes it under CC0 1.0, which its owner accepts once, on its
 * first distribution, and is refused until then, whoever the e-mail is
 * (RN-ACC-044, RN-ACC-038).
 */
async function mayDistribute(
  deps: ShareDependencies,
  input: {
    context: SubscriptionContext;
    notebookId: NotebookId;
    notebook: SharedNotebookView;
    profile: ShareProfile;
    acceptLicence: boolean;
    by: Authorship;
  },
): Promise<Result<void, DomainError>> {
  const { model } = input.notebook;
  if (input.profile === 'model-reader' && !model) {
    return err(
      DomainError.validation('Only a notebook declared as a model is shared as a model reader'),
    );
  }
  if (!model || model.licenceAccepted) return ok();
  if (!input.acceptLicence) {
    return err(
      DomainError.conflict(
        'This notebook is a model, and a model is distributed under CC0 1.0: whoever receives it may reuse and republish it freely, the community included. Accept the licence to share it',
        { reason: 'LICENCE', licence: 'CC0-1.0' },
      ),
    );
  }
  await deps.notebooks.acceptModelLicence(input.context, input.notebookId, input.by);
  return ok();
}

/**
 * Shares a notebook of the subscription with an e-mail (RN-ACC-024,
 * RN-ACC-025). Only its owner may, with the profile they choose (#347).
 *
 * It answers the same thing whether the e-mail has an account or not, and
 * whether the notebook was already shared with it: an e-mail nobody holds
 * keeps nothing and sends nothing, and the answer cannot tell the two apart.
 *
 * In the open edition an e-mail with no subscription is refused saying so, and
 * shared with it by inviting it (#741, RN-SUB-037).
 */
export class ShareNotebook {
  constructor(private readonly deps: ShareDependencies) {}

  async execute(input: {
    context: SubscriptionContext;
    ownerEmail: string;
    notebookId: NotebookId;
    email: string;
    profile: ShareProfile;
    acceptLicence?: boolean;
    /** Invites the e-mail when it has no subscription (#741). */
    invite?: boolean;
    ownerName?: string;
    locale?: string;
    by: Authorship;
  }): Promise<Result<void, DomainError>> {
    return onFreshRead(() => this.attempt(input));
  }

  private async attempt(
    input: Parameters<ShareNotebook['execute']>[0],
  ): Promise<Result<void, DomainError>> {
    const owned = await ownerOf(this.deps, input.context);
    if (!owned.ok) return owned;

    const notebook = await this.deps.notebooks.own(input.context, input.notebookId);
    if (!notebook) return err(DomainError.notFound('Notebook not found'));
    const distributable = await mayDistribute(this.deps, {
      ...input,
      notebook,
      acceptLicence: input.acceptLicence ?? false,
    });
    if (!distributable.ok) return distributable;

    const email = Email.create(input.email);
    if (!email.ok) return email;
    const ownerEmail = Email.create(input.ownerEmail);
    if (!ownerEmail.ok) return ownerEmail;

    const { invitations } = this.deps;
    let grantee: UserId | null;
    if (invitations && !email.value.equals(ownerEmail.value)) {
      const standing = await invitations.standingOf(input.context.userId, email.value);
      if (!standing.ok) return standing;
      if (standing.value.kind === 'refused') return err(notInvitable());
      grantee = standing.value.userId;
      if (standing.value.kind === 'invitable') {
        // Somebody of the free subscription may hold a share from before (#741).
        const held = grantee
          ? await this.deps.shares.findOutgoing(input.context, input.notebookId, grantee)
          : null;
        if (held?.standsInTheWay) return ok();
        if (!input.invite) {
          return err(
            DomainError.conflict('This e-mail has no MemorySmith subscription', {
              reason: 'NO_SUBSCRIPTION',
            }),
          );
        }
        return invitations.invite({
          context: input.context,
          owner: { email: ownerEmail.value, name: input.ownerName ?? '' },
          notebook: { id: input.notebookId, name: notebook.name },
          email: email.value,
          profile: input.profile,
          locale: input.locale ?? '',
        });
      }
    } else {
      grantee = await this.deps.accounts.userIdOf(email.value);
    }
    // No account, or the owner's own: nothing is kept, and the answer is the
    // one every other e-mail gets (RN-ACC-025).
    if (!grantee || grantee.equals(input.context.userId)) return ok();

    const existing = await this.deps.shares.findOutgoing(input.context, input.notebookId, grantee);
    if (existing?.standsInTheWay) return ok();

    const share = Share.offer(
      {
        notebookId: input.notebookId,
        ownerSubscriptionId: input.context.subscriptionId,
        ownerUserId: input.context.userId,
        ownerEmail: ownerEmail.value,
        granteeUserId: grantee,
        granteeEmail: email.value,
        profile: input.profile,
      },
      input.by,
    );
    if (!share.ok) return share;
    return this.deps.shares.save(share.value);
  }
}

/** Every person a notebook is shared with, and where each one stands (RN-ACC-024). */
export class ListNotebookShares {
  constructor(private readonly deps: ShareDependencies) {}

  async execute(input: {
    context: SubscriptionContext;
    notebookId: NotebookId;
  }): Promise<Result<Share[], DomainError>> {
    const owned = await ownerOf(this.deps, input.context);
    if (!owned.ok) return owned;
    const notebook = await this.deps.notebooks.own(input.context, input.notebookId);
    if (!notebook) return err(DomainError.notFound('Notebook not found'));
    return ok(await this.deps.shares.listOutgoing(input.context, input.notebookId));
  }
}

/**
 * Every share of every notebook of the subscription, for the cards of the notebooks,
 * which say which of the owner's notebooks are shared (RN-ACC-045). Only the
 * owner shares, so a member is answered an empty list rather than a refusal:
 * there is nothing of theirs to mark.
 */
export class ListSubscriptionShares {
  constructor(private readonly deps: ShareDependencies) {}

  async execute(input: { context: SubscriptionContext }): Promise<Result<Share[], DomainError>> {
    const owned = await ownerOf(this.deps, input.context);
    if (!owned.ok) return ok([]);
    return ok(await this.deps.shares.listOutgoing(input.context, null));
  }
}

/** The owner closes the door; the grantee is told (RN-ACC-028, RN-ACC-029). */
export class RevokeShare {
  constructor(private readonly deps: ShareDependencies) {}

  async execute(input: {
    context: SubscriptionContext;
    notebookId: NotebookId;
    grantee: UserId;
    by: Authorship;
  }): Promise<Result<void, DomainError>> {
    return onFreshRead(() => this.attempt(input));
  }

  private async attempt(
    input: Parameters<RevokeShare['execute']>[0],
  ): Promise<Result<void, DomainError>> {
    const owned = await ownerOf(this.deps, input.context);
    if (!owned.ok) return owned;
    const share = await this.deps.shares.findOutgoing(
      input.context,
      input.notebookId,
      input.grantee,
    );
    if (!share) return err(DomainError.notFound('This notebook is not shared with that person'));

    // A rejection or a departure is a line of the list, and revoking it just
    // takes the line away: the grantee has nothing left to be told.
    if (!share.standsInTheWay) {
      await this.deps.shares.removeOutgoing(share);
      return ok();
    }
    const revoked = share.revoke(input.by);
    if (!revoked.ok) return revoked;
    return this.deps.shares.saveRevoked(share);
  }
}

/**
 * The owner changes what a share grants (#347): a reduction applies from the
 * next request and needs no consent; an increase of an accepted share waits
 * for the grantee's renewed acceptance.
 */
export class ChangeShareProfile {
  constructor(private readonly deps: ShareDependencies) {}

  async execute(input: {
    context: SubscriptionContext;
    notebookId: NotebookId;
    grantee: UserId;
    profile: ShareProfile;
    acceptLicence?: boolean;
    by: Authorship;
  }): Promise<Result<void, DomainError>> {
    return onFreshRead(() => this.attempt(input));
  }

  private async attempt(
    input: Parameters<ChangeShareProfile['execute']>[0],
  ): Promise<Result<void, DomainError>> {
    const owned = await ownerOf(this.deps, input.context);
    if (!owned.ok) return owned;
    const notebook = await this.deps.notebooks.own(input.context, input.notebookId);
    if (!notebook) return err(DomainError.notFound('This notebook is not shared with that person'));
    const share = await this.deps.shares.findOutgoing(
      input.context,
      input.notebookId,
      input.grantee,
    );
    if (!share?.standsInTheWay) {
      return err(DomainError.notFound('This notebook is not shared with that person'));
    }
    const distributable = await mayDistribute(this.deps, {
      ...input,
      notebook,
      acceptLicence: input.acceptLicence ?? false,
    });
    if (!distributable.ok) return distributable;
    const changed = share.changeProfile(input.profile, input.by);
    if (!changed.ok) return changed;
    return this.deps.shares.save(share);
  }
}

/** The grantee answers an increase of a share they accepted (#347). */
export class AnswerShareIncrease {
  constructor(private readonly deps: ShareDependencies) {}

  async execute(input: {
    user: UserId;
    notebookId: NotebookId;
    accept: boolean;
    by: Authorship;
  }): Promise<Result<void, DomainError>> {
    return onFreshRead(() => this.attempt(input));
  }

  private async attempt(
    input: Parameters<AnswerShareIncrease['execute']>[0],
  ): Promise<Result<void, DomainError>> {
    const share = await this.deps.shares.findIncoming(input.user, input.notebookId);
    if (!share?.isOpen || !(await this.deps.notebooks.ownerGrantsAccess(share))) {
      return err(DomainError.notFound('Notebook not found'));
    }
    const answered = share.answerIncrease(input.accept, input.by);
    if (!answered.ok) return answered;
    return this.deps.shares.save(share);
  }
}

/** The owner dismisses the notice of an answer (RN-ACC-029). */
export class DismissShareAnswer {
  constructor(private readonly deps: ShareDependencies) {}

  async execute(input: {
    context: SubscriptionContext;
    notebookId: NotebookId;
    grantee: UserId;
  }): Promise<Result<void, DomainError>> {
    return onFreshRead(() => this.attempt(input));
  }

  private async attempt(
    input: Parameters<DismissShareAnswer['execute']>[0],
  ): Promise<Result<void, DomainError>> {
    const owned = await ownerOf(this.deps, input.context);
    if (!owned.ok) return owned;
    const share = await this.deps.shares.findOutgoing(
      input.context,
      input.notebookId,
      input.grantee,
    );
    if (!share) return err(DomainError.notFound('This notebook is not shared with that person'));
    share.markSeen(Instant.now());
    return this.deps.shares.saveOwnerSide(share);
  }
}

/** A notebook shared with the person asking, as their Home draws it. */
export interface IncomingShare {
  readonly share: Share;
  readonly notebook: SharedNotebookView;
}

/**
 * The notebooks shared with this person that they can see: pending ones and
 * accepted ones, whose owner's subscription grants access and which still
 * exist (RN-ACC-026, RN-ACC-028). A revocation is a notice, not a notebook.
 *
 * The shares are read at once, not one after another (#420): each depends on
 * nothing but itself, and the answer keeps the order they were listed in.
 */
export class ListIncomingShares {
  constructor(private readonly deps: ShareDependencies) {}

  async execute(input: { user: UserId }): Promise<Result<IncomingShare[], DomainError>> {
    const grants = ownerGrantsOnce(this.deps.notebooks);
    const shares = (await this.deps.shares.listIncoming(input.user)).filter(
      (share) => share.state === 'pending' || share.state === 'accepted',
    );
    const read = await Promise.all(
      shares.map(async (share): Promise<IncomingShare | null> => {
        if (!(await grants(share))) return null;
        const notebook = await this.deps.notebooks.through(share);
        return notebook ? { share, notebook } : null;
      }),
    );
    return ok(read.filter((found): found is IncomingShare => found !== null));
  }
}

/** The grantee's answer to a share that waits for one (RN-ACC-026). */
export class AnswerShare {
  constructor(private readonly deps: ShareDependencies) {}

  async execute(input: {
    user: UserId;
    notebookId: NotebookId;
    accept: boolean;
    by: Authorship;
  }): Promise<Result<void, DomainError>> {
    return onFreshRead(() => this.attempt(input));
  }

  private async attempt(
    input: Parameters<AnswerShare['execute']>[0],
  ): Promise<Result<void, DomainError>> {
    const share = await this.visible(input.user, input.notebookId);
    if (!share) return err(DomainError.notFound('Notebook not found'));
    if (input.accept) {
      const accepted = share.accept(input.by);
      if (!accepted.ok) return accepted;
      return this.deps.shares.save(share);
    }
    const rejected = share.reject(input.by);
    if (!rejected.ok) return rejected;
    return this.deps.shares.saveClosedByGrantee(share);
  }

  private async visible(user: UserId, notebookId: NotebookId): Promise<Share | null> {
    const share = await this.deps.shares.findIncoming(user, notebookId);
    if (!share || share.state === 'revoked') return null;
    if (!(await this.deps.notebooks.ownerGrantsAccess(share))) return null;
    return share;
  }
}

/** The grantee leaves a notebook they accepted, and says whether the owner is told. */
export class LeaveShare {
  constructor(private readonly deps: ShareDependencies) {}

  async execute(input: {
    user: UserId;
    notebookId: NotebookId;
    notifyOwner: boolean;
    by: Authorship;
  }): Promise<Result<void, DomainError>> {
    return onFreshRead(() => this.attempt(input));
  }

  private async attempt(
    input: Parameters<LeaveShare['execute']>[0],
  ): Promise<Result<void, DomainError>> {
    const share = await this.deps.shares.findIncoming(input.user, input.notebookId);
    if (!share || share.state !== 'accepted')
      return err(DomainError.notFound('Notebook not found'));
    const left = share.leave(input.notifyOwner, input.by);
    if (!left.ok) return left;
    return this.deps.shares.saveClosedByGrantee(share);
  }
}

/** The grantee dismisses the notice of a revocation (RN-ACC-029). */
export class DismissRevokedShare {
  constructor(private readonly deps: ShareDependencies) {}

  async execute(input: {
    user: UserId;
    notebookId: NotebookId;
  }): Promise<Result<void, DomainError>> {
    const share = await this.deps.shares.findIncoming(input.user, input.notebookId);
    if (!share || share.state !== 'revoked') return err(DomainError.notFound('Notice not found'));
    await this.deps.shares.dismissIncoming(input.user, input.notebookId);
    return ok();
  }
}

export interface ShareNotice {
  readonly kind: 'shared' | 'increase' | 'revoked' | 'accepted' | 'rejected' | 'left';
  readonly share: Share;
  readonly notebookName: string | null;
}

/**
 * What the notifications button lists (RN-ACC-029): on the grantee's side the
 * shares waiting for an answer and the revocations not yet dismissed; on the
 * owner's side the answers not yet dismissed, a silent departure excepted.
 */
export class ListNotifications {
  constructor(private readonly deps: ShareDependencies) {}

  async execute(input: {
    user: UserId;
    context: SubscriptionContext | null;
  }): Promise<Result<ShareNotice[], DomainError>> {
    // Both sides, and every share of each, are read at once (#420): the bell
    // asks this on every page, and no notice depends on another.
    const [incoming, outgoing] = await Promise.all([
      this.incoming(input.user),
      this.outgoing(input.context),
    ]);
    const notices = [...incoming, ...outgoing];

    // The newest first: what changed last is what the person came to see.
    notices.sort((a, b) => noticeAt(b).localeCompare(noticeAt(a)));
    return ok(notices);
  }

  /** The grantee's side: what waits for an answer, and the revocations. */
  private async incoming(user: UserId): Promise<ShareNotice[]> {
    const grants = ownerGrantsOnce(this.deps.notebooks);
    const read = await Promise.all(
      (await this.deps.shares.listIncoming(user)).map(
        async (share): Promise<ShareNotice | null> => {
          if (share.state === 'revoked') {
            const notebook = await this.deps.notebooks.through(share);
            return { kind: 'revoked', share, notebookName: notebook?.name ?? null };
          }
          const waits =
            share.state === 'pending' ? 'shared' : share.pendingProfile ? 'increase' : null;
          if (!waits) return null;
          if (!(await grants(share))) return null;
          const notebook = await this.deps.notebooks.through(share);
          return notebook ? { kind: waits, share, notebookName: notebook.name } : null;
        },
      ),
    );
    return read.filter((notice): notice is ShareNotice => notice !== null);
  }

  /** The owner's side: the answers not yet dismissed. */
  private async outgoing(context: SubscriptionContext | null): Promise<ShareNotice[]> {
    if (!context || !this.deps.subscriptions) return [];
    const owned = await requireOwner(this.deps.subscriptions, context.userId);
    if (!owned.ok) return [];
    const shares = (await this.deps.shares.listOutgoing(context, null)).filter(
      (share) => share.ownerHasNotice,
    );
    return Promise.all(
      shares.map(async (share): Promise<ShareNotice> => {
        const notebook = await this.deps.notebooks.own(context, share.notebookId);
        return {
          kind: share.state as 'accepted' | 'rejected' | 'left',
          share,
          notebookName: notebook?.name ?? null,
        };
      }),
    );
  }
}

/** When the change a notice tells of happened. */
export function noticeAt(notice: ShareNotice): string {
  if (notice.kind === 'shared') return notice.share.sharedAt.toISOString();
  if (notice.kind === 'increase') {
    return (notice.share.pendingSince ?? notice.share.sharedAt).toISOString();
  }
  return (notice.share.answeredAt ?? notice.share.sharedAt).toISOString();
}

/**
 * The door a request on a notebook of another subscription goes through
 * (RN-ACC-026): the share of that notebook with this person, accepted, whose
 * owner's subscription grants access. Anything else answers null, and the
 * caller answers as for a notebook that does not exist (RN-SUB-004).
 */
export class OpenSharedNotebook {
  constructor(private readonly deps: Pick<ShareDependencies, 'shares' | 'notebooks'>) {}

  async execute(input: { user: UserId; notebookId: NotebookId }): Promise<Share | null> {
    const share = await this.deps.shares.findIncoming(input.user, input.notebookId);
    if (!share?.isOpen) return null;
    if (!(await this.deps.notebooks.ownerGrantsAccess(share))) return null;
    return share;
  }
}
