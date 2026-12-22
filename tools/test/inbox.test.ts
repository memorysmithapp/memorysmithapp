/**
 * What `tools inbox` decides about the inbox of an environment (#731): which
 * objects are messages and which answers, the summary the inbox function
 * writes, and how an answer threads under its message.
 */

import { describe, expect, it } from 'vitest';
import {
  accountRefusal,
  answeredIds,
  isMessageId,
  referencesOf,
  replyKey,
  replySubject,
  rowsOf,
  safeFileName,
  summaryFrom,
  summaryKeys,
  type MailSummary,
} from '../commands/lib/inbox.js';

const ID = 'o3vrnil0e2ic28trm7dfhrc2v0clambda4nbp0g01';

const SUMMARY: MailSummary = {
  id: ID,
  address: 'privacy@memorysmith.app',
  receivedAt: '2026-12-21T12:00:05.000Z',
  from: 'Ana Souza <ana@example.org>',
  replyTo: 'ana@example.org',
  subject: 'Meus dados',
  messageId: '<first@example.org>',
  references: '<zero@example.org>',
  text: 'Quero saber o que vocês guardam.',
  attachments: [{ name: 'doc.pdf', type: 'application/pdf', size: 1200 }],
  suspicious: false,
};

describe('the objects of the bucket of the inbox', () => {
  it('are summaries beside their messages, and answers apart', () => {
    const keys = [
      `privacy/${ID}`,
      `privacy/${ID}.json`,
      'privacy/AMAZON_SES_SETUP_NOTIFICATION',
      `replies/privacy/${ID}/0100abc.eml`,
    ];
    expect(summaryKeys(keys)).toEqual([`privacy/${ID}.json`]);
    expect([...answeredIds(keys)]).toEqual([ID]);
  });

  it('keeps an answer beside the message it answers', () => {
    expect(replyKey(SUMMARY, '0100abc')).toBe(`replies/privacy/${ID}/0100abc.eml`);
  });
});

describe('a summary', () => {
  it('is read as the inbox function writes it', () => {
    expect(summaryFrom(JSON.stringify(SUMMARY), 'k')).toEqual(SUMMARY);
  });

  it('is refused when it is not one, naming what it lacks', () => {
    expect(() => summaryFrom('{"id":"x"}', 'privacy/x.json')).toThrow(/privacy\/x.json.*address/);
  });
});

describe('an answer', () => {
  it('carries the subject under one Re:', () => {
    expect(replySubject('Meus dados')).toBe('Re: Meus dados');
    expect(replySubject('RE: Meus dados')).toBe('RE: Meus dados');
    expect(replySubject('  ')).toBe('Re:');
  });

  it('carries the References of the message, then its Message-ID', () => {
    expect(referencesOf(SUMMARY)).toBe('<zero@example.org> <first@example.org>');
    expect(referencesOf({ messageId: '<first@example.org>', references: null })).toBe(
      '<first@example.org>',
    );
    expect(referencesOf({ messageId: null, references: null })).toBeNull();
  });
});

describe('the list', () => {
  it('shows the newest first, and says which were answered', () => {
    const older = {
      ...SUMMARY,
      id: 'a'.repeat(40),
      receivedAt: '2026-12-20T09:00:00.000Z',
      attachments: [],
    };
    const rows = rowsOf([older, SUMMARY], new Set([older.id]));
    expect(rows[0]).toBe(
      `2026-12-21 12:00  privacy@memorysmith.app  Ana Souza <ana@example.org>  "Meus dados"  [new, 1 attachment]  ${ID}`,
    );
    expect(rows[1]).toContain('[answered]');
  });
});

describe('the credentials', () => {
  it('are those of the account of the environment', () => {
    expect(accountRefusal('111111111111', '111111111111')).toBeNull();
    expect(accountRefusal('222222222222', '111111111111')).toMatch(/lives in 111111111111/);
  });
});

describe('a message id and an attachment name', () => {
  it('admit what SES writes, and nothing that leaves the folder', () => {
    expect(isMessageId(ID)).toBe(true);
    expect(isMessageId('../etc')).toBe(false);
    expect(safeFileName('../../secret.txt', 0)).toBe('_.._secret.txt');
    expect(safeFileName('', 2)).toBe('attachment-3');
  });
});
