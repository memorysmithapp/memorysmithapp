import { useState, type ReactNode } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import type { NotebookTableDto } from '@memorysmithapp/contracts';
import { ApiError, messageKeyOf } from '../../shared/api/error-mapper';
import { getNotebookFiles, importTableRows } from '../../shared/api/source';
import { queryKeys } from '../../shared/api/query-keys';
import { FileDrop } from '../../shared/components/FileDrop';
import { Modal } from '../../shared/components/Modal';
import { Button } from '../../shared/components/Button';
import { intlLocale } from '../../i18n/intl-locale';
import { AttachRefusal, type AttachPhase } from '../note/attach';
import { ATTACH_PORTS } from '../note/attach-ports';
import {
  checkImport,
  IMPORT_ACCEPT,
  ImportFileRefusal,
  keepForImport,
  runImport,
  type ImportCheck,
  type ImportPorts,
} from './import-rows';

type Mode = 'insert' | 'upsert';

type State =
  | { step: 'pick' }
  | { step: 'sending'; now: AttachPhase }
  | { step: 'checking'; kept: string }
  | { step: 'checked'; kept: string; check: ImportCheck }
  | { step: 'importing'; kept: string; check: ImportCheck }
  | { step: 'done'; inserted: number; updated: number }
  /** `kept` when the file is already in the notebook, and can be checked again. */
  | { step: 'failed'; message: string; kept: string | null };

/**
 * The import of rows from a file into a table, from the Tables page (#615): a
 * CSV, a TSV, an Excel workbook, a JSON or an XML file, chosen, dragged or
 * pasted. It is kept in the notebook, checked against the table — how many
 * rows go in and how many change, or the line that does not fit — and only
 * then, on the person's yes, imported, all or nothing.
 */
export function ImportRows({
  notebookId,
  table,
  onClose,
}: {
  notebookId: string;
  table: NotebookTableDto;
  onClose: () => void;
}) {
  const { t, i18n } = useTranslation();
  const locale = intlLocale(i18n.language);
  const client = useQueryClient();
  const keyed = table.key !== null && table.key.length > 0;
  const [mode, setMode] = useState<Mode>('insert');
  const [state, setState] = useState<State>({ step: 'pick' });

  const ports: ImportPorts = {
    attach: ATTACH_PORTS,
    fileNames: async () => (await getNotebookFiles(notebookId)).map((file) => file.name),
    importRows: (body) => importTableRows(notebookId, body),
  };

  const messageOf = (error: unknown): string =>
    error instanceof ImportFileRefusal
      ? t(`tables.import.refusal.${error.reason}`)
      : error instanceof AttachRefusal
        ? t(`editor.attachRefusal.${error.reason}`)
        : error instanceof ApiError && error.code !== 'INTERNAL'
          ? error.message
          : t(messageKeyOf(error));

  async function check(kept: string, as: Mode): Promise<void> {
    setState({ step: 'checking', kept });
    try {
      const answer = await checkImport(ports, { file: kept, table: table.name, mode: as });
      setState({ step: 'checked', kept, check: answer });
    } catch (error) {
      setState({ step: 'failed', message: messageOf(error), kept });
    }
  }

  async function send(file: File): Promise<void> {
    setState({ step: 'sending', now: { phase: 'hashing', read: 0, total: file.size } });
    let kept: string;
    try {
      kept = (
        await keepForImport(
          ports,
          { notebookId, file, purpose: t('tables.import.purpose', { table: table.name }) },
          (now) => setState({ step: 'sending', now }),
        )
      ).name;
    } catch (error) {
      setState({ step: 'failed', message: messageOf(error), kept: null });
      return;
    } finally {
      void client.invalidateQueries({ queryKey: queryKeys.notebookFiles(notebookId) });
      void client.invalidateQueries({ queryKey: queryKeys.subscriptionUsage() });
    }
    await check(kept, mode);
  }

  async function confirm(kept: string, checked: ImportCheck): Promise<void> {
    setState({ step: 'importing', kept, check: checked });
    try {
      const done = await runImport(ports, { file: kept, table: table.name, mode });
      setState({ step: 'done', ...done });
    } catch (error) {
      setState({ step: 'failed', message: messageOf(error), kept });
    } finally {
      void client.invalidateQueries({ queryKey: queryKeys.notebookTables(notebookId) });
      void client.invalidateQueries({ queryKey: ['table-rows', notebookId, table.name] });
    }
  }

  const number = (value: number) => new Intl.NumberFormat(locale).format(value);
  const percent = (part: number, total: number) =>
    new Intl.NumberFormat(locale, { style: 'percent' }).format(total > 0 ? part / total : 0);
  const kept = 'kept' in state ? state.kept : null;
  const busy = state.step === 'sending' || state.step === 'checking' || state.step === 'importing';

  const modeChoice = keyed ? (
    <fieldset className="import-rows-mode" disabled={busy}>
      <legend>{t('tables.import.modeLabel')}</legend>
      {(['insert', 'upsert'] as const).map((each) => (
        <label key={each}>
          <input
            type="radio"
            name="import-mode"
            value={each}
            checked={mode === each}
            onChange={() => {
              setMode(each);
              // A file already kept is checked again under the new choice.
              if (kept && (state.step === 'checked' || state.step === 'failed'))
                void check(kept, each);
            }}
          />{' '}
          {t(`tables.import.mode.${each}`)}
        </label>
      ))}
    </fieldset>
  ) : null;

  let body: ReactNode;
  let actions: ReactNode = null;
  switch (state.step) {
    case 'pick':
      body = (
        <>
          <p className="import-rows-lead">{t('tables.import.lead', { table: table.name })}</p>
          {modeChoice}
          <FileDrop accept={IMPORT_ACCEPT} onFile={(file) => void send(file)} />
          <p className="import-rows-note">{t('tables.import.formats')}</p>
        </>
      );
      break;
    case 'sending':
      body = (
        <p className="import-rows-status" role="status">
          {state.now.phase === 'hashing'
            ? t('tables.import.preparing', { percent: percent(state.now.read, state.now.total) })
            : state.now.phase === 'finishing'
              ? t('editor.attachFinishing')
              : t('editor.attachSending', {
                  sent: Math.min(state.now.sent + 1, state.now.total),
                  total: state.now.total,
                })}
        </p>
      );
      break;
    case 'checking':
      body = (
        <p className="import-rows-status" role="status">
          {t('tables.import.checking')}
        </p>
      );
      break;
    case 'checked':
    case 'importing': {
      const { check: checked } = state;
      body = (
        <>
          {modeChoice}
          <p className="import-rows-verdict" role="status">
            {t('tables.import.checked', {
              count: checked.rows,
              rows: number(checked.rows),
              inserting: number(checked.inserting),
              updating: number(checked.updating),
            })}
          </p>
          <p className="import-rows-note">
            {t('tables.import.source', { file: state.kept, sheet: checked.sheet })}
          </p>
          {state.step === 'importing' ? (
            <p className="import-rows-status" role="status">
              {t('tables.import.importing', { count: checked.rows, rows: number(checked.rows) })}
            </p>
          ) : null}
        </>
      );
      const keptName = state.kept;
      actions = (
        <>
          <Button variant="quiet" disabled={busy} onClick={onClose}>
            {t('common.cancel')}
          </Button>
          <Button
            variant="primary"
            disabled={busy || checked.rows === 0}
            onClick={() => void confirm(keptName, checked)}
          >
            {t('tables.import.confirm', { count: checked.rows, rows: number(checked.rows) })}
          </Button>
        </>
      );
      break;
    }
    case 'done':
      body = (
        <p className="import-rows-verdict is-done" role="status">
          {t('tables.import.done', {
            inserted: number(state.inserted),
            updated: number(state.updated),
          })}
        </p>
      );
      actions = (
        <Button variant="primary" onClick={onClose}>
          {t('common.close')}
        </Button>
      );
      break;
    case 'failed': {
      const again = state.kept;
      body = (
        <>
          {again ? modeChoice : null}
          <p className="import-rows-status is-failure" role="alert">
            {t('tables.import.failed')} {state.message}
          </p>
          <p className="import-rows-note">{t('tables.import.unchanged')}</p>
        </>
      );
      actions = (
        <>
          <Button variant="quiet" onClick={() => setState({ step: 'pick' })}>
            {t('tables.import.pickAgain')}
          </Button>
          {again ? (
            <Button variant="primary" onClick={() => void check(again, mode)}>
              {t('tables.import.checkAgain')}
            </Button>
          ) : null}
        </>
      );
      break;
    }
  }

  return (
    <Modal
      open
      title={t('tables.import.title')}
      subtitle={table.name}
      className="import-rows-dialog"
      onClose={() => {
        if (!busy) onClose();
      }}
      actions={actions}
    >
      {body}
    </Modal>
  );
}
