import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { authConfig, useLiveSession } from '../../shared/auth/session';
import { signOut as endHostedSession } from '../../shared/auth/oauth';
import { requestSubscription } from '../../shared/api/backend';
import { messageKeyOf } from '../../shared/api/error-mapper';
import { Button } from '../../shared/components/Button';
import { BrandHeading } from '../../shared/components/BrandMark';
import { markSignedOut } from '../auth/LoginPage';

/**
 * An account of the open edition that reaches no subscription (#705): the
 * free places were taken, or there is no free subscription to land in. The
 * person is signed in, so instead of signing them out with a reason, as the
 * enterprise edition does, the screen lets them ask for a subscription of
 * their own, which tells the platform administrator.
 */
export function NoSubscriptionPage() {
  const { t } = useTranslation();
  const placesTaken = useLiveSession((s) => s.session?.freePlacesTaken ?? false);
  const [phase, setPhase] = useState<'idle' | 'asking' | 'sent'>('idle');
  const [failure, setFailure] = useState<string | null>(null);

  async function ask() {
    setPhase('asking');
    setFailure(null);
    try {
      await requestSubscription();
      setPhase('sent');
    } catch (error) {
      setFailure(t(messageKeyOf(error)));
      setPhase('idle');
    }
  }

  function leave() {
    markSignedOut();
    endHostedSession(authConfig());
  }

  return (
    <div className="login-screen">
      <div className="login-card">
        <BrandHeading />
        <div className="login-form">
          <p className="login-hint">
            {phase === 'sent'
              ? t('free.none.sent')
              : placesTaken
                ? t('free.none.placesTaken')
                : t('free.none.body')}
          </p>
          {failure ? (
            <p className="login-hint free-notice-failure" role="alert">
              {failure}
            </p>
          ) : null}
          {phase === 'sent' ? null : (
            <Button variant="primary" wide onClick={() => void ask()} disabled={phase === 'asking'}>
              {phase === 'asking' ? t('free.ask.sending') : t('free.ask.action')}
            </Button>
          )}
          <Button wide onClick={leave}>
            {t('auth.signOut')}
          </Button>
        </div>
      </div>
    </div>
  );
}
