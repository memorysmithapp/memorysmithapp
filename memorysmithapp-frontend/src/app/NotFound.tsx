import type { ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { communityOn } from '../shared/config/runtime-config';
import { useLiveSession } from '../shared/auth/session';

/**
 * Anything under a notebook that no route names, an address saved before 0.6.0
 * included. It is not redirected: resolving it would mean reading a name out
 * of an address, which is the tolerance the address gave up (RN-DSC-045).
 */
export function NotFound() {
  const { t } = useTranslation();
  return <p className="status">{t('common.notFound')}</p>;
}

/**
 * A page of the community, on an installation that serves it. One that turns
 * it off answers its addresses as no page, the way its API answers them, and
 * never loads the page's code. The routes stay declared because the router is
 * built before the configuration is read.
 */
export function CommunityOnly({ children }: { children: ReactNode }) {
  return communityOn() ? <>{children}</> : <NotFound />;
}

/**
 * A page of the members of the enterprise subscription (#707), to a session
 * of a member's storage. Any other session answers its address as no page,
 * the way the API answers it (INV-09), and never loads the page's code.
 */
export function EnterpriseOnly({ children }: { children: ReactNode }) {
  const inEnterprise = useLiveSession((s) => s.session?.inEnterprise ?? false);
  return inEnterprise ? <>{children}</> : <NotFound />;
}

/** A page of the open edition alone, as whom the person invited (#741). */
export function OpenOnly({ children }: { children: ReactNode }) {
  const open = useLiveSession((s) => s.session?.edition === 'open');
  return open ? <>{children}</> : <NotFound />;
}

/**
 * A page that threw, in place of the page and inside the frame, so the menu
 * and the way back stay where they were (#694).
 */
export function RouteError() {
  const { t } = useTranslation();
  return (
    <p className="status" role="alert">
      {t('errors.unexpected')}
    </p>
  );
}
