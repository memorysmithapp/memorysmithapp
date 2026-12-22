/**
 * The messages the open edition sends of its own (#705): the invitation goes
 * to the person invited, and the notices go to every platform administrator
 * the pool names, each in the language of their account. No installation
 * declares an address for them.
 */

import { describe, expect, it } from 'vitest';
import {
  MailedPlatformNotices,
  noticesOf,
  type NoticeRecipient,
  type NoticeTransport,
  type OutgoingNotice,
} from '../src/adapters/outbound/mail/MailedPlatformNotices.js';
import { AccountLocale } from '../src/domain/values.js';

function mailbox(): NoticeTransport & { sent: OutgoingNotice[] } {
  const sent: OutgoingNotice[] = [];
  return { sent, send: async (notice) => void sent.push(notice) };
}

function notices(transport: NoticeTransport, administrators: readonly NoticeRecipient[]) {
  return new MailedPlatformNotices(transport, {
    administrators: async () => administrators,
    environment: 'staging',
    site: 'https://stg.example.test',
  });
}

describe('the notices to the platform administrators', () => {
  it('reach every administrator of the pool, each in their own language', async () => {
    const transport = mailbox();
    await notices(transport, [
      { email: 'one@example.test', locale: 'en_US' },
      { email: 'two@example.test', locale: 'pt_BR' },
      { email: 'three@example.test', locale: null },
    ]).subscriptionRequested({ email: 'person@example.test' });

    expect(transport.sent.map((notice) => notice.to)).toEqual([
      'one@example.test',
      'two@example.test',
      'three@example.test',
    ]);
    expect(transport.sent[0]?.subject).toBe(
      '[staging] Somebody asked for a MemorySmith subscription',
    );
    expect(transport.sent[1]?.subject).toBe('[staging] Alguém pediu uma assinatura do MemorySmith');
    // An account with no language recorded is written to in the product's default.
    expect(transport.sent[2]?.subject).toBe(transport.sent[1]?.subject);
  });

  it('send nothing when the pool names no administrator', async () => {
    const transport = mailbox();
    await notices(transport, []).freePlacesTaken({ waiting: 2 });

    expect(transport.sent).toEqual([]);
  });

  it('leave the invitation to the person invited', async () => {
    const transport = mailbox();
    await notices(transport, []).invitation({
      email: 'invited@example.test',
      locale: AccountLocale.DEFAULT,
    });

    expect(transport.sent.map((notice) => notice.to)).toEqual(['invited@example.test']);
  });
});

describe('the invitation of a person (#741)', () => {
  it('names who invites and the notebook, and offers to receive no other', async () => {
    const transport = mailbox();
    await notices(transport, []).memberInvitation({
      email: 'invited@example.test',
      locale: AccountLocale.DEFAULT,
      inviterEmail: 'ana@example.test',
      inviterName: 'Ana <b>',
      notebookName: null,
      refusalToken: 'the-token',
    });
    const [sent] = transport.sent;
    expect(sent?.to).toBe('invited@example.test');
    expect(sent?.subject).toBe('[staging] Ana <b> convidou você para o MemorySmith');
    expect(sent?.html).toContain('Ana &lt;b&gt; (ana@example.test) quer compartilhar um caderno');
    expect(sent?.html).toContain('50 MB');
    expect(sent?.html).toContain('https://stg.example.test/no-invitations#the-token');
  });
});

describe('the messages of an installation', () => {
  const none = async () => [];

  it('leave through the sender of the pool, with no address of an administrator declared', () => {
    expect(noticesOf({ SENDER_ADDRESS: 'no-reply@example.test' }, none)).not.toBeNull();
    expect(noticesOf({ NOTICE_RELAY_FUNCTION: 'relay' }, none)).not.toBeNull();
  });

  it('are none where no message can leave', () => {
    expect(noticesOf({}, none)).toBeNull();
  });
});
