/**
 * The messages the product sends of its own in the open edition (#705): the
 * invitation to a person, and the two notices to the platform administrator,
 * a request for a subscription and the ceiling of the free subscription.
 *
 * They leave through the mail the installation already has (ADR-027): SES
 * from the domain of the environment, or the organization's relay, through
 * the function of the pool that speaks to it, since only that function
 * reaches the relay. The notices go to every account of the group of the
 * platform administrators of the pool, each in its own language: the pool
 * already says who they are, so no installation declares an address.
 */

import { InvokeCommand, LambdaClient } from '@aws-sdk/client-lambda';
import { SendEmailCommand, SESv2Client } from '@aws-sdk/client-sesv2';
import { AccountLocale, type AccountLocaleName } from '../../../domain/values.js';
import type { PlatformNotices, ReceivedMailNotice } from '../../../domain/ports/index.js';
import { brandedHtml } from '../../inbound/pool-messages.js';

export interface OutgoingNotice {
  readonly to: string;
  readonly subject: string;
  readonly html: string;
}

/** How a message leaves. */
export interface NoticeTransport {
  send(notice: OutgoingNotice): Promise<void>;
}

/** Through SES, from the sender address the pool sends from. */
export class SesNoticeTransport implements NoticeTransport {
  constructor(
    private readonly sender: string,
    private readonly client: SESv2Client = new SESv2Client({}),
  ) {}

  async send(notice: OutgoingNotice): Promise<void> {
    await this.client.send(
      new SendEmailCommand({
        FromEmailAddress: this.sender,
        Destination: { ToAddresses: [notice.to] },
        Content: {
          Simple: {
            Subject: { Data: notice.subject, Charset: 'UTF-8' },
            Body: { Html: { Data: notice.html, Charset: 'UTF-8' } },
          },
        },
      }),
    );
  }
}

/** The event the relay's function takes for a message of the product itself. */
export const NOTICE_TRIGGER = 'MemorySmith_Notice';

/** Through the organization's relay, handed to the pool's sender function, which reaches it. */
export class RelayNoticeTransport implements NoticeTransport {
  constructor(
    private readonly functionName: string,
    private readonly client: LambdaClient = new LambdaClient({}),
  ) {}

  async send(notice: OutgoingNotice): Promise<void> {
    await this.client.send(
      new InvokeCommand({
        FunctionName: this.functionName,
        InvocationType: 'Event',
        Payload: new TextEncoder().encode(
          JSON.stringify({ triggerSource: NOTICE_TRIGGER, notice }),
        ),
      }),
    );
  }
}

/** A platform administrator a notice goes to, as the pool keeps the account. */
export interface NoticeRecipient {
  readonly email: string;
  /** The language recorded on the account, or null when it has none. */
  readonly locale: string | null;
}

export interface NoticeSetting {
  /** The platform administrators, read from the pool when a notice leaves. */
  readonly administrators: () => Promise<readonly NoticeRecipient[]>;
  readonly environment: string;
  /** The site of the environment, e.g. https://memorysmith.app */
  readonly site: string;
}

interface Words {
  readonly subject: string;
  readonly heading: string;
  readonly paragraphs: readonly string[];
  readonly action?: string;
  /** Text somebody else wrote, quoted as it came (#731). */
  readonly quote?: string;
  readonly closing?: readonly string[];
  /** A quiet link under the message, beside its one door (#741). */
  readonly aside?: { readonly text: string; readonly label: string; readonly href: string };
}

/**
 * The most of a message's text a notice quotes (#731): a message longer than
 * this is cut, and read whole with `tools inbox read`.
 */
export const QUOTED_TEXT_LIMIT = 50_000;

/** A size the way a person reads it, in the language of the notice. */
export function sizeOf(bytes: number, locale: AccountLocaleName): string {
  const [value, unit] =
    bytes >= 1024 * 1024
      ? [bytes / (1024 * 1024), 'MB']
      : bytes >= 1024
        ? [bytes / 1024, 'KB']
        : [bytes, 'B'];
  const digits = unit === 'B' || value >= 10 ? 0 : 1;
  const tag = locale === 'pt_BR' ? 'pt-BR' : 'en-US';
  return `${value.toLocaleString(tag, { maximumFractionDigits: digits })} ${unit}`;
}

function mailWords(
  locale: AccountLocaleName,
  mail: ReceivedMailNotice,
  environment: string,
): Words {
  const cut = mail.text.length > QUOTED_TEXT_LIMIT;
  const text = cut ? `${mail.text.slice(0, QUOTED_TEXT_LIMIT)}…` : mail.text;
  const files = mail.attachments.map((file) => `${file.name} (${sizeOf(file.size, locale)})`);
  const read = `pnpm tools inbox read ${mail.id} --environment ${environment}`;
  const reply = `pnpm tools inbox reply ${mail.id} --file <answer> --environment ${environment}`;
  const subject = mail.subject.trim();
  if (locale === 'en_US') {
    return {
      subject: `To ${mail.address}: ${subject || '(no subject)'}`,
      heading: `A message to ${mail.address}`,
      paragraphs: [
        `From: ${mail.from}`,
        `Subject: ${subject || '(none)'}`,
        ...(mail.suspicious
          ? [
              'SES marked it as spam or as carrying a virus: be careful with its links and its attachments.',
            ]
          : []),
      ],
      quote: text.trim() === '' ? '(no text)' : text,
      closing: [
        ...(files.length > 0
          ? [
              `It carries ${files.length === 1 ? 'an attachment' : `${String(files.length)} attachments`}, kept with it and not in this notice: ${files.join(', ')}.`,
            ]
          : []),
        ...(cut ? ['The text was cut here.'] : []),
        `Read it whole and save its attachments with ${read}. Answer it from ${mail.address} with ${reply}.`,
      ],
    };
  }
  return {
    subject: `Para ${mail.address}: ${subject || '(sem assunto)'}`,
    heading: `Uma mensagem para ${mail.address}`,
    paragraphs: [
      `De: ${mail.from}`,
      `Assunto: ${subject || '(nenhum)'}`,
      ...(mail.suspicious
        ? ['O SES marcou esta mensagem como spam ou com vírus: cuidado com os links e os anexos.']
        : []),
    ],
    quote: text.trim() === '' ? '(sem texto)' : text,
    closing: [
      ...(files.length > 0
        ? [
            `Ela traz ${files.length === 1 ? 'um anexo' : `${String(files.length)} anexos`}, guardados com ela e fora deste aviso: ${files.join(', ')}.`,
          ]
        : []),
      ...(cut ? ['O texto foi cortado aqui.'] : []),
      `Leia a mensagem inteira e salve os anexos com ${read}. Responda como ${mail.address} com ${reply}.`,
    ],
  };
}

function invitationWords(locale: AccountLocaleName, host: string): Words {
  return locale === 'en_US'
    ? {
        subject: 'A MemorySmith subscription is waiting for you',
        heading: 'Your subscription is ready',
        paragraphs: [
          'A subscription on MemorySmith was prepared for this e-mail. MemorySmith keeps knowledge notebooks in Markdown and serves them to AI tools.',
          `Sign in at ${host} with the Google or Microsoft account of this e-mail, and you land in it. MemorySmith asks you for no password.`,
          'The invitation holds for 7 days. If you were not expecting it, ignore this message: without that first sign-in, nothing happens.',
        ],
        action: 'Sign in',
      }
    : {
        subject: 'Uma assinatura do MemorySmith espera por você',
        heading: 'Sua assinatura está pronta',
        paragraphs: [
          'Uma assinatura no MemorySmith foi preparada para este e-mail. O MemorySmith guarda cadernos de conhecimento em Markdown e os entrega a ferramentas de IA.',
          `Entre em ${host} com a conta Google ou Microsoft deste e-mail, e você chega nela. O MemorySmith não pede senha.`,
          'O convite vale por 7 dias. Se você não esperava esta mensagem, ignore-a: sem esse primeiro acesso, nada acontece.',
        ],
        action: 'Entrar',
      };
}

function memberInvitationWords(
  locale: AccountLocaleName,
  host: string,
  input: {
    readonly inviterEmail: string;
    readonly inviterName: string | null;
    readonly notebookName: string | null;
  },
  refusal: string,
): Words {
  const who = input.inviterName
    ? `${input.inviterName} (${input.inviterEmail})`
    : input.inviterEmail;
  if (locale === 'en_US') {
    const what = input.notebookName ? `the notebook “${input.notebookName}”` : 'a notebook';
    return {
      subject: `${input.inviterName ?? input.inviterEmail} invited you to MemorySmith`,
      heading: 'A notebook is waiting for you',
      paragraphs: [
        `${who} wants to share ${what} with you on MemorySmith.`,
        'MemorySmith keeps knowledge notebooks in Markdown and serves them to AI assistants, such as Claude and ChatGPT.',
        `Sign in at ${host} with the Google or Microsoft account of this e-mail. You get a subscription of your own, of 50 MB and at no cost, and the notebook waits there for you to accept it. MemorySmith asks you for no password.`,
        'The invitation holds for 7 days, and only for this e-mail. If you were not expecting it, ignore this message: without that first sign-in, nothing happens.',
      ],
      action: 'Accept and sign in',
      aside: {
        text: 'Do not want invitations from MemorySmith?',
        label: 'Receive no other',
        href: refusal,
      },
    };
  }
  const what = input.notebookName ? `o caderno “${input.notebookName}”` : 'um caderno';
  return {
    subject: `${input.inviterName ?? input.inviterEmail} convidou você para o MemorySmith`,
    heading: 'Um caderno espera por você',
    paragraphs: [
      `${who} quer compartilhar ${what} com você no MemorySmith.`,
      'O MemorySmith guarda cadernos de conhecimento em Markdown e os entrega a assistentes de IA, como o Claude e o ChatGPT.',
      `Entre em ${host} com a conta Google ou Microsoft deste e-mail. Você ganha uma assinatura só sua, de 50 MB e sem custo, e o caderno espera lá pelo seu aceite. O MemorySmith não pede senha.`,
      'O convite vale por 7 dias, e só para este e-mail. Se você não esperava esta mensagem, ignore-a: sem esse primeiro acesso, nada acontece.',
    ],
    action: 'Aceitar e entrar',
    aside: {
      text: 'Não quer receber convites do MemorySmith?',
      label: 'Não receber mais',
      href: refusal,
    },
  };
}

function requestWords(locale: AccountLocaleName, email: string): Words {
  return locale === 'en_US'
    ? {
        subject: 'Somebody asked for a MemorySmith subscription',
        heading: 'A request for a subscription',
        paragraphs: [
          `${email} asked for a subscription of their own, after trying the free one.`,
          'Nothing is approved by this message: approve it with pnpm tools subscriptions, and their next sign-in lands in it.',
        ],
      }
    : {
        subject: 'Alguém pediu uma assinatura do MemorySmith',
        heading: 'Um pedido de assinatura',
        paragraphs: [
          `${email} pediu uma assinatura própria, depois de experimentar a gratuita.`,
          'Esta mensagem não aprova nada: aprove com pnpm tools subscriptions, e o próximo acesso da pessoa cai nela.',
        ],
      };
}

function ceilingWords(locale: AccountLocaleName, waiting: number): Words {
  return locale === 'en_US'
    ? {
        subject: 'The free places of MemorySmith are taken',
        heading: 'The free subscription is full',
        paragraphs: [
          `The ceiling of seats of the free subscription refused somebody: ${String(waiting)} ${waiting === 1 ? 'person waits' : 'people wait'} with no place.`,
          'Raise the ceiling with pnpm tools free, or let pnpm tools accounts give back the seats of who is idle. You are told at most once a day.',
        ],
      }
    : {
        subject: 'As vagas gratuitas do MemorySmith acabaram',
        heading: 'A assinatura gratuita está cheia',
        paragraphs: [
          `O teto de vagas da assinatura gratuita recusou alguém: ${String(waiting)} ${waiting === 1 ? 'pessoa espera' : 'pessoas esperam'} sem vaga.`,
          'Aumente o teto com pnpm tools free, ou deixe pnpm tools accounts devolver as vagas de quem está parado. Você recebe este aviso no máximo uma vez por dia.',
        ],
      };
}

export class MailedPlatformNotices implements PlatformNotices {
  constructor(
    private readonly transport: NoticeTransport,
    private readonly setting: NoticeSetting,
  ) {}

  async invitation(input: {
    readonly email: string;
    readonly locale: AccountLocale;
  }): Promise<void> {
    const host = new URL(this.setting.site).host;
    await this.send(input.email, input.locale.name, invitationWords(input.locale.name, host), true);
  }

  async memberInvitation(input: Parameters<PlatformNotices['memberInvitation']>[0]): Promise<void> {
    const site = new URL(this.setting.site);
    // In the fragment, which no server is sent and no log keeps.
    const refusal = new URL(`/no-invitations#${input.refusalToken}`, site).href;
    await this.send(
      input.email,
      input.locale.name,
      memberInvitationWords(input.locale.name, site.host, input, refusal),
      true,
    );
  }

  async subscriptionRequested(input: { readonly email: string }): Promise<void> {
    await this.toAdministrators((locale) => requestWords(locale, input.email));
  }

  async freePlacesTaken(input: { readonly waiting: number }): Promise<void> {
    await this.toAdministrators((locale) => ceilingWords(locale, input.waiting));
  }

  async mailReceived(input: ReceivedMailNotice): Promise<void> {
    await this.toAdministrators((locale) => mailWords(locale, input, this.setting.environment));
  }

  /** One message to each administrator, in the language of their account. */
  private async toAdministrators(words: (locale: AccountLocaleName) => Words): Promise<void> {
    for (const recipient of await this.setting.administrators()) {
      const parsed = AccountLocale.create(recipient.locale ?? '');
      const locale = (parsed.ok ? parsed.value : AccountLocale.DEFAULT).name;
      await this.send(recipient.email, locale, words(locale), false);
    }
  }

  private async send(
    to: string,
    locale: AccountLocaleName,
    words: Words,
    withDoor: boolean,
  ): Promise<void> {
    const prefix =
      this.setting.environment === 'production' ? '' : `[${this.setting.environment}] `;
    const subject = `${prefix}${words.subject}`;
    await this.transport.send({
      to,
      subject,
      html: brandedHtml({
        locale,
        subject,
        heading: words.heading,
        paragraphs: words.paragraphs,
        ...(withDoor && words.action
          ? { action: { label: words.action, href: this.setting.site } }
          : {}),
        ...(words.quote !== undefined ? { quote: words.quote } : {}),
        ...(words.closing ? { closing: words.closing } : {}),
        ...(words.aside ? { aside: words.aside } : {}),
        site: this.setting.site,
      }),
    });
  }
}

type Variables = Readonly<Record<string, string | undefined>>;

/** The edition the delivery declared; an installation that declares none is enterprise. */
export function editionOf(env: Variables): 'open' | 'enterprise' {
  return env['EDITION'] === 'open' ? 'open' : 'enterprise';
}

/**
 * The messages of the product itself, or null when the installation has no
 * way for a message to leave.
 */
export function noticesOf(
  env: Variables,
  administrators: () => Promise<readonly NoticeRecipient[]>,
): PlatformNotices | null {
  const relay = env['NOTICE_RELAY_FUNCTION']?.trim();
  const sender = env['SENDER_ADDRESS']?.trim();
  const transport = relay
    ? new RelayNoticeTransport(relay)
    : sender
      ? new SesNoticeTransport(sender)
      : null;
  if (!transport) return null;
  return new MailedPlatformNotices(transport, {
    administrators,
    environment: env['APP_ENVIRONMENT'] ?? 'production',
    site: env['SITE_ORIGIN'] ?? 'https://memorysmith.app',
  });
}
