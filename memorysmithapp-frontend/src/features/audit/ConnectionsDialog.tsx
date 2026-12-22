import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import type { ConnectionDto } from '@memorysmithapp/contracts';
import { intlLocale } from '../../i18n/intl-locale';
import { disconnectConnection, listConnections } from '../../shared/api/source';
import { queryKeys } from '../../shared/api/query-keys';
import { Button } from '../../shared/components/Button';
import { Modal } from '../../shared/components/Modal';

/**
 * The assistants connected to the person's account, from the Audit page where
 * what each one did is read (#695). Each one is disconnected here, after a
 * question: from then on it reaches nothing, and the Audit page says so and
 * shows what it tried after.
 */
export function ConnectionsDialog({ open, onClose }: { open: boolean; onClose: () => void }) {
  const { t, i18n } = useTranslation();
  const client = useQueryClient();
  const connections = useQuery({
    queryKey: queryKeys.connections(),
    queryFn: listConnections,
    enabled: open,
  });
  const [asking, setAsking] = useState<ConnectionDto | null>(null);
  const disconnect = useMutation({
    mutationFn: (connection: ConnectionDto) => disconnectConnection(connection.connectionId),
    onSuccess: async () => {
      setAsking(null);
      await Promise.all([
        client.invalidateQueries({ queryKey: queryKeys.connections() }),
        client.invalidateQueries({ queryKey: ['audit-timeline'] }),
      ]);
    },
  });
  const when = new Intl.DateTimeFormat(intlLocale(i18n.language), {
    dateStyle: 'short',
    timeStyle: 'short',
  });
  const close = () => {
    setAsking(null);
    disconnect.reset();
    onClose();
  };

  if (asking) {
    return (
      <Modal
        open={open}
        title={t('connections.confirmTitle', { name: asking.clientName })}
        onClose={() => setAsking(null)}
        actions={
          <>
            <Button variant="quiet" onClick={() => setAsking(null)}>
              {t('connections.keep')}
            </Button>
            <Button
              variant="danger"
              disabled={disconnect.isPending}
              onClick={() => disconnect.mutate(asking)}
            >
              {t('connections.disconnect')}
            </Button>
          </>
        }
      >
        <p>{t('connections.confirm', { name: asking.clientName })}</p>
        {disconnect.isError ? (
          <p className="status" role="alert">
            {t('connections.failed')}
          </p>
        ) : null}
      </Modal>
    );
  }

  return (
    <Modal
      open={open}
      title={t('connections.title')}
      onClose={close}
      className="connections-dialog"
    >
      <p className="hint">{t('connections.intro')}</p>
      {connections.isPending ? (
        <p className="status">{t('connections.loading')}</p>
      ) : connections.isError ? (
        <p className="status" role="alert">
          {t('connections.failed')}
        </p>
      ) : connections.data.length === 0 ? (
        <p className="hint">{t('connections.none')}</p>
      ) : (
        <ul className="connections-list" aria-label={t('connections.title')}>
          {connections.data.map((connection) => (
            <li key={connection.connectionId} className="connections-item">
              <div className="connections-item-text">
                <strong>{connection.clientName}</strong>
                <span className="hint">
                  {t('connections.connectedAt', {
                    date: when.format(new Date(connection.connectedAt)),
                  })}
                  {' · '}
                  {t('connections.lastUsedAt', {
                    date: when.format(new Date(connection.lastUsedAt)),
                  })}
                </span>
                {/* Allowed at addresses no assistant MemorySmith knows has
                    (#708, RN-AGT-090): the person typed the word for it. */}
                {connection.unexpectedAddresses ? (
                  <span className="connections-unexpected">
                    {t('connections.unexpected', connection.unexpectedAddresses)}
                  </span>
                ) : null}
              </div>
              <Button variant="quiet" onClick={() => setAsking(connection)}>
                {t('connections.disconnect')}
              </Button>
            </li>
          ))}
        </ul>
      )}
    </Modal>
  );
}
