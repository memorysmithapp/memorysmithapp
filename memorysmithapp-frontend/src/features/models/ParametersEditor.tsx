import { useTranslation } from 'react-i18next';
import type { ParameterTypeDto } from '@memorysmithapp/contracts';
import type { ParameterDraft } from './model-form';
import { SelectMenu } from '../../shared/components/SelectMenu';

const TYPES: readonly ParameterTypeDto[] = ['text', 'list', 'boolean', 'date'];

/**
 * The fields of one parameter of a model (#354, #400): the name its `{{name}}`
 * writes, what it is, an example, its type, and whether it is required or what
 * it defaults to. It is what the modal of a parameter holds, and it says what
 * is wrong with the parameter before anything is sent.
 */
export function ParameterFields({
  draft,
  onChange,
  problem,
}: {
  draft: ParameterDraft;
  onChange: (next: ParameterDraft) => void;
  problem: 'name' | 'duplicate' | 'default' | null;
}) {
  const { t } = useTranslation();
  const set = (change: Partial<ParameterDraft>) => onChange({ ...draft, ...change });

  return (
    <div className="parameter-fields">
      <label className="field parameter-name">
        <span className="field-label">{t('model.parameterName')}</span>
        <input
          value={draft.name}
          placeholder="condominio"
          aria-invalid={problem === 'name' || problem === 'duplicate' ? true : undefined}
          onChange={(event) => set({ name: event.target.value })}
        />
      </label>
      <div className="field parameter-type">
        <span className="field-label">{t('model.parameterType')}</span>
        <SelectMenu<ParameterTypeDto>
          label={t('model.parameterType')}
          value={draft.type}
          onChange={(type) => set({ type, defaultText: '' })}
          options={TYPES.map((type) => ({ value: type, label: t(`model.type.${type}`) }))}
        />
      </div>
      <label className="field parameter-description">
        <span className="field-label">{t('model.parameterDescription')}</span>
        <textarea
          rows={2}
          maxLength={300}
          value={draft.description}
          onChange={(event) => set({ description: event.target.value })}
        />
      </label>
      <label className="field parameter-example">
        <span className="field-label">{t('model.parameterExample')}</span>
        <input
          maxLength={200}
          value={draft.example}
          onChange={(event) => set({ example: event.target.value })}
        />
      </label>
      <label className="parameter-required">
        <input
          type="checkbox"
          checked={draft.required}
          onChange={(event) => set({ required: event.target.checked })}
        />
        <span>{t('model.parameterRequired')}</span>
      </label>
      {draft.required ? null : draft.type === 'boolean' ? (
        // A div, not a label, around a list that opens (#642).
        <div className="field parameter-default">
          <span className="field-label">{t('model.parameterDefault')}</span>
          <SelectMenu
            label={t('model.parameterDefault')}
            value={draft.defaultText}
            onChange={(defaultText) => set({ defaultText })}
            options={[
              { value: '', label: '—' },
              { value: 'true', label: t('note.propertyTrue') },
              { value: 'false', label: t('note.propertyFalse') },
            ]}
          />
        </div>
      ) : (
        <label className="field parameter-default">
          <span className="field-label">{t('model.parameterDefault')}</span>
          {draft.type === 'list' ? (
            <textarea
              rows={3}
              value={draft.defaultText}
              placeholder={t('model.listHint')}
              onChange={(event) => set({ defaultText: event.target.value })}
            />
          ) : (
            <input
              type={draft.type === 'date' ? 'date' : 'text'}
              value={draft.defaultText}
              onChange={(event) => set({ defaultText: event.target.value })}
            />
          )}
        </label>
      )}
      {problem ? (
        <p className="field-hint is-wrong parameter-problem" role="alert">
          {t(`model.problem.${problem}`)}
        </p>
      ) : (
        <p className="field-hint parameter-written">
          {t('model.writtenAs', { reference: `{{${draft.name.trim()}}}` })}
        </p>
      )}
    </div>
  );
}
