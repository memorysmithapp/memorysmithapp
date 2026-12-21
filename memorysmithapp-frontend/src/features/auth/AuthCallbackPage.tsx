// Where the identity provider comes back to. It exchanges the code once and
// then gets out of the way.

import { useEffect, useRef, useState } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import {
  callbackFailure,
  completeSignIn,
  SignInFailed,
  type SignInFailure,
} from '../../shared/auth/oauth';
import { clearHandover, clearSignedOut } from './LoginPage';
import { authConfig, useLiveSession } from '../../shared/auth/session';
import { reportSignInFailure } from '../../shared/auth/sign-in-report';
import { loadedRuntimeConfig } from '../../shared/config/runtime-config';
import { BrandHeading } from '../../shared/components/BrandMark';
import { Button } from '../../shared/components/Button';

export function AuthCallbackPage() {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const [params] = useSearchParams();
  const load = useLiveSession((state) => state.load);
  const [failure, setFailure] = useState<SignInFailure | null>(null);
  const exchanged = useRef(false);

  useEffect(() => {
    // StrictMode mounts twice in development, and an authorization code is
    // single use: exchanging it twice fails the second time.
    if (exchanged.current) return;
    exchanged.current = true;

    const code = params.get('code');
    const error = params.get('error');
    const description = params.get('error_description');
    // A failure at the provider leaves no trace anywhere else, so the core is
    // told, without waiting and without changing what the person sees (#735).
    const tell = (failure: SignInFailure): void =>
      reportSignInFailure(loadedRuntimeConfig()?.apiOrigin, failure.kind, error, description);
    const refused = callbackFailure(error, description);
    if (refused) {
      tell(refused);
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
        await load();
        void navigate('/', { replace: true });
      })
      .catch((reason: unknown) => {
        const failed: SignInFailure =
          reason instanceof SignInFailed
            ? reason.failure
            : {
                kind: 'provider',
                message: reason instanceof Error ? reason.message : String(reason),
              };
        tell(failed);
        setFailure(failed);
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
        <p className="login-note">{failure ? textOf(failure) : t('auth.completing')}</p>
        {failure ? (
          <Button variant="primary" onClick={() => void navigate('/login')}>
            {t('auth.tryAgain')}
          </Button>
        ) : null}
      </div>
    </div>
  );
}
