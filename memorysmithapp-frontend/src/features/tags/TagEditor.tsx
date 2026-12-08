import { useState, type KeyboardEvent } from 'react';
import { useTranslation } from 'react-i18next';
import { readTag, TAG_LIMIT, TAG_MAX_LENGTH, tagKey } from '@memorysmithapp/contracts';
import { CloseIcon } from '../../shared/components/icons';

/**
 * A list of tags being written (#601): a tag is added with Enter or a comma
 * and taken away with its ×. A tag the form refuses stays in the field with
 * the reason, and one already there, whatever its case, is not added twice.
 */
export function TagEditor({
  id,
  label,
  hint,
  tags,
  onChange,
  disabled = false,
}: {
  id: string;
  label: string;
  hint?: string;
  tags: readonly string[];
  onChange: (tags: string[]) => void;
  disabled?: boolean;
}) {
  const { t } = useTranslation();
  const [draft, setDraft] = useState('');
  const [refusal, setRefusal] = useState<string | null>(null);

  /** Adds what is typed; answers whether it was taken. */
  function add(written: string): boolean {
    if (written.trim() === '') return true;
    const read = readTag(written);
    if (!read.ok) {
      setRefusal(t(`tags.refusal.${read.why}`, { max: TAG_MAX_LENGTH }));
      return false;
    }
    if (tags.some((tag) => tagKey(tag) === tagKey(read.tag))) {
      setDraft('');
      setRefusal(null);
      return true;
    }
    if (tags.length >= TAG_LIMIT) {
      setRefusal(t('tags.refusal.too-many', { max: TAG_LIMIT }));
      return false;
    }
    onChange([...tags, read.tag]);
    setDraft('');
    setRefusal(null);
    return true;
  }

  function keyDown(event: KeyboardEvent<HTMLInputElement>) {
    if (event.key === 'Enter' || event.key === ',') {
      event.preventDefault();
      add(draft);
    } else if (event.key === 'Backspace' && draft === '' && tags.length > 0) {
      onChange(tags.slice(0, -1));
    }
  }

  return (
    <div className="transfer-field tag-editor">
      <label htmlFor={id}>{label}</label>
      <div className="tag-editor-box" data-disabled={disabled || undefined}>
        {tags.map((tag) => (
          <span key={tag} className="tag-chip">
            {tag}
            {disabled ? null : (
              <button
                type="button"
                className="tag-chip-remove"
                aria-label={t('tags.remove', { tag })}
                onClick={() => onChange(tags.filter((each) => each !== tag))}
              >
                <CloseIcon />
              </button>
            )}
          </span>
        ))}
        {disabled ? null : (
          <input
            id={id}
            value={draft}
            placeholder={tags.length === 0 ? t('tags.placeholder') : undefined}
            aria-invalid={refusal ? true : undefined}
            aria-describedby={refusal ? `${id}-refusal` : hint ? `${id}-hint` : undefined}
            onChange={(event) => {
              const value = event.target.value;
              // A pasted list is split where a person would split it.
              if (value.includes(',')) {
                const parts = value.split(',');
                const rest = parts.pop() ?? '';
                for (const part of parts) if (!add(part)) return;
                setDraft(rest);
              } else {
                setDraft(value);
                setRefusal(null);
              }
            }}
            onKeyDown={keyDown}
            onBlur={() => {
              if (draft.trim() !== '') add(draft);
            }}
          />
        )}
      </div>
      {refusal ? (
        <p id={`${id}-refusal`} className="move-refusal" role="alert">
          {refusal}
        </p>
      ) : hint ? (
        <p id={`${id}-hint`} className="hint">
          {hint}
        </p>
      ) : null}
    </div>
  );
}
