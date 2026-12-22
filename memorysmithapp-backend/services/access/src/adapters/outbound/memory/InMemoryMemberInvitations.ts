/** The invitations of the people of an open installation, in memory (#741). */

import {
  type Authorship,
  ConcurrencyError,
  err,
  Instant,
  type NotebookId,
  ok,
  type Result,
  SubscriptionId,
  type SubscriptionContext,
  type UserId,
} from '@memorysmithapp/kernel';
import type {
  InvitationOffer,
  MemberInvitation,
  MemberInvitationStore,
  OpenInvitation,
} from '../../../domain/ports/index.js';

type Held = { -readonly [K in keyof MemberInvitation]: MemberInvitation[K] } & {
  forgetAddressAt: Instant;
};

export class InMemoryMemberInvitations implements MemberInvitationStore {
  private limit: number | null = null;
  private readonly asked = new Map<string, Set<string>>();
  private readonly sent = new Set<string>();
  private readonly refused = new Set<string>();
  private readonly tokens = new Map<string, { key: string; until: Instant }>();
  private readonly openOnes = new Map<string, OpenInvitation>();
  private readonly lines = new Map<string, { offer: InvitationOffer; until: Instant }>();
  private readonly history = new Map<string, Held>();

  constructor(private readonly clock: () => Instant = () => Instant.now()) {}

  async dailyEmails(): Promise<number | null> {
    return this.limit;
  }

  async setDailyEmails(limit: number): Promise<void> {
    this.limit = limit;
  }

  async ask(user: UserId, key: string, day: string, limit: number): Promise<boolean> {
    const at = `${user.value}|${day}`;
    const asked = this.asked.get(at) ?? new Set<string>();
    if (!asked.has(key) && asked.size >= limit) return false;
    this.asked.set(at, asked.add(key));
    return true;
  }

  async sentMessage(user: UserId, key: string, day: string): Promise<boolean> {
    return this.sent.has(`${user.value}|${key}|${day}`);
  }

  async claimMessage(user: UserId, key: string, day: string): Promise<boolean> {
    if (await this.sentMessage(user, key, day)) return false;
    this.sent.add(`${user.value}|${key}|${day}`);
    return true;
  }

  async releaseMessage(user: UserId, key: string, day: string): Promise<void> {
    this.sent.delete(`${user.value}|${key}|${day}`);
  }

  async refuses(key: string): Promise<boolean> {
    return this.refused.has(key);
  }

  async keepRefusal(tokenDigest: string, key: string, until: Instant): Promise<void> {
    this.tokens.set(tokenDigest, { key, until });
  }

  async refuse(tokenDigest: string, at: Instant): Promise<void> {
    const found = this.tokens.get(tokenDigest);
    if (found?.until.isAfter(at)) this.refused.add(found.key);
  }

  async open(key: string): Promise<OpenInvitation | null> {
    return this.openOnes.get(key) ?? null;
  }

  async invite(
    input: Parameters<MemberInvitationStore['invite']>[0],
  ): Promise<Result<void, ConcurrencyError>> {
    const { offer } = input;
    const open = this.openOnes.get(offer.key);
    if (input.joins) {
      const held = this.history.get(input.joins);
      if (!open || !held || open.invitationId !== input.joins || open.claim) {
        return err(new ConcurrencyError());
      }
      this.openOnes.set(offer.key, {
        ...open,
        expiresAt: offer.expiresAt,
        offers: [...open.offers.filter((each) => !each.notebookId.equals(offer.notebookId)), offer],
      });
      held.expiresAt = offer.expiresAt;
      held.forgetAddressAt = input.forgetAddressAt;
    } else {
      if (open && open.invitationId !== input.replaces) return err(new ConcurrencyError());
      const invitationId = SubscriptionId.generate().value;
      this.openOnes.set(offer.key, {
        key: offer.key,
        invitationId,
        inviterSubscriptionId: offer.ownerSubscriptionId,
        expiresAt: offer.expiresAt,
        claim: null,
        offers: [offer],
      });
      this.history.set(invitationId, {
        invitationId,
        inviterUserId: offer.ownerUserId.value,
        inviterEmail: offer.ownerEmail,
        inviterSubscriptionId: offer.ownerSubscriptionId.value,
        notebookId: offer.notebookId.value,
        notebookName: input.notebookName,
        email: offer.email,
        invitedAt: offer.invitedAt,
        expiresAt: offer.expiresAt,
        joinedAt: null,
        joinedUserId: null,
        canceledAt: null,
        forgetAddressAt: input.forgetAddressAt,
      });
    }
    this.lines.set(this.line(offer.ownerSubscriptionId.value, offer.notebookId, offer.key), {
      offer,
      until: input.forgetAddressAt,
    });
    return ok();
  }

  async offersOf(owner: SubscriptionContext, notebookId: NotebookId): Promise<InvitationOffer[]> {
    const prefix = this.line(owner.subscriptionId.value, notebookId, '');
    return [...this.lines.entries()]
      .filter(([key, line]) => key.startsWith(prefix) && line.until.isAfter(this.clock()))
      .map(([, line]) => line.offer);
  }

  async withdraw(
    owner: SubscriptionContext,
    notebookId: NotebookId,
    key: string,
    by: Authorship,
  ): Promise<Result<boolean, ConcurrencyError>> {
    return this.takeBack(owner, notebookId, key, by);
  }

  async removeNotebook(owner: SubscriptionContext, notebookId: NotebookId): Promise<void> {
    for (const offer of await this.offersOf(owner, notebookId)) {
      this.takeBack(owner, notebookId, offer.key, null);
    }
  }

  async claim(
    key: string,
    invitationId: string,
    proposed: SubscriptionId,
  ): Promise<OpenInvitation | null> {
    const open = this.openOnes.get(key);
    if (open?.invitationId !== invitationId) return null;
    const claimed = { ...open, claim: open.claim ?? proposed };
    this.openOnes.set(key, claimed);
    return claimed;
  }

  async complete(
    invitation: OpenInvitation,
    joined: { readonly user: UserId; readonly email: string; readonly at: Instant },
  ): Promise<void> {
    const held = this.history.get(invitation.invitationId);
    if (!held || this.openOnes.get(invitation.key)?.invitationId !== invitation.invitationId)
      return;
    this.openOnes.delete(invitation.key);
    held.joinedAt = joined.at;
    held.joinedUserId = joined.user.value;
    held.email = joined.email;
    for (const offer of invitation.offers) {
      this.lines.delete(this.line(offer.ownerSubscriptionId.value, offer.notebookId, offer.key));
    }
  }

  async ofInviter(owner: SubscriptionContext): Promise<MemberInvitation[]> {
    return (await this.all()).filter(
      (each) => each.inviterSubscriptionId === owner.subscriptionId.value,
    );
  }

  async all(): Promise<MemberInvitation[]> {
    return [...this.history.values()]
      .map(({ forgetAddressAt, ...held }) => ({
        ...held,
        email: held.joinedAt || forgetAddressAt.isAfter(this.clock()) ? held.email : null,
      }))
      .sort((a, b) => b.invitedAt.epochMillis - a.invitedAt.epochMillis);
  }

  private takeBack(
    owner: SubscriptionContext,
    notebookId: NotebookId,
    key: string,
    by: Authorship | null,
  ): Result<boolean, ConcurrencyError> {
    const line = this.line(owner.subscriptionId.value, notebookId, key);
    if (!this.lines.has(line)) return ok(false);
    const open = this.openOnes.get(key);
    const held = open?.offers.some((offer) => offer.notebookId.equals(notebookId));
    if (open && held) {
      if (open.claim) return err(new ConcurrencyError());
      const offers = open.offers.filter((offer) => !offer.notebookId.equals(notebookId));
      if (by && offers.length === 0) {
        this.openOnes.delete(key);
        const record = this.history.get(open.invitationId);
        if (record) record.canceledAt = by.at;
      } else {
        this.openOnes.set(key, { ...open, offers });
      }
    }
    this.lines.delete(line);
    return ok(true);
  }

  private line(subscriptionId: string, notebookId: NotebookId, key: string): string {
    return `${subscriptionId}|${notebookId.value}|${key}`;
  }
}
