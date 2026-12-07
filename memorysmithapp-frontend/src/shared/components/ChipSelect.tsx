import { useEffect, useId, useMemo, useRef, useState, type KeyboardEvent } from 'react';
import { useTranslation } from 'react-i18next';
import { CheckIcon, ChevronDownIcon, CloseIcon } from './icons';

export interface ChipOption {
  readonly value: string;
  readonly label: string;
}

/** The line of the list that offers the words written, never a value itself. */
const WRITTEN = '\u0000written';

/** Case and accents set aside, as every search of the product compares. */
const folded = (text: string): string =>
  text
    .normalize('NFD')
    .replace(/\p{M}+/gu, '')
    .toLocaleLowerCase();

/**
 * Several values chosen in one field (#629): each one chosen sits in it as a
 * chip with an × to take it out; the arrow, or typing, opens the list below,
 * which typing narrows. Arrows move through the list, Enter takes or leaves
 * the value under them, Backspace in an empty field takes the last chip out,
 * Esc and a click outside close the list.
 *
 * A field given `write` also takes what was written (#631): while the words
 * typed name no option exactly, the first line of the list offers them as
 * they are, and `write` says whether they were taken.
 */
export function ChipSelect({
  label,
  options,
  selected,
  onChange,
  placeholder,
  className,
  write,
  writeLabel,
  empty,
  invalid,
}: {
  /** What the field chooses, for a screen reader and the visible legend. */
  label: string;
  options: readonly ChipOption[];
  selected: readonly string[];
  onChange: (next: string[]) => void;
  placeholder?: string;
  className?: string;
  /** Takes the words written as a value; false when they are refused. */
  write?: (typed: string) => boolean;
  /** The line that offers the words written, given them. */
  writeLabel?: (typed: string) => string;
  /** What the list says when it has nothing to offer. */
  empty?: string;
  invalid?: boolean;
}) {
  const { t } = useTranslation();
  const id = useId();
  const listId = `${id}-list`;
  const box = useRef<HTMLDivElement>(null);
  const field = useRef<HTMLInputElement>(null);
  const [open, setOpen] = useState(false);
  const [typed, setTyped] = useState('');
  const [active, setActive] = useState(0);

  const labelOf = useMemo(
    () => new Map(options.map((option) => [option.value, option.label])),
    [options],
  );
  const written = typed.trim();
  const shown = useMemo(() => {
    const wanted = folded(written);
    const found =
      wanted === '' ? options : options.filter((option) => folded(option.label).includes(wanted));
    // The words written, offered first while no option is exactly them.
    return write && written !== '' && !options.some((option) => option.label === written)
      ? [{ value: WRITTEN, label: writeLabel ? writeLabel(written) : written }, ...found]
      : found;
  }, [options, written, write, writeLabel]);

  useEffect(() => {
    if (!open) return;
    function onPointerDown(event: MouseEvent) {
      if (!box.current?.contains(event.target as Node)) setOpen(false);
    }
    document.addEventListener('mousedown', onPointerDown);
    return () => document.removeEventListener('mousedown', onPointerDown);
  }, [open]);

  const toggle = (value: string) =>
    onChange(
      selected.includes(value) ? selected.filter((each) => each !== value) : [...selected, value],
    );

  /** Takes the line chosen: an option, or the words written. */
  function choose(value: string) {
    if (value === WRITTEN) {
      if (write?.(written)) setTyped('');
      return;
    }
    toggle(value);
    setTyped('');
  }

  function onKeyDown(event: KeyboardEvent<HTMLInputElement>) {
    if (event.key === 'ArrowDown') {
      event.preventDefault();
      if (!open) setOpen(true);
      else setActive((now) => Math.min(now + 1, shown.length - 1));
    } else if (event.key === 'ArrowUp') {
      event.preventDefault();
      setActive((now) => Math.max(now - 1, 0));
    } else if (event.key === 'Enter') {
      // Enter chooses in the list and never sends the form around the field.
      if (!open) return;
      event.preventDefault();
      const option = shown[active];
      if (option) choose(option.value);
    } else if (event.key === 'Escape') {
      if (!open) return;
      // Taken here, so the search of the header does not empty itself too.
      event.preventDefault();
      setOpen(false);
    } else if (event.key === 'Backspace' && typed === '' && selected.length > 0) {
      onChange(selected.slice(0, -1));
    }
  }

  const activeOption = open ? shown[active] : undefined;
  return (
    <div ref={box} className={`chip-select${className ? ` ${className}` : ''}`}>
      <div
        className={`chip-select-field${open ? ' is-open' : ''}`}
        onMouseDown={(event) => {
          // A press on the field, outside a chip, puts the caret in it.
          if (event.target === event.currentTarget) {
            event.preventDefault();
            field.current?.focus();
            setOpen(true);
          }
        }}
      >
        <ul className="chip-select-chips" aria-label={t('chipSelect.chosen', { label })}>
          {selected.map((value) => {
            const name = labelOf.get(value) ?? value;
            return (
              <li key={value} className="chip-select-chip">
                <span>{name}</span>
                <button
                  type="button"
                  className="chip-select-remove"
                  aria-label={t('chipSelect.remove', { value: name })}
                  title={t('chipSelect.remove', { value: name })}
                  onClick={() => toggle(value)}
                >
                  <CloseIcon width={12} height={12} />
                </button>
              </li>
            );
          })}
        </ul>
        <input
          ref={field}
          className="chip-select-input"
          role="combobox"
          aria-label={label}
          aria-expanded={open}
          aria-controls={listId}
          aria-autocomplete="list"
          aria-invalid={invalid ? true : undefined}
          aria-activedescendant={
            activeOption
              ? `${id}-${activeOption.value === WRITTEN ? 'written' : activeOption.value}`
              : undefined
          }
          value={typed}
          placeholder={selected.length === 0 ? placeholder : undefined}
          onFocus={() => setOpen(true)}
          onChange={(event) => {
            setTyped(event.target.value);
            setActive(0);
            setOpen(true);
          }}
          onKeyDown={onKeyDown}
        />
        <button
          type="button"
          className="chip-select-toggle"
          aria-label={t(open ? 'chipSelect.close' : 'chipSelect.open', { label })}
          aria-expanded={open}
          aria-controls={listId}
          tabIndex={-1}
          onClick={() => {
            setOpen((now) => !now);
            field.current?.focus();
          }}
        >
          <ChevronDownIcon width={16} height={16} />
        </button>
      </div>
      {open ? (
        <div className="chip-select-pop">
          <ul
            id={listId}
            className="chip-select-list"
            role="listbox"
            aria-multiselectable="true"
            aria-label={label}
          >
            {shown.length === 0 ? (
              <li className="chip-select-empty" role="presentation">
                {empty ?? t('chipSelect.nothing')}
              </li>
            ) : (
              shown.map((option, index) => {
                const chosen = option.value !== WRITTEN && selected.includes(option.value);
                return (
                  <li
                    key={option.value}
                    id={`${id}-${option.value === WRITTEN ? 'written' : option.value}`}
                    role="option"
                    aria-selected={chosen}
                    className={`chip-select-option${index === active ? ' is-active' : ''}`}
                    onMouseEnter={() => setActive(index)}
                    onMouseDown={(event) => {
                      // The focus stays in the field, so the list stays open.
                      event.preventDefault();
                      choose(option.value);
                    }}
                  >
                    <span className="chip-select-check" aria-hidden="true">
                      {chosen ? <CheckIcon width={14} height={14} /> : null}
                    </span>
                    {option.label}
                  </li>
                );
              })
            )}
          </ul>
        </div>
      ) : null}
    </div>
  );
}
