// Where the identity provider comes back to. It exchanges the code once and
// then gets out of the way.

import { useEffect, useRef, useState } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import {
  beginSignIn,
  callbackFailure,
  clearRetry,
  completeSignIn,
  SignInFailed,
  takeRetry,
  type SignInFailure,
} from '../../shared/auth/oauth';
import { clearHandover, clearSignedOut } from './LoginPage';
import { authConfig, useLiveSession } from '../../shared/auth/session';
import { BrandHeading } from '../../shared/components/BrandMark';
import { Button } from '../../shared/components/Button';

/**
 * How long a sign-in the provider failed waits before it starts again (#733):
 * long enough for the person to read why the screen is moving, and for the
 * provider to settle, when the failure was its own state catching up.
 */
const RETRY_AFTER_MS = 2000;

export function AuthCallbackPage() {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const [params] = useSearchParams();
  const load = useLiveSession((state) => state.load);
  const [failure, setFailure] = useState<SignInFailure | null>(null);
  const [retrying, setRetrying] = useState(false);
  const exchanged = useRef(false);

  useEffect(() => {
    // StrictMode mounts twice in development, and an authorization code is
    // single use: exchanging it twice fails the second time.
    if (exchanged.current) return;
    exchanged.current = true;

    const code = params.get('code');
    const refused = callbackFailure(params.get('error'), params.get('error_description'));
    // A provider that failed, rather than refused, usually passes on a new
    // attempt: it starts again on its own, once (#733).
    if (refused?.kind === 'unavailable' && takeRetry()) {
      setRetrying(true);
      window.setTimeout(() => void beginSignIn(authConfig()), RETRY_AFTER_MS);
      return;
    }
    if (refused) {
      setFailure(refused);
      return;
    }
    if (!code) {
      void navigate('/login', { replace: true });
      return;
    }

    completeSignIn(authConfig(), code)
      .then(async () => {
        // The handover worked, so the loop guard has nothing left to guard,
        // and a sign-out the person made before is over (#562).
        clearHandover();
        clearSignedOut();
        clearRetry();
        await load();
        void navigate('/', { replace: true });
      })
      .catch((reason: unknown) => {
        setFailure(
          reason instanceof SignInFailed
            ? reason.failure
            : {
                kind: 'provider',
                message: reason instanceof Error ? reason.message : String(reason),
              },
        );
      });
  }, [load, navigate, params]);

  // The failures the product knows read in the person's language (#730).
  const textOf = (shown: SignInFailure): string => {
    switch (shown.kind) {
      case 'declined':
        return t('auth.declined');
      case 'notStarted':
        return t('auth.notStarted');
      case 'codeRefused':
        return t('auth.codeRefused');
      case 'unavailable':
        return t('auth.unavailable');
      case 'provider':
        return shown.message;
    }
  };

  return (
    <div className="login-screen">
      <div className="login-card">
        <BrandHeading />
        <p className="login-note">
          {failure ? textOf(failure) : retrying ? t('auth.retrying') : t('auth.completing')}
        </p>
        {failure ? (
          <Button variant="primary" onClick={() => void navigate('/login')}>
            {t('auth.tryAgain')}
          </Button>
        ) : null}
      </div>
    </div>
  );
}
