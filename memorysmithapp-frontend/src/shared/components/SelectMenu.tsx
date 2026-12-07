import {
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
  type CSSProperties,
  type KeyboardEvent,
} from 'react';
import { createPortal } from 'react-dom';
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
 *
 * Inside a modal (#642) the list is drawn in the dialog itself, over the box,
 * where it stands from the button: the box's body scrolls and would cut it.
 * It opens upward when there is no room below, and closes when the page
 * under it scrolls.
 */
export function SelectMenu<T extends string>({
  id,
  value,
  options,
  onChange,
  className,
  label,
  disabled = false,
  placeholder,
}: {
  id?: string;
  value: T;
  options: readonly SelectMenuOption<T>[];
  onChange: (value: T) => void;
  className?: string;
  /** The name for a screen reader when no label points at it. */
  label?: string;
  disabled?: boolean;
  /** What the button says while the value is none of the options. */
  placeholder?: string;
}) {
  const own = useId();
  const buttonId = id ?? `${own}-button`;
  const listId = `${own}-list`;
  const box = useRef<HTMLDivElement>(null);
  const button = useRef<HTMLButtonElement>(null);
  const pop = useRef<HTMLDivElement>(null);
  const [open, setOpen] = useState(false);
  const found = options.findIndex((option) => option.value === value);
  const chosenIndex = Math.max(0, found);
  const [active, setActive] = useState(chosenIndex);
  // The dialog the button stands in, where the list is drawn, and where.
  const [layer, setLayer] = useState<{ host: HTMLElement; style: CSSProperties } | null>(null);

  useEffect(() => {
    if (!open) return;
    function onPointerDown(event: MouseEvent) {
      const target = event.target as Node;
      if (!box.current?.contains(target) && !pop.current?.contains(target)) setOpen(false);
    }
    document.addEventListener('mousedown', onPointerDown);
    return () => document.removeEventListener('mousedown', onPointerDown);
  }, [open]);

  useLayoutEffect(() => {
    const host = open ? button.current?.closest('dialog') : null;
    if (!host || !button.current) {
      setLayer(null);
      return;
    }
    const at = button.current.getBoundingClientRect();
    const below = window.innerHeight - at.bottom;
    const upward = below < 220 && at.top > below;
    setLayer({
      host,
      style: {
        position: 'fixed',
        left: at.left,
        minWidth: at.width,
        ...(upward ? { bottom: window.innerHeight - at.top + 4 } : { top: at.bottom + 4 }),
        maxHeight: Math.max(120, Math.min(256, (upward ? at.top : below) - 12)),
      },
    });
    function onScroll(event: Event) {
      if (!pop.current?.contains(event.target as Node)) setOpen(false);
    }
    const close = () => setOpen(false);
    window.addEventListener('scroll', onScroll, true);
    window.addEventListener('resize', close);
    return () => {
      window.removeEventListener('scroll', onScroll, true);
      window.removeEventListener('resize', close);
    };
  }, [open]);

  function show() {
    if (disabled) return;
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

  const current = found >= 0 ? options[found] : placeholder === undefined ? options[0] : undefined;
  const list = open ? (
    // The rounded box clips, and the list scrolls inside it, so its bar never
    // crosses the corners.
    <div ref={pop} className={`select-menu-pop${layer ? ' is-layered' : ''}`} style={layer?.style}>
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
    </div>
  ) : null;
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
        disabled={disabled}
        onClick={() => (open ? setOpen(false) : show())}
        onKeyDown={onKeyDown}
      >
        <span className={`select-menu-value${current ? '' : ' is-placeholder'}`}>
          {current?.label ?? placeholder}
        </span>
        <ChevronDownIcon width={16} height={16} aria-hidden="true" />
      </button>
      {layer ? createPortal(list, layer.host) : list}
    </div>
  );
}
