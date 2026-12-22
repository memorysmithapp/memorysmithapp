import { useEffect, useState, type ReactNode } from 'react';
import { Navigate } from 'react-router-dom';
import { Trans, useTranslation } from 'react-i18next';
import { KNOWN_ASSISTANTS, publishedHostOf } from '@memorysmithapp/contracts';
import { intlLocale } from '../../i18n/intl-locale';
import { CopyButton } from '../../shared/components/CopyButton';
import { Tabs } from '../../shared/components/Tabs';
import { useDocumentTitle } from '../../shared/components/document-title';
import {
  communityOn,
  connectorEndpoint,
  hostedClientId,
  loadedRuntimeConfig,
} from '../../shared/config/runtime-config';
import { recordWelcomeSeen } from '../../shared/api/backend';
import { useLiveSession } from '../../shared/auth/session';
import { definitionKey, screensOf } from './about-screens';

/**
 * The dashboard, unless this person has never been welcomed (#167).
 *
 * It is a redirect and not an effect on purpose: an effect would paint the
 * dashboard first and replace it, and the first thing somebody sees of a
 * product should not be a screen that flinches. Only the dashboard is guarded,
 * because an address somebody was handed is not a first arrival, and bouncing
 * it would cost them the thing they came to read.
 */
export function WelcomeGate({ children }: { children: ReactNode }) {
  const welcomed = useLiveSession((s) => s.session?.welcomeSeen ?? true);
  if (!welcomed) return <Navigate to="/about" replace />;
  return <>{children}</>;
}

/**
 * The steps of adding the connector in each client, in the words the client's
 * own screens use. Those screens move under us: they were reread in both
 * clients for 0.6.1, when the Claude entry had moved to Customize and ChatGPT
 * had renamed connectors to plugins behind a developer mode (#182).
 */
const FIVE_STEPS = ['one', 'two', 'three', 'four', 'five'] as const;

/**
 * The clients whose steps the page gives, one at a time (#216, #465, #665).
 * Gemini registers through CIMD with a document Google hosts, so its steps
 * need nothing but the address (#685).
 */
const CLIENTS = ['claude', 'chatgpt', 'gemini', 'grok', 'muse'] as const;
type Client = (typeof CLIENTS)[number];

/**
 * The clients whose way of sending a file was tried. Gemini's was not, so it
 * has no tab there rather than steps nobody followed (#685).
 */
const FILE_CLIENTS = ['claude', 'chatgpt', 'grok', 'muse'] as const;
type FileClient = (typeof FILE_CLIENTS)[number];

/**
 * Muse creates a connector from a conversation, so its first step is a prompt
 * to paste, which names the server; Muse finds the sign-in from it (#665). The
 * tool it creates the connection with takes no Client ID, so the form it opens
 * asks the person for it, and a field of its own hands it over (#666).
 */
const STEPS: Readonly<Record<Client, readonly string[]>> = {
  claude: FIVE_STEPS,
  chatgpt: FIVE_STEPS,
  gemini: FIVE_STEPS,
  grok: FIVE_STEPS,
  muse: ['one', 'two', 'three', 'four'],
};

/**
 * What sending a file through each client needs, in the order it is met
 * (#244). Grok needs no setting at all, so its one step says so (#465).
 */
const FILE_STEPS: Readonly<Record<FileClient, readonly string[]>> = {
  claude: ['one', 'two', 'three'],
  chatgpt: ['one', 'two', 'three'],
  grok: ['one'],
  muse: ['one'],
};

/**
 * What this product is, said once, to whoever just arrived (#167, RN-ACC-019).
 *
 * It opens by itself on the first sign-in of an account and never again, and
 * from then on it is the "About MemorySmith.app" entry of the user menu. The
 * flag lives on the account and not in this browser, because a person signs in
 * from more than one and being welcomed happened to them, not to a device.
 *
 * The address of the connector is the reason this surface exists at all: an
 * agent writing in the notebooks is what the product IS, and nothing else in
 * the interface ever said where to point one. It is derived from the runtime
 * configuration, so each environment publishes its own, and it is the endpoint
 * and not the host: a client pointed at the host finds no server (#180).
 */

export function AboutPage() {
  const { t, i18n } = useTranslation();
  const config = loadedRuntimeConfig();
  const connector = config ? connectorEndpoint(config) : '';
  /**
   * Muse publishes no Client ID Metadata Document, so the agent of this
   * environment publishes one for it, and its URL is the Client ID (#665).
   */
  const museClientId = config ? hostedClientId(config, 'muse-ai') : '';
  const musePrompt = config ? t('about.connector.muse.prompt', { endpoint: connector }) : '';
  const welcomed = useLiveSession((s) => s.session?.welcomeSeen ?? true);
  const markWelcomeSeen = useLiveSession((s) => s.markWelcomeSeen);
  const [client, setClient] = useState<Client>('claude');
  const [filesClient, setFilesClient] = useState<FileClient>('claude');
  /**
   * The addresses the connector's page expects of the assistant of the open
   * tab, from the list it reads itself (#708): Muse's document is the one this
   * environment's connector publishes.
   */
  const known = KNOWN_ASSISTANTS.find((assistant) => assistant.key === client);
  const connectorHost = museClientId ? new URL(museClientId).host : '';
  const knownSentTo = known
    ? new Intl.ListFormat(intlLocale(i18n.language), { type: 'disjunction' }).format(known.sentTo)
    : '';
  /** The host the parts of a file go to, which a client may ask to allow (#241). */
  const uploadsHost = config?.uploadsOrigin ? new URL(config.uploadsOrigin).host : '';

  useDocumentTitle(t('about.title'), null);

  /**
   * Seeing it is what records it, and only the first time: opening this page
   * from the user menu, when the account already carries the date, writes
   * nothing. The screen is already drawn, so a failure to record changes
   * nothing on it — it only means the surface opens once more.
   */
  useEffect(() => {
    if (welcomed) return;
    markWelcomeSeen();
    void recordWelcomeSeen().catch(() => undefined);
  }, [welcomed, markWelcomeSeen]);

  return (
    <article className="about">
      {/* A reading column, the sections set apart by a hairline (#216). */}
      <header className="about-hero">
        {/* "About", and under it the symbol and the name as the header spells
            it, its .app in Laranja sinal, centred (#422). */}
        <h1>
          <Trans
            i18nKey="about.heading"
            components={{
              brand: <AboutBrand />,
              suffix: <span className="brand-suffix" />,
            }}
          />
        </h1>
        <p className="about-lead">{t('about.lead')}</p>
      </header>

      <section className="about-section">
        <h2>{t('about.what.heading')}</h2>
        <p>{t('about.what.body')}</p>
        <p>{t('about.what.guidance')}</p>
      </section>

      {/* The two levers over an assistant (#587): the Work session MemorySmith
          holds (#577), and the agent profile the person writes (#586). */}
      <section className="about-section">
        <h2>{t('about.levers.heading')}</h2>
        <p>{t('about.levers.body')}</p>
        {(['sessions', 'closing', 'profiles'] as const).map((part) => (
          <p key={part}>
            <Trans i18nKey={`about.levers.${part}`} components={{ b: <strong /> }} />
          </p>
        ))}
        <p className="about-note">{t('about.levers.taught')}</p>
      </section>

      <section className="about-section">
        <h2>{t('about.interface.heading')}</h2>
        <p>{t('about.interface.body')}</p>
        {/* Term and definition in one card, a row each: the term is what the
            eye scans for, so it carries the weight and the definition none. */}
        <dl className="about-list">
          {screensOf(communityOn()).map((key) => (
            <div key={key}>
              <dt>{t(`about.interface.${key}.term`)}</dt>
              <dd>{t(definitionKey(key, communityOn()))}</dd>
            </div>
          ))}
        </dl>
      </section>

      <section className="about-section">
        <h2>{t('about.connector.heading')}</h2>
        <p>{t('about.connector.body')}</p>

        {/* The address, as a block of code of the reading surface with the
            verb inside it. Nothing here asks the person to read it. */}
        <div className="about-connector">
          <code>{connector}</code>
          <CopyButton text={() => connector} disabled={!connector} />
        </div>

        {/* One client at a time: the steps of the other are a tab away. */}
        <Tabs
          id="about-clients"
          label={t('about.connector.heading')}
          className="about-clients"
          tabs={CLIENTS.map((key) => ({ key, label: t(`about.connector.${key}.heading`) }))}
          active={client}
          onSelect={setClient}
        />
        <div
          className="about-client-panel"
          id="about-clients-panel"
          role="tabpanel"
          aria-labelledby={`about-clients-tab-${client}`}
        >
          {/* The prompt the first step pastes, at the width of the page: it is
              read line by line before it is sent (#665). */}
          {client === 'muse' ? (
            <>
              <div className="about-prompt">
                <pre>{musePrompt}</pre>
                <CopyButton text={() => musePrompt} disabled={!musePrompt} />
              </div>
              {/* Muse's connection form asks the person for it, whatever the
                  prompt says (#666). */}
              <div className="about-client-id">
                <span>{t('about.connector.muse.clientId')}</span>
                <code>{museClientId}</code>
                <CopyButton text={() => museClientId} disabled={!museClientId} />
              </div>
            </>
          ) : null}
          <ol className="about-steps">
            {STEPS[client].map((step, index) => (
              <li key={step}>
                <span className="about-step-number" aria-hidden="true">
                  {index + 1}
                </span>
                <div className="about-step-body">
                  <Trans
                    i18nKey={`about.connector.${client}.${step}`}
                    components={{ b: <strong /> }}
                  />
                </div>
              </li>
            ))}
          </ol>
          {known ? (
            <p className="about-note">
              <Trans
                i18nKey="about.connector.known"
                values={{
                  name: known.name,
                  publishedAt: publishedHostOf(known, connectorHost),
                  sentTo: knownSentTo,
                }}
                components={{ b: <strong /> }}
              />
            </p>
          ) : null}
        </div>
        <p className="about-note">{t('about.connector.sameAccount')}</p>
      </section>

      {/* What the test of #240 found out the hard way: a client decides, by
          settings nobody announces, whether a file can travel at all (#244). */}
      <section className="about-section">
        <h2>{t('about.files.heading')}</h2>
        <p>{t('about.files.body')}</p>
        <p>{t('about.files.back')}</p>
        {uploadsHost ? (
          // Drawn as the connector's address is, and named apart from it: the
          // page states two addresses, and each is found by what it is.
          <div className="about-uploads">
            <code>{uploadsHost}</code>
            <CopyButton text={() => uploadsHost} />
          </div>
        ) : null}
        <Tabs
          id="about-files"
          label={t('about.files.heading')}
          className="about-clients"
          tabs={FILE_CLIENTS.map((key) => ({ key, label: t(`about.connector.${key}.heading`) }))}
          active={filesClient}
          onSelect={setFilesClient}
        />
        <ol
          className="about-steps"
          id="about-files-panel"
          role="tabpanel"
          aria-labelledby={`about-files-tab-${filesClient}`}
        >
          {FILE_STEPS[filesClient].map((step, index) => (
            <li key={step}>
              <span className="about-step-number" aria-hidden="true">
                {index + 1}
              </span>
              <div className="about-step-body">
                <Trans
                  i18nKey={`about.files.${filesClient}.${step}`}
                  components={{ b: <strong /> }}
                />
              </div>
            </li>
          ))}
        </ol>
        <p className="about-note">
          <Trans i18nKey="about.files.editor" components={{ b: <strong /> }} />
        </p>
        {/* One line for every assistant, naming none (#471, #466): what the
            product guarantees, and how a person checks it. */}
        <p className="about-note">{t('about.files.check')}</p>
      </section>

      <section className="about-section">
        <h2>{t('about.agent.heading')}</h2>
        <p>{t('about.agent.body')}</p>
        <ul className="about-asks">
          {(['one', 'two', 'three', 'four'] as const).map((ask) => (
            <li key={ask}>{t(`about.agent.${ask}`)}</li>
          ))}
        </ul>
        <p>{t('about.agent.skills')}</p>
      </section>

      {/* Installed from the browser whose session it keeps (#526): a shortcut
          made from another browser opens there, signed out. */}
      <section className="about-section">
        <h2>{t('about.install.heading')}</h2>
        <p>{t('about.install.body')}</p>
        <ul className="about-asks">
          {(['android', 'iphone'] as const).map((device) => (
            <li key={device}>{t(`about.install.${device}`)}</li>
          ))}
        </ul>
        <p className="about-note">{t('about.install.session')}</p>
      </section>

      <footer className="about-footer">
        <span className="about-version">
          {t('app.version', { version: config?.version ?? '' })}
        </span>
      </footer>
    </article>
  );
}

/** The symbol and the wordmark of the heading of About, on a line of their own (#422). */
function AboutBrand({ children }: { children?: ReactNode }) {
  return (
    <span className="about-brand">
      <img className="about-symbol symbol-light" src="/symbol.svg" alt="" />
      <img className="about-symbol symbol-dark" src="/symbol-dark.svg" alt="" />
      <span>{children}</span>
    </span>
  );
}
