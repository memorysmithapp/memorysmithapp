import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { refuseInvitations } from '../../shared/api/source';
import { BrandHeading } from '../../shared/components/BrandMark';
import { Button } from '../../shared/components/Button';

/**
 * Where the link at the foot of an invitation leads (#741, RN-SUB-040): the
 * address that received it asks for no other. It has no account, so the page
 * needs no session, and it acts on a click, never on opening, since a mail
 * reader opens links by itself.
 */
export function NoInvitationsPage() {
  const { t } = useTranslation();
  const [phase, setPhase] = useState<'idle' | 'sending' | 'done' | 'failed'>('idle');

  async function refuse(): Promise<void> {
    setPhase('sending');
    try {
      await refuseInvitations(window.location.hash.slice(1));
      setPhase('done');
    } catch {
      setPhase('failed');
    }
  }

  return (
    <div className="login-screen">
      <div className="login-card">
        <BrandHeading />
        <div className="login-form">
          <p className="login-hint" role={phase === 'idle' ? undefined : 'status'}>
            {t(
              phase === 'done'
                ? 'invitations.refuse.done'
                : phase === 'failed'
                  ? 'invitations.refuse.failed'
                  : 'invitations.refuse.body',
            )}
          </p>
          {phase === 'done' ? null : (
            <Button
              variant="primary"
              wide
              disabled={phase === 'sending'}
              onClick={() => void refuse()}
            >
              {t('invitations.refuse.action')}
            </Button>
          )}
        </div>
      </div>
    </div>
  );
}
