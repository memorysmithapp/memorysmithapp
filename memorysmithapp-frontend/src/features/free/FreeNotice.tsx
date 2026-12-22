import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useLiveSession } from '../../shared/auth/session';
import { requestSubscription } from '../../shared/api/backend';
import { messageKeyOf } from '../../shared/api/error-mapper';
import { freeLimitReached, limitLiftsAt, useFreeLimit } from '../../shared/api/free-limit';
import { Button } from '../../shared/components/Button';

/**
 * The strip of the free subscription (#705), under the menu of the product on
 * every page of the frame. Calm and short: what this space is, that it keeps
 * nothing of the person's, and the one thing they can do about it, which is to
 * ask for a subscription of their own. Once asked, it says so and the action
 * goes; past the daily limit, it says when the limit lifts.
 */
export function FreeNotice() {
  const { t, i18n } = useTranslation();
  const session = useLiveSession((s) => s.session);
  const load = useLiveSession((s) => s.load);
  const reachedOn = useFreeLimit((s) => s.reachedOn);
  const [asking, setAsking] = useState(false);
  const [failure, setFailure] = useState<string | null>(null);

  if (!session?.inFree) return null;
  const limited = freeLimitReached(reachedOn);

  async function ask() {
    setAsking(true);
    setFailure(null);
    try {
      await requestSubscription();
      // The request is a link of the person's own now, waiting beside the free
      // one; the session says so, and the strip with it.
      await load();
    } catch (error) {
      setFailure(t(messageKeyOf(error)));
    } finally {
      setAsking(false);
    }
  }

  const lifts = new Intl.DateTimeFormat(i18n.language.replace('_', '-'), {
    dateStyle: 'medium',
    timeStyle: 'short',
  }).format(limitLiftsAt());

  return (
    <section className="free-notice" aria-label={t('free.notice.label')} role="region">
      <div className="free-notice-text">
        <strong>{limited ? t('free.notice.limitTitle') : t('free.notice.title')}</strong>
        <span>
          {limited
            ? t('free.notice.limitBody', { when: lifts })
            : session.requested
              ? t('free.notice.requested')
              : t('free.notice.body')}
        </span>
        {failure ? (
          <span className="free-notice-failure" role="alert">
            {failure}
          </span>
        ) : null}
      </div>
      {session.requested ? null : (
        <Button variant="primary" small onClick={() => void ask()} disabled={asking}>
          {asking ? t('free.ask.sending') : t('free.ask.action')}
        </Button>
      )}
    </section>
  );
}
