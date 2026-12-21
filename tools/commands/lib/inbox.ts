/**
 * What `tools inbox` decides about the inbox of an environment (#731), with no
 * call to AWS: which objects of the bucket are messages and which answers,
 * what a summary holds, and how an answer threads under its message.
 *
 * The summary is written by the function of the inbox
 * (`memorysmithapp-backend/services/access/src/adapters/inbound/mail-received.ts`),
 * which this shares no code with: its shape is read here, and checked.
 */

/** What the inbox keeps beside a message, for listing and answering it. */
export interface MailSummary {
  readonly id: string;
  readonly address: string;
  readonly receivedAt: string;
  readonly from: string;
  readonly replyTo: string;
  readonly subject: string;
  readonly messageId: string | null;
  readonly references: string | null;
  readonly text: string;
  readonly attachments: readonly {
    readonly name: string;
    readonly type: string;
    readonly size: number;
  }[];
  readonly suspicious: boolean;
}

/** The prefix answers are kept under: `replies/<local>/<id>/<sent>.eml`. */
export const REPLIES = 'replies/';

/** An SES message id: what `read` and `reply` name a message by. */
export function isMessageId(id: string): boolean {
  return /^[a-z0-9]{20,64}$/i.test(id);
}

/** The summaries among the keys of the bucket: `<local>/<id>.json`. */
export function summaryKeys(keys: readonly string[]): string[] {
  return keys.filter(
    (key) => !key.startsWith(REPLIES) && /^[a-z0-9._-]+\/[a-z0-9]+\.json$/i.test(key),
  );
}

/** The messages answered at least once, by their id. */
export function answeredIds(keys: readonly string[]): Set<string> {
  const ids = new Set<string>();
  for (const key of keys) {
    const match = /^replies\/[^/]+\/([^/]+)\//.exec(key);
    if (match?.[1]) ids.add(match[1]);
  }
  return ids;
}

const text = (value: unknown): value is string => typeof value === 'string';

/** A summary as the bucket keeps it, or an error naming what it lacks. */
export function summaryFrom(raw: string, key: string): MailSummary {
  const parsed = JSON.parse(raw) as Record<string, unknown>;
  const missing = ['id', 'address', 'receivedAt', 'from', 'replyTo', 'subject', 'text'].filter(
    (name) => !text(parsed[name]),
  );
  if (missing.length > 0 || !Array.isArray(parsed['attachments'])) {
    throw new Error(
      `${key} is not a summary of the inbox: it lacks ${[...missing, 'attachments'].join(', ')}.`,
    );
  }
  return parsed as unknown as MailSummary;
}

/** The subject of an answer: the message's, under one `Re:`. */
export function replySubject(subject: string): string {
  const trimmed = subject.trim();
  if (trimmed === '') return 'Re:';
  return /^re:/i.test(trimmed) ? trimmed : `Re: ${trimmed}`;
}

/** The References of an answer: those of the message, then its Message-ID. */
export function referencesOf(
  summary: Pick<MailSummary, 'messageId' | 'references'>,
): string | null {
  const ids = [summary.references, summary.messageId]
    .filter((value): value is string => Boolean(value?.trim()))
    .join(' ')
    .trim();
  return ids || null;
}

/** The key an answer is kept under, beside its message. */
export function replyKey(summary: Pick<MailSummary, 'address' | 'id'>, sentId: string): string {
  const local = summary.address.split('@')[0] ?? '';
  return `${REPLIES}${local}/${summary.id}/${sentId}.eml`;
}

/** One line per message, newest first. */
export function rowsOf(summaries: readonly MailSummary[], answered: ReadonlySet<string>): string[] {
  return [...summaries]
    .sort((a, b) => b.receivedAt.localeCompare(a.receivedAt))
    .map((summary) => {
      const marks = [
        answered.has(summary.id) ? 'answered' : 'new',
        ...(summary.attachments.length > 0
          ? [
              `${String(summary.attachments.length)} attachment${summary.attachments.length === 1 ? '' : 's'}`,
            ]
          : []),
        ...(summary.suspicious ? ['spam or virus'] : []),
      ];
      return [
        summary.receivedAt.slice(0, 16).replace('T', ' '),
        summary.address,
        summary.from,
        JSON.stringify(summary.subject),
        `[${marks.join(', ')}]`,
        summary.id,
      ].join('  ');
    });
}

/**
 * Why these credentials may not work the inbox of the environment, or null.
 * The inbox is read and answered in the account the environment names, and in
 * no other: a profile of another account would read another inbox, or none.
 */
export function accountRefusal(caller: string, declared: string | undefined): string | null {
  if (!declared) return null;
  return caller === declared
    ? null
    : `These credentials belong to account ${caller}, and the environment lives in ${declared}: choose the profile of its account.`;
}

/** A name an attachment is saved under, with nothing that leaves the folder. */
export function safeFileName(name: string, index: number): string {
  const cleaned = name
    .replace(/[/\\\0]/g, '_')
    .replace(/^\.+/, '')
    .trim();
  return cleaned || `attachment-${String(index + 1)}`;
}
