/**
 * The inbox of an environment (#731): the messages its addresses received,
 * e.g. privacy@memorysmith.app, as the bucket of the inbox keeps them.
 *
 *   pnpm tools inbox --environment production
 *   pnpm tools inbox read <id> --environment production [--to <folder>]
 *   pnpm tools inbox reply <id> --file <answer.txt> --environment production [--send]
 *
 * With no command it lists the messages, newest first, and whether each was
 * answered. `read` prints one as text, and saves the message itself and its
 * attachments to a folder (`inbox-<id>` by default). `reply` answers one from
 * the address that received it, to its Reply-To or its From, threaded under
 * it: it shows the answer, and sends it only with --send, keeping it in the
 * bucket beside the message.
 *
 * It runs with the credentials of the account of the environment, and refuses
 * any other.
 */

import { CloudFormationClient, DescribeStacksCommand } from '@aws-sdk/client-cloudformation';
import {
  GetObjectCommand,
  ListObjectsV2Command,
  PutObjectCommand,
  S3Client,
} from '@aws-sdk/client-s3';
import { SendEmailCommand, SESv2Client } from '@aws-sdk/client-sesv2';
import { GetCallerIdentityCommand, STSClient } from '@aws-sdk/client-sts';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { parseArgs } from 'node:util';
import MailComposer from 'nodemailer/lib/mail-composer/index.js';
import PostalMime from 'postal-mime';
import { declaredEnvironment, stackIdOf } from './lib/environments.js';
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
} from './lib/inbox.js';
import { fail, say } from './lib/platform.js';

const { values, positionals } = parseArgs({
  allowPositionals: true,
  options: {
    environment: { type: 'string', default: 'staging' },
    to: { type: 'string' },
    file: { type: 'string' },
    send: { type: 'boolean', default: false },
  },
});
const [command, id] = positionals;
if (command !== undefined && command !== 'read' && command !== 'reply') {
  fail(`There is no inbox command "${command}": list with no command, or read or reply <id>.`);
}
if (command && (!id || !isMessageId(id))) {
  fail(`${command} names a message by its id, as the list and the notice give it.`);
}

const name = values.environment;
const declared = declaredEnvironment(name) ?? fail(`There is no environment "${name}".`);
const region = declared.region ?? process.env['AWS_REGION'] ?? 'us-east-1';

const caller = await new STSClient({ region }).send(new GetCallerIdentityCommand({}));
const refused = accountRefusal(caller.Account ?? '', declared.account);
if (refused) fail(refused);

const stack = await new CloudFormationClient({ region }).send(
  new DescribeStacksCommand({ StackName: stackIdOf(name, 'Identity') }),
);
const outputs = Object.fromEntries(
  (stack.Stacks?.[0]?.Outputs ?? []).map((output) => [output.OutputKey, output.OutputValue]),
);
const bucket = outputs['InboxBucket'];
if (!bucket) {
  fail(`The ${name} environment keeps no inbox: it declares no address that receives mail.`);
}
const addresses = (outputs['InboxAddresses'] ?? '').split(',').filter(Boolean);
const s3 = new S3Client({ region });

async function keys(prefix = ''): Promise<string[]> {
  const found: string[] = [];
  let token: string | undefined;
  do {
    const page = await s3.send(
      new ListObjectsV2Command({
        Bucket: bucket,
        ...(prefix ? { Prefix: prefix } : {}),
        ...(token ? { ContinuationToken: token } : {}),
      }),
    );
    for (const object of page.Contents ?? []) if (object.Key) found.push(object.Key);
    token = page.IsTruncated ? page.NextContinuationToken : undefined;
  } while (token);
  return found;
}

async function bytesOf(key: string): Promise<Uint8Array | null> {
  try {
    const object = await s3.send(new GetObjectCommand({ Bucket: bucket, Key: key }));
    return (await object.Body?.transformToByteArray()) ?? null;
  } catch (error) {
    if (error instanceof Error && error.name === 'NoSuchKey') return null;
    throw error;
  }
}

/** The summary of a message, looked for under each address of the inbox. */
async function summaryOf(messageId: string): Promise<{ summary: MailSummary; raw: string }> {
  for (const address of addresses) {
    const local = address.split('@')[0] ?? '';
    const found = await bytesOf(`${local}/${messageId}.json`);
    if (found) {
      const key = `${local}/${messageId}.json`;
      return {
        summary: summaryFrom(new TextDecoder().decode(found), key),
        raw: `${local}/${messageId}`,
      };
    }
  }
  return fail(`The inbox of ${name} keeps no message ${messageId}.`);
}

if (!command) {
  const all = await keys();
  const summaries: MailSummary[] = [];
  for (const key of summaryKeys(all)) {
    const found = await bytesOf(key);
    if (found) summaries.push(summaryFrom(new TextDecoder().decode(found), key));
  }
  say(`\nThe inbox of ${name}: ${addresses.join(', ')}.`);
  if (summaries.length === 0) {
    say('No message.');
  } else {
    for (const row of rowsOf(summaries, answeredIds(all))) say(row);
    say(
      '\nRead one with pnpm tools inbox read <id>, and answer it with reply <id> --file <answer>.',
    );
  }
} else if (command === 'read') {
  const { summary, raw } = await summaryOf(id!);
  say(`\nTo: ${summary.address}`);
  say(`From: ${summary.from}`);
  if (summary.replyTo && !summary.from.includes(summary.replyTo))
    say(`Reply-To: ${summary.replyTo}`);
  say(`Date: ${summary.receivedAt}`);
  say(`Subject: ${summary.subject}`);
  if (summary.suspicious) say('SES marked it as spam or as carrying a virus.');
  say(`\n${summary.text || '(no text)'}\n`);
  const folder = resolve(values.to ?? `inbox-${summary.id}`);
  const message = (await bytesOf(raw)) ?? fail(`The inbox keeps no message at ${raw}.`);
  mkdirSync(folder, { recursive: true });
  writeFileSync(join(folder, 'message.eml'), message);
  const parsed = await PostalMime.parse(message);
  parsed.attachments.forEach((file, index) => {
    const saved = join(folder, safeFileName(file.filename ?? '', index));
    writeFileSync(
      saved,
      typeof file.content === 'string' ? file.content : new Uint8Array(file.content),
    );
    say(`Attachment saved: ${saved}`);
  });
  say(`The message, whole: ${join(folder, 'message.eml')}`);
} else {
  if (!values.file) fail('reply takes the text of the answer from a file: --file <answer.txt>.');
  const body = readFileSync(values.file, 'utf8');
  if (body.trim() === '') fail(`${values.file} is empty: there is nothing to answer with.`);
  const { summary } = await summaryOf(id!);
  if (!summary.replyTo) fail('The message names no address to answer to.');
  const references = referencesOf(summary);
  const mail = new MailComposer({
    from: { name: 'MemorySmith', address: summary.address },
    to: summary.replyTo,
    subject: replySubject(summary.subject),
    text: body,
    ...(summary.messageId ? { inReplyTo: summary.messageId } : {}),
    ...(references ? { references } : {}),
  });
  const raw: Buffer = await new Promise((done, failed) => {
    mail.compile().build((error, built) => (error ? failed(error) : done(built)));
  });
  say(`\nFrom: MemorySmith <${summary.address}>`);
  say(`To: ${summary.replyTo}`);
  say(`Subject: ${replySubject(summary.subject)}`);
  say(`In reply to: ${summary.messageId ?? '(the message names no Message-ID)'}`);
  say(`\n${body.trimEnd()}\n`);
  if (!values.send) {
    say('Nothing was sent. Run it again with --send to send this answer.');
  } else {
    const sent = await new SESv2Client({ region }).send(
      new SendEmailCommand({ Content: { Raw: { Data: new Uint8Array(raw) } } }),
    );
    const sentId = sent.MessageId ?? `${Date.now()}`;
    await s3.send(
      new PutObjectCommand({
        Bucket: bucket,
        Key: replyKey(summary, sentId),
        Body: raw,
        ContentType: 'message/rfc822',
      }),
    );
    say(`Sent to ${summary.replyTo}, and kept beside the message (${replyKey(summary, sentId)}).`);
  }
}
