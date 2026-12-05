import { useEffect, useId, useRef, useState, type KeyboardEvent } from 'react';
import { CheckIcon, ChevronDownIcon } from './icons';

export interface SelectMenuOption<T extends string> {
  readonly value: T;
  readonly label: string;
}

/**
 * One value chosen from a short list (#631), in the look of the product: a
 * button that says what is chosen, and under it a rounded list in the theme,
 * where the browser's own select would open a square one of the system's.
 * Arrows move through the list and open it, Enter or Space takes the value
 * under them, Esc, Tab and a click outside close it. A `<label htmlFor>`
 * names it, as it named the select it replaces.
 */
export function SelectMenu<T extends string>({
  id,
  value,
  options,
  onChange,
  className,
  label,
}: {
  id?: string;
  value: T;
  options: readonly SelectMenuOption<T>[];
  onChange: (value: T) => void;
  className?: string;
  /** The name for a screen reader when no label points at it. */
  label?: string;
}) {
  const own = useId();
  const buttonId = id ?? `${own}-button`;
  const listId = `${own}-list`;
  const box = useRef<HTMLDivElement>(null);
  const button = useRef<HTMLButtonElement>(null);
  const [open, setOpen] = useState(false);
  const chosenIndex = Math.max(
    0,
    options.findIndex((option) => option.value === value),
  );
  const [active, setActive] = useState(chosenIndex);

  useEffect(() => {
    if (!open) return;
    function onPointerDown(event: MouseEvent) {
      if (!box.current?.contains(event.target as Node)) setOpen(false);
    }
    document.addEventListener('mousedown', onPointerDown);
    return () => document.removeEventListener('mousedown', onPointerDown);
  }, [open]);

  function show() {
    setActive(chosenIndex);
    setOpen(true);
  }

  function take(index: number) {
    const option = options[index];
    setOpen(false);
    button.current?.focus();
    if (option && option.value !== value) onChange(option.value);
  }

  function onKeyDown(event: KeyboardEvent<HTMLButtonElement>) {
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault();
      if (!open) return show();
      const step = event.key === 'ArrowDown' ? 1 : -1;
      setActive((now) => Math.min(Math.max(now + step, 0), options.length - 1));
    } else if (event.key === 'Home' && open) {
      event.preventDefault();
      setActive(0);
    } else if (event.key === 'End' && open) {
      event.preventDefault();
      setActive(options.length - 1);
    } else if ((event.key === 'Enter' || event.key === ' ') && open) {
      event.preventDefault();
      take(active);
    } else if (event.key === 'Escape' && open) {
      // Taken here, so the search of the header does not empty itself too.
      event.preventDefault();
      event.stopPropagation();
      setOpen(false);
    } else if (event.key === 'Tab') {
      setOpen(false);
    }
  }

  const current = options[chosenIndex];
  return (
    <div ref={box} className={`select-menu${className ? ` ${className}` : ''}`}>
      <button
        ref={button}
        id={buttonId}
        type="button"
        className={`select-menu-button${open ? ' is-open' : ''}`}
        aria-haspopup="listbox"
        aria-expanded={open}
        aria-controls={listId}
        aria-label={label}
        aria-activedescendant={open ? `${own}-${active}` : undefined}
        value={value}
        onClick={() => (open ? setOpen(false) : show())}
        onKeyDown={onKeyDown}
      >
        <span className="select-menu-value">{current?.label}</span>
        <ChevronDownIcon width={16} height={16} aria-hidden="true" />
      </button>
      {open ? (
        <ul id={listId} className="select-menu-list" role="listbox" aria-labelledby={buttonId}>
          {options.map((option, index) => {
            const chosen = option.value === value;
            return (
              <li
                key={option.value}
                id={`${own}-${index}`}
                role="option"
                aria-selected={chosen}
                data-value={option.value}
                className={`select-menu-option${index === active ? ' is-active' : ''}${
                  chosen ? ' is-chosen' : ''
                }`}
                onMouseEnter={() => setActive(index)}
                onMouseDown={(event) => {
                  // The focus stays on the button, which takes it back.
                  event.preventDefault();
                  take(index);
                }}
              >
                <span className="select-menu-check" aria-hidden="true">
                  {chosen ? <CheckIcon width={14} height={14} /> : null}
                </span>
                {option.label}
              </li>
            );
          })}
        </ul>
      ) : null}
    </div>
  );
}
