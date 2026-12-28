import {
  useEffect,
  useRef,
  useState,
  type KeyboardEvent as ReactKeyboardEvent,
  type ReactNode,
  type RefObject,
} from 'react';
import { useTranslation } from 'react-i18next';
import { Link } from 'react-router-dom';
import { Button } from './Button';

/**
 * The menu of the Controles (#201): opened from a `⋯` or from the avatar,
 * items of one line, the destructive one last under a divider. On a phone it
 * is a SHEET that rises from the bottom, over a dimmed page, with rows a thumb
 * can hit and a quiet button that closes it; a menu of the header drops from
 * under it instead, as the ☰ does (#422).
 *
 * It closes on Esc, on a click outside, and when an item is chosen. Arrows
 * move between the items, which is what `role="menu"` promises whoever
 * navigates it with a keyboard or hears it read out.
 */

/** The width under which a menu is a sheet: a phone, not a narrow window. */
export const SHEET_QUERY = '(max-width: 40rem)';

/** Whether this window is a phone's, followed as it changes. */
export function useSheetLayout(): boolean {
  const [sheet, setSheet] = useState(() =>
    typeof window === 'undefined' || typeof window.matchMedia !== 'function'
      ? false
      : window.matchMedia(SHEET_QUERY).matches,
  );
  useEffect(() => {
    if (typeof window.matchMedia !== 'function') return;
    const media = window.matchMedia(SHEET_QUERY);
    const follow = () => setSheet(media.matches);
    follow();
    media.addEventListener('change', follow);
    return () => media.removeEventListener('change', follow);
  }, []);
  return sheet;
}

const ITEMS = '[role="menuitem"]:not(:disabled), [role="menuitemradio"]:not(:disabled)';

/**
 * Up and down between the items, and to either end. A segmented control inside
 * a menu is a row of `menuitemradio`, so Left and Right move along the row the
 * way Up and Down move along the column.
 */
export function moveWithArrows(event: ReactKeyboardEvent<HTMLElement>) {
  const items = [...event.currentTarget.querySelectorAll<HTMLElement>(ITEMS)];
  if (items.length === 0) return;
  const at = items.indexOf(document.activeElement as HTMLElement);
  const next = (() => {
    switch (event.key) {
      case 'ArrowDown':
      case 'ArrowRight':
        return at < 0 ? 0 : (at + 1) % items.length;
      case 'ArrowUp':
      case 'ArrowLeft':
        return at < 0 ? items.length - 1 : (at - 1 + items.length) % items.length;
      case 'Home':
        return 0;
      case 'End':
        return items.length - 1;
      default:
        return null;
    }
  })();
  if (next === null) return;
  event.preventDefault();
  items[next]?.focus();
}

/**
 * A menu anchored to its trigger on the desktop, and a sheet on a phone. The
 * trigger is the caller's: it says whether the menu is open (`aria-expanded`)
 * and passes its ref, so a click on it is not a click outside and the focus
 * goes back to it on close.
 */
export function Menu({
  open,
  onClose,
  trigger,
  label,
  title,
  className = '',
  closeLabel,
  fromHeader = false,
  children,
}: {
  open: boolean;
  onClose: () => void;
  trigger: RefObject<HTMLElement | null>;
  /** What the menu is, for whoever hears it read out. */
  label: string;
  /** The line a sheet opens on, in small caps: the notebook it acts on. */
  title?: string;
  className?: string;
  /** What the quiet button of the sheet says: Cancelar, or Fechar. */
  closeLabel?: string;
  /**
   * A menu of the header — the person's, the bell's — which on a phone drops
   * from under the header the way the ☰ does, instead of rising as a sheet
   * from the foot of the screen (#422).
   */
  fromHeader?: boolean;
  children: ReactNode;
}) {
  const { t } = useTranslation();
  const sheet = useSheetLayout();
  const box = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    function onKeyDown(event: KeyboardEvent) {
      if (event.key !== 'Escape') return;
      // Taken here, so nothing behind the menu closes on the same key.
      event.preventDefault();
      onClose();
      trigger.current?.focus();
    }
    function onPointerDown(event: MouseEvent) {
      const target = event.target as Node;
      if (box.current?.contains(target) || trigger.current?.contains(target)) return;
      onClose();
    }
    document.addEventListener('keydown', onKeyDown);
    document.addEventListener('mousedown', onPointerDown);
    return () => {
      document.removeEventListener('keydown', onKeyDown);
      document.removeEventListener('mousedown', onPointerDown);
    };
  }, [open, onClose, trigger]);

  /**
   * The focus goes to the menu itself, which draws no ring, and the first
   * arrow key takes it to the first item (#204). Focusing the first item
   * straight away drew the blue ring of a keyboard on a menu opened by a tap.
   */
  useEffect(() => {
    if (!open) return;
    box.current?.focus({ preventScroll: true });
  }, [open, sheet]);

  if (!open) return null;

  if (sheet && fromHeader) {
    return (
      <>
        <div className="mobile-menu-scrim" onClick={onClose} aria-hidden="true" />
        <div
          ref={box}
          className={`menu-drop ${className}`.trim()}
          role="menu"
          aria-label={label}
          tabIndex={-1}
          onKeyDown={moveWithArrows}
        >
          {children}
        </div>
      </>
    );
  }

  if (sheet) {
    return (
      <>
        <div className="sheet-scrim" onClick={onClose} aria-hidden="true" />
        <div
          ref={box}
          className={`sheet ${className}`.trim()}
          role="menu"
          aria-label={label}
          tabIndex={-1}
          onKeyDown={moveWithArrows}
        >
          <span className="sheet-handle" aria-hidden="true" />
          {title ? <p className="sheet-title">{title}</p> : null}
          {children}
          <Button variant="quiet" wide className="sheet-close" onClick={onClose}>
            {closeLabel ?? t('common.cancel')}
          </Button>
        </div>
      </>
    );
  }

  return (
    <div
      ref={box}
      className={`menu ${className}`.trim()}
      role="menu"
      aria-label={label}
      tabIndex={-1}
      onKeyDown={moveWithArrows}
    >
      {children}
    </div>
  );
}

/** One line of a menu, and the danger it may carry. */
export function MenuItem({
  onSelect,
  danger = false,
  icon,
  trailing,
  children,
}: {
  onSelect: () => void;
  danger?: boolean;
  icon?: ReactNode;
  trailing?: ReactNode;
  children: ReactNode;
}) {
  return (
    <button
      type="button"
      role="menuitem"
      className={`menu-item${danger ? ' is-danger' : ''}`}
      onClick={onSelect}
    >
      {icon}
      <span className="menu-item-label">{children}</span>
      {trailing}
    </button>
  );
}

/**
 * A line of a menu that goes somewhere in a tab of its own (#746): a link and
 * not a button, so the browser offers what it offers for any link. Space
 * follows it too, which is what a menu item promises the keyboard.
 */
export function MenuLink({
  to,
  onSelect,
  children,
}: {
  to: string;
  onSelect: () => void;
  children: ReactNode;
}) {
  return (
    <Link
      to={to}
      target="_blank"
      role="menuitem"
      className="menu-item"
      onClick={onSelect}
      onKeyDown={(event) => {
        if (event.key !== ' ') return;
        event.preventDefault();
        event.currentTarget.click();
      }}
    >
      <span className="menu-item-label">{children}</span>
    </Link>
  );
}

export function MenuDivider({ className = '' }: { className?: string }) {
  return <div className={`menu-divider ${className}`.trim()} role="separator" />;
}
