/**
 * A message the inbox received (#731): what is kept beside it for `tools
 * inbox`, and what the platform administrators are told, with its text and
 * without its attachments.
 */

import PostalMime from 'postal-mime';
import { describe, expect, it } from 'vitest';
import {
  htmlToText,
  inboxAddressOf,
  noticeOf,
  summaryOf,
} from '../src/adapters/inbound/mail-received.js';
import {
  MailedPlatformNotices,
  QUOTED_TEXT_LIMIT,
  type NoticeTransport,
  type OutgoingNotice,
} from '../src/adapters/outbound/mail/MailedPlatformNotices.js';
import type { ReceivedMailNotice } from '../src/domain/ports/index.js';

const RECEIPT = {
  id: 'o3vrnil0e2ic28trm7dfhrc2v0',
  address: 'support@example.test',
  receivedAt: '2026-12-21T12:00:00.000Z',
  suspicious: false,
};

function message(parts: { readonly headers?: string; readonly body: string }): string {
  return [
    'From: Ana Souza <ana@example.org>',
    'To: support@example.test',
    'Subject: =?UTF-8?Q?D=C3=BAvida_sobre_a_assinatura?=',
    'Message-ID: <first@example.org>',
    'MIME-Version: 1.0',
    ...(parts.headers ? [parts.headers] : []),
    '',
    parts.body,
  ].join('\r\n');
}

describe('what the inbox keeps beside a message', () => {
  it('reads its sender, its subject, its text and its attachments', async () => {
    const raw = message({
      headers: 'Reply-To: ana.work@example.org\r\nContent-Type: multipart/mixed; boundary=b',
      body: [
        '--b',
        'Content-Type: text/plain; charset=utf-8',
        '',
        'Olá,\r\nnão consigo entrar.',
        '--b',
        'Content-Type: application/pdf; name=print.pdf',
        'Content-Disposition: attachment; filename=print.pdf',
        'Content-Transfer-Encoding: base64',
        '',
        'JVBERi0xLjQK',
        '--b--',
      ].join('\r\n'),
    });

    const summary = summaryOf(await PostalMime.parse(raw), RECEIPT);

    expect(summary).toMatchObject({
      id: RECEIPT.id,
      address: 'support@example.test',
      from: 'Ana Souza <ana@example.org>',
      replyTo: 'ana.work@example.org',
      subject: 'Dúvida sobre a assinatura',
      messageId: '<first@example.org>',
      text: 'Olá,\nnão consigo entrar.',
      attachments: [{ name: 'print.pdf', type: 'application/pdf', size: 9 }],
      suspicious: false,
    });
  });

  it('answers to the From when the message names no Reply-To', async () => {
    const raw = message({ headers: 'Content-Type: text/plain', body: 'Hi' });
    expect(summaryOf(await PostalMime.parse(raw), RECEIPT).replyTo).toBe('ana@example.org');
  });

  it('turns an HTML body into text when the message carries no text part', async () => {
    const raw = message({
      headers: 'Content-Type: text/html; charset=utf-8',
      body: '<html><head><style>p{color:red}</style></head><body><p>Hello&nbsp;<b>there</b></p><p>See <a href="https://example.org/x">the page</a>.</p></body></html>',
    });
    expect(summaryOf(await PostalMime.parse(raw), RECEIPT).text).toBe(
      'Hello there\n\nSee the page (https://example.org/x).',
    );
  });
});

describe('the text of an HTML body', () => {
  it('keeps lines, items and entities, and drops what is not read', () => {
    expect(
      htmlToText(
        '<!-- tracking --><script>x()</script><h1>Title</h1>Line one<br>Line two<ul><li>a</li><li>b &amp; c</li></ul><p>&#233;&#x20AC;</p>',
      ),
    ).toBe('Title\n\nLine one\nLine two\n\n- a\n- b & c\n\né€');
  });

  it('does not repeat a link whose words are its address', () => {
    expect(htmlToText('<a href="https://example.org">https://example.org</a>')).toBe(
      'https://example.org',
    );
  });
});

describe('the address a message arrived at', () => {
  it('is the first recipient the inbox declares', () => {
    expect(
      inboxAddressOf(['Someone@Elsewhere.test', 'Privacy@Example.test'], ['support', 'privacy']),
    ).toEqual({ address: 'privacy@example.test', local: 'privacy' });
  });

  it('is none when no recipient is of the inbox', () => {
    expect(inboxAddressOf(['other@example.test'], ['support'])).toBeNull();
  });
});

function mailbox(): NoticeTransport & { sent: OutgoingNotice[] } {
  const sent: OutgoingNotice[] = [];
  return { sent, send: async (notice) => void sent.push(notice) };
}

function notify(locale: string, mail: ReceivedMailNotice) {
  const transport = mailbox();
  const notices = new MailedPlatformNotices(transport, {
    administrators: async () => [{ email: 'admin@example.test', locale }],
    environment: 'staging',
    site: 'https://stg.example.test',
  });
  return notices.mailReceived(mail).then(() => transport.sent);
}

const MAIL: ReceivedMailNotice = {
  address: 'support@example.test',
  from: 'Ana Souza <ana@example.org>',
  subject: 'Dúvida',
  text: 'Olá,\nnão consigo <entrar>.',
  attachments: [{ name: 'print.pdf', size: 2_400_000 }],
  id: RECEIPT.id,
  suspicious: false,
};

describe('the notice of a message the inbox received', () => {
  it('carries its text, names its attachments without carrying them, and says how to read and answer it', async () => {
    const [notice] = await notify('pt_BR', MAIL);

    expect(notice?.to).toBe('admin@example.test');
    expect(notice?.subject).toBe('[staging] Para support@example.test: Dúvida');
    expect(notice?.html).toContain('De: Ana Souza &lt;ana@example.org&gt;');
    expect(notice?.html).toContain('white-space:pre-wrap');
    expect(notice?.html).toContain('Olá,\nnão consigo &lt;entrar&gt;.');
    expect(notice?.html).toContain('um anexo');
    expect(notice?.html).toContain('print.pdf (2,3 MB)');
    expect(notice?.html).toContain(`pnpm tools inbox read ${RECEIPT.id} --environment staging`);
    expect(notice?.html).toContain(`pnpm tools inbox reply ${RECEIPT.id}`);
  });

  it('is written in English to an administrator who reads English, and warns of what SES found', async () => {
    const [notice] = await notify('en_US', { ...MAIL, suspicious: true, attachments: [] });

    expect(notice?.subject).toBe('[staging] To support@example.test: Dúvida');
    expect(notice?.html).toContain('SES marked it as spam');
    expect(notice?.html).not.toContain('It carries');
  });

  it('cuts a text past its limit', async () => {
    const [notice] = await notify('en_US', { ...MAIL, text: 'x'.repeat(QUOTED_TEXT_LIMIT + 10) });

    expect(notice?.html).toContain('The text was cut here.');
    expect(notice?.html).not.toContain('x'.repeat(QUOTED_TEXT_LIMIT + 1));
  });

  it('is built from what is kept beside the message', async () => {
    const raw = message({ headers: 'Content-Type: text/plain', body: 'Hi' });
    const notice = noticeOf(summaryOf(await PostalMime.parse(raw), RECEIPT));
    expect(notice).toEqual({
      address: 'support@example.test',
      from: 'Ana Souza <ana@example.org>',
      subject: 'Dúvida sobre a assinatura',
      text: 'Hi',
      attachments: [],
      id: RECEIPT.id,
      suspicious: false,
    });
  });
});
