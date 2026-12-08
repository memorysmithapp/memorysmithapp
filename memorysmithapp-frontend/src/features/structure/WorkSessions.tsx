import { useQuery } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import type { WorkIntentDto, WorkSessionDto, WorkStepDto } from '@memorysmithapp/contracts';
import { intlLocale } from '../../i18n/intl-locale';
import { getNotebookWorkSessions } from '../../shared/api/source';
import { useLiveInterval } from '../../shared/api/live';
import { queryKeys } from '../../shared/api/query-keys';
import { useLiveSession } from '../../shared/auth/session';
import { ListPager, useListPage } from '../../shared/components/ListPager';
import { RowsSkeleton } from '../../shared/components/skeletons';
import { intentsOf, profileOf, sessionState, skillOfKind, stepCount } from './work-sessions';

/**
 * The Work sessions that touched a notebook, a tab of its overview (#577,
 * RN-KNW-103): the agent and the person, each intent with its steps done and
 * pending and the operations it ran, and how the session ended. It is shown
 * to whoever reads the notebook, as its history is.
 */
export function NotebookWorkSessions({
  notebookId,
  pageSize,
}: {
  notebookId: string;
  pageSize: number;
}) {
  const { t } = useTranslation();
  const listed = useQuery({
    queryKey: queryKeys.notebookWorkSessions(notebookId),
    queryFn: () => getNotebookWorkSessions(notebookId),
    refetchInterval: useLiveInterval(),
  });
  if (listed.isPending) return <RowsSkeleton />;
  if (listed.isError) return <p className="status">{t('workSessions.failed')}</p>;
  if (listed.data.sessions.length === 0) {
    return <p className="hint">{t('workSessions.none')}</p>;
  }
  return (
    <SessionList sessions={listed.data.sessions} notebookId={notebookId} pageSize={pageSize} />
  );
}

function SessionList({
  sessions,
  notebookId,
  pageSize,
}: {
  sessions: readonly WorkSessionDto[];
  notebookId: string;
  pageSize: number;
}) {
  const { rows, page, pages, setPage } = useListPage(sessions, pageSize);
  return (
    <>
      <ul className="row-card work-sessions">
        {rows.map((session) => (
          <li key={session.sessionId}>
            <SessionRow session={session} notebookId={notebookId} />
          </li>
        ))}
      </ul>
      <ListPager
        page={page}
        pages={pages}
        total={sessions.length}
        size={pageSize}
        onPage={setPage}
      />
    </>
  );
}

function SessionRow({ session, notebookId }: { session: WorkSessionDto; notebookId: string }) {
  const { t, i18n } = useTranslation();
  const me = useLiveSession((s) => s.session?.userId ?? '');
  const when = new Intl.DateTimeFormat(intlLocale(i18n.language), {
    dateStyle: 'medium',
    timeStyle: 'short',
  });
  const state = sessionState(session);
  // Only the intents of this notebook, and the profile all of them worked as (#586, #588).
  const intents = intentsOf(session, notebookId);
  const steps = stepCount(intents);
  const profile = profileOf(intents);
  const person = session.userId === me ? t('noteAuthor.you') : t('noteAuthor.person');
  return (
    <article className="work-session" aria-label={t('workSessions.label')}>
      <header className="work-session-head">
        <span className={`chip work-session-state is-${state}`}>
          {t(`workSessions.state.${state}`)}
        </span>
        <span className="work-session-who">
          {profile
            ? t('workSessions.whoAs', { agent: session.agent.clientName, profile, person })
            : t('workSessions.who', { agent: session.agent.clientName, person })}
        </span>
        <time dateTime={session.startedAt} className="work-session-when">
          {when.format(new Date(session.startedAt))}
        </time>
        <span className="work-session-steps">
          {t('workSessions.steps', { done: steps.done, count: steps.of })}
        </span>
      </header>
      {session.summary ? <p className="work-session-summary">{session.summary}</p> : null}
      <ol className="work-session-intents">
        {intents.map((intent, index) => (
          <IntentItem key={`${intent.kind}-${index}`} intent={intent} />
        ))}
      </ol>
    </article>
  );
}

function IntentItem({ intent }: { intent: WorkIntentDto }) {
  const { t } = useTranslation();
  return (
    <li className="work-session-intent">
      <p className="work-session-intent-head">
        <strong>{t(`workSessions.kind.${intent.kind}`)}</strong>
        {intent.profile ? (
          <span className="chip work-session-profile">
            {t('workSessions.asProfile', { profile: intent.profile })}
          </span>
        ) : null}
        <span>{intent.description}</span>
      </p>
      <ul className="work-session-checklist">
        {intent.steps.map((step) => (
          <li key={step.id} className={step.done ? 'is-done' : 'is-pending'}>
            <span aria-hidden="true">{step.done ? '✓' : '○'}</span>{' '}
            <span className="visually-hidden">
              {t(step.done ? 'workSessions.stepDone' : 'workSessions.stepPending')}
            </span>
            {stepLabel(step, intent, t)}
          </li>
        ))}
      </ul>
      <p className="work-session-ran">
        {intent.ran.length > 0
          ? t('workSessions.ran', { operations: intent.ran.join(', ') })
          : t('workSessions.ranNothing')}
      </p>
    </li>
  );
}

/** A step in the language of the interface, from what it is and its kind. */
function stepLabel(
  step: WorkStepDto,
  intent: WorkIntentDto,
  t: ReturnType<typeof useTranslation>['t'],
): string {
  if (step.id === 'read-skill') {
    return t('workSessions.step.read-skill', { skill: skillOfKind(intent.kind) ?? '' });
  }
  if (step.id === 'read-profile') {
    return t('workSessions.step.read-profile', { profile: intent.profile ?? '' });
  }
  if (step.id === 'write') return t(`workSessions.write.${intent.kind}`);
  return t(`workSessions.step.${step.id}`, step.does);
}
