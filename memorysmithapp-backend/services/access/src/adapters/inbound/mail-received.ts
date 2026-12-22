/**
 * A message arrived at an address of the inbox (#731).
 *
 * SES keeps the message whole in the bucket of the inbox, under the local part
 * of the address it arrived at (`support/<messageId>`), and then calls this
 * function. It reads the message once, writes beside it what `tools inbox`
 * lists and answers by (`support/<messageId>.json`), and tells the platform
 * administrators by e-mail, with its text and without its attachments.
 *
 * The bucket holds no subscription's content and nothing of the product reads
 * it: the inbox is the operator's mail, not a notebook (INV-01 does not reach
 * it). The one line of the operation names the address, never the sender, the
 * subject or the text.
 */

import { GetObjectCommand, PutObjectCommand, S3Client } from '@aws-sdk/client-s3';
import { observe } from '@memorysmithapp/observability';
import PostalMime, { type Address, type Email } from 'postal-mime';
import type { ReceivedMailNotice } from '../../domain/ports/index.js';
import { CognitoAccountDirectory } from '../outbound/cognito/CognitoAccountDirectory.js';
import { noticesOf } from '../outbound/mail/MailedPlatformNotices.js';

/** What SES hands a Lambda action of a receipt rule, as much of it as is read. */
export interface ReceiptEvent {
  readonly Records: readonly {
    readonly ses: {
      readonly mail: { readonly messageId: string; readonly timestamp: string };
      readonly receipt: {
        readonly recipients: readonly string[];
        readonly spamVerdict?: { readonly status: string };
        readonly virusVerdict?: { readonly status: string };
      };
    };
  }[];
}

/**
 * What `tools inbox` reads of a message without opening it, kept beside it.
 * Its shape is read by `tools/commands/lib/inbox.ts`, which shares no code with
 * this one: a change here is a change there.
 */
export interface MailSummary {
  /** The SES id of the message, the name of its object, and what `tools inbox` names it by. */
  readonly id: string;
  /** The address of the inbox it arrived at. */
  readonly address: string;
  readonly receivedAt: string;
  /** Who sent it, as a person reads it: `Ana <ana@example.com>`. */
  readonly from: string;
  /** Where an answer goes: its Reply-To, or its From. */
  readonly replyTo: string;
  readonly subject: string;
  /** Its Message-ID, which an answer names in In-Reply-To. */
  readonly messageId: string | null;
  /** Its References, which an answer carries on, with its Message-ID after. */
  readonly references: string | null;
  readonly text: string;
  readonly attachments: readonly {
    readonly name: string;
    readonly type: string;
    readonly size: number;
  }[];
  readonly suspicious: boolean;
}

const ENTITIES: Record<string, string> = {
  amp: '&',
  lt: '<',
  gt: '>',
  quot: '"',
  apos: "'",
  nbsp: ' ',
  hellip: '…',
  mdash: '—',
  ndash: '–',
  laquo: '«',
  raquo: '»',
  ldquo: '“',
  rdquo: '”',
  lsquo: '‘',
  rsquo: '’',
  copy: '©',
  reg: '®',
  euro: '€',
};

function decodeEntities(text: string): string {
  return text.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (whole, name: string) => {
    if (name.startsWith('#')) {
      const code =
        name[1] === 'x' || name[1] === 'X'
          ? parseInt(name.slice(2), 16)
          : parseInt(name.slice(1), 10);
      return Number.isFinite(code) && code > 0 && code <= 0x10ffff
        ? String.fromCodePoint(code)
        : whole;
    }
    return ENTITIES[name.toLowerCase()] ?? whole;
  });
}

/**
 * The text of an HTML body, for a message that carries no text part: blocks
 * become lines, a link keeps its address beside its words, and what is not
 * read (the head, styles, scripts, comments) goes.
 */
export function htmlToText(html: string): string {
  const text = html
    .replace(/<!--[\s\S]*?-->/g, '')
    .replace(/<(head|style|script|title)\b[\s\S]*?<\/\1\s*>/gi, '')
    .replace(
      /<a\b[^>]*\bhref\s*=\s*["']([^"']+)["'][^>]*>([\s\S]*?)<\/a\s*>/gi,
      (_whole, href: string, words: string) => {
        const label = words.replace(/<[^>]+>/g, '').trim();
        return href.startsWith('http') && decodeEntities(label) !== href
          ? `${words} (${href})`
          : words;
      },
    )
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<li\b[^>]*>/gi, '\n- ')
    .replace(
      /<\/(p|div|h[1-6]|tr|table|blockquote|ul|ol|section|article|header|footer)\s*>/gi,
      '\n\n',
    )
    .replace(
      /<(p|div|h[1-6]|tr|table|blockquote|ul|ol|section|article|header|footer)\b[^>]*>/gi,
      '\n',
    )
    .replace(/<\/t[dh]\s*>/gi, '\t')
    .replace(/<[^>]+>/g, '');
  return decodeEntities(text)
    .replace(/\r\n?/g, '\n')
    .replace(/[ \t\u00a0]+/g, (spaces) => (spaces.includes('\t') ? '\t' : ' '))
    .split('\n')
    .map((line) => line.trim())
    .join('\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

function shown(address: Address | undefined): string {
  if (!address) return '';
  const mailbox = 'address' in address ? (address.address ?? '') : '';
  const name = address.name?.trim() ?? '';
  if (!mailbox) return name;
  return name && name !== mailbox ? `${name} <${mailbox}>` : mailbox;
}

function mailboxOf(address: Address | undefined): string {
  if (!address) return '';
  if ('address' in address && address.address) return address.address;
  const first = 'group' in address ? address.group?.[0] : undefined;
  return first?.address ?? '';
}

/** What is kept beside a message, read from it as SES received it. */
export function summaryOf(
  email: Email,
  receipt: {
    readonly id: string;
    readonly address: string;
    readonly receivedAt: string;
    readonly suspicious: boolean;
  },
): MailSummary {
  const text = email.text?.trim() ? email.text.trim() : email.html ? htmlToText(email.html) : '';
  return {
    id: receipt.id,
    address: receipt.address,
    receivedAt: receipt.receivedAt,
    from: shown(email.from) || email.sender?.address || '',
    replyTo: mailboxOf(email.replyTo?.[0]) || mailboxOf(email.from),
    subject: email.subject ?? '',
    messageId: email.messageId ?? null,
    references: email.references ?? null,
    text,
    attachments: email.attachments.map((file, index) => ({
      name: file.filename ?? `attachment-${String(index + 1)}`,
      type: file.mimeType,
      size: typeof file.content === 'string' ? file.content.length : file.content.byteLength,
    })),
    suspicious: receipt.suspicious,
  };
}

/** The address of the inbox a message arrived at, among those its rule matched. */
export function inboxAddressOf(
  recipients: readonly string[],
  inbox: readonly string[],
): { readonly address: string; readonly local: string } | null {
  for (const recipient of recipients) {
    const address = recipient.trim().toLowerCase();
    const local = address.split('@')[0] ?? '';
    if (inbox.includes(local)) return { address, local };
  }
  return null;
}

/** What the notice says of a message. */
export function noticeOf(summary: MailSummary): ReceivedMailNotice {
  return {
    address: summary.address,
    from: summary.from,
    subject: summary.subject,
    text: summary.text,
    attachments: summary.attachments.map(({ name, size }) => ({ name, size })),
    id: summary.id,
    suspicious: summary.suspicious,
  };
}

const s3 = new S3Client({});
const bucket = process.env['INBOX_BUCKET'] ?? '';
const inbox = (process.env['INBOX_ADDRESSES'] ?? '').split(',').filter(Boolean);
const directory = new CognitoAccountDirectory(process.env['USER_POOL_ID'] ?? '', '');
const notices = noticesOf(process.env, () => directory.platformAdministrators());

async function receive(event: ReceiptEvent): Promise<void> {
  for (const record of event.Records) {
    const { mail, receipt } = record.ses;
    const arrived = inboxAddressOf(receipt.recipients, inbox);
    if (!arrived) throw new Error('A message reached the inbox at no address it declares.');
    const key = `${arrived.local}/${mail.messageId}`;
    const object = await s3.send(new GetObjectCommand({ Bucket: bucket, Key: key }));
    const raw = await object.Body?.transformToByteArray();
    if (!raw) throw new Error(`The inbox keeps nothing at ${key}.`);
    const summary = summaryOf(await PostalMime.parse(raw), {
      id: mail.messageId,
      address: arrived.address,
      receivedAt: mail.timestamp,
      suspicious: receipt.spamVerdict?.status === 'FAIL' || receipt.virusVerdict?.status === 'FAIL',
    });
    await s3.send(
      new PutObjectCommand({
        Bucket: bucket,
        Key: `${key}.json`,
        Body: JSON.stringify(summary),
        ContentType: 'application/json',
      }),
    );
    if (!notices) throw new Error('The inbox has no way to tell the platform administrators.');
    await notices.mailReceived(noticeOf(summary));
  }
}

/** One line per message, named by the address it arrived at. */
export function handler(event: ReceiptEvent): Promise<void> {
  const address = event.Records[0]?.ses.receipt.recipients[0] ?? 'unknown';
  return observe({ operation: `inbox ${address.toLowerCase()}` }, () => receive(event));
}
