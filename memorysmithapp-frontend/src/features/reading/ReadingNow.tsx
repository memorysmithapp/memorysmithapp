import { useEffect, useRef, useState, type ReactNode, type RefObject } from 'react';
import { useTranslation } from 'react-i18next';
import {
  ChevronDownIcon,
  FirstIcon,
  FolderIcon,
  LastIcon,
  ListIcon,
  PreviousIcon,
} from '../../shared/components/icons';
import { ReadingEntries, type ReadingItem } from './ReadingEntries';
import { entryAt } from './reading-position';
import { scrollerOf } from './scroller';

/**
 * The band under the bar of reading mode (#745), there from the first line to
 * the last: the contents, in a panel over the text; the folder being read; and
 * the ways to the first, the previous, the next and the last folder. It is for the screen: on paper the contents is the one the
 * notebook's style prints.
 */
export function ReadingNow({
  page,
  items,
  trailOf,
  arrived,
  onArrive,
}: {
  page: RefObject<HTMLElement | null>;
  items: readonly ReadingItem[];
  /** The names of the folders an entry is in, the one it is or is kept in last. */
  trailOf: (anchor: string) => readonly string[];
  /** The last entry arrived at, by any way in; a new object each time. */
  arrived: { readonly anchor: string } | null;
  /** Goes to an entry; `focus` takes the keyboard there too. */
  onArrive: (anchor: string, focus: boolean) => void;
}) {
  const { t } = useTranslation();
  const band = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const panel = useRef<HTMLDivElement>(null);
  const [read, setRead] = useState<string | null>(null);
  const [open, setOpen] = useState(false);

  /**
   * An entry arrived at is the one being read until the page is scrolled away
   * from it: near the end, a short folder never reaches the top, and *next*
   * would lead to it again and again.
   */
  const kept = useRef<{ anchor: string; at: number | null } | null>(null);
  const sequence = items.map((item) => item.anchor).join(' ');
  useEffect(() => {
    kept.current = arrived && { anchor: arrived.anchor, at: null };
    let frame = 0;
    const measure = () => {
      frame = 0;
      const root = page.current;
      if (!root || !band.current) return;
      const top = scrollerOf(root)?.scrollTop ?? 0;
      const keep = kept.current;
      if (keep && root.querySelector(`[id="${keep.anchor}"]`)) {
        if (root.dataset['holding'] || keep.at === null || Math.abs(keep.at - top) < 2) {
          keep.at = top;
          setRead(keep.anchor);
          return;
        }
      }
      kept.current = null;
      setRead(entryAt(root, band.current.getBoundingClientRect().bottom));
    };
    const ask = () => {
      frame ||= requestAnimationFrame(measure);
    };
    // Scrolling does not bubble, and a wide and a narrow window scroll different boxes.
    document.addEventListener('scroll', ask, { capture: true, passive: true });
    const observer = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(ask);
    if (page.current) observer?.observe(page.current);
    ask();
    return () => {
      cancelAnimationFrame(frame);
      observer?.disconnect();
      document.removeEventListener('scroll', ask, { capture: true });
    };
  }, [page, sequence, arrived]);

  useEffect(() => {
    if (!open) return;
    const here =
      panel.current?.querySelector<HTMLElement>('[aria-current]') ??
      panel.current?.querySelector<HTMLElement>('a');
    // Only the panel scrolls to it, never the text under it.
    if (here && panel.current) {
      panel.current.scrollTop = here.offsetTop - panel.current.clientHeight / 2;
      here.focus({ preventScroll: true });
    }
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return;
      event.preventDefault();
      setOpen(false);
      trigger.current?.focus();
    };
    const onPointerDown = (event: MouseEvent) => {
      const target = event.target as Node;
      if (panel.current?.contains(target) || trigger.current?.contains(target)) return;
      setOpen(false);
    };
    document.addEventListener('keydown', onKeyDown);
    document.addEventListener('mousedown', onPointerDown);
    return () => {
      document.removeEventListener('keydown', onKeyDown);
      document.removeEventListener('mousedown', onPointerDown);
    };
  }, [open]);

  const found = items.findIndex((item) => item.anchor === read);
  const at = found === -1 ? 0 : found;
  // By folder and subfolder; a note is reached by the contents. Inside a folder,
  // the one before is the nearest that starts above, its own start included.
  const folders = items.flatMap((item, index) => (item.kind === 'folder' ? [index] : []));
  const before = folders.filter((index) => index < at);
  const after = folders.filter((index) => index > at);
  const trail = items[at] ? trailOf(items[at].anchor) : [];

  /** A way to a folder. With none there it stays, and keeps the focus, but leads nowhere. */
  const step = (label: string, to: number | undefined, icon: ReactNode) => {
    const target = to === undefined ? undefined : items[to];
    return (
      <button
        type="button"
        className="reading-now-button"
        aria-label={label}
        title={target ? `${label}: ${target.name}` : label}
        aria-disabled={target === undefined}
        onClick={() => {
          if (!target) return;
          setRead(target.anchor);
          onArrive(target.anchor, false);
        }}
      >
        {icon}
      </button>
    );
  };

  return (
    <div ref={band} className="reading-now" role="group" aria-label={t('reading.navigation')}>
      <div className="content-pane is-wide">
        <button
          ref={trigger}
          type="button"
          className="reading-now-button"
          aria-label={t('reading.contents')}
          title={t('reading.contents')}
          aria-expanded={open}
          aria-controls="reading-panel"
          onClick={() => setOpen(!open)}
        >
          <ListIcon />
        </button>
        <p className="reading-now-folder" title={trail.join(' / ')}>
          <FolderIcon />
          {trail.length > 1 ? (
            <span className="reading-now-above">{trail.slice(0, -1).join(' / ')} /</span>
          ) : null}
          <strong>{trail.at(-1)}</strong>
        </p>
        <span className="visually-hidden" aria-live="polite">
          {arrived && arrived.anchor === read ? items[at]?.name : ''}
        </span>
        {step(t('reading.first'), before[0], <FirstIcon />)}
        {step(t('reading.previous'), before.at(-1), <PreviousIcon />)}
        {step(t('reading.next'), after[0], <ChevronDownIcon />)}
        {step(t('reading.last'), after.at(-1), <LastIcon />)}
        {open ? (
          <nav
            ref={panel}
            id="reading-panel"
            className="reading-panel"
            aria-label={t('reading.contents')}
          >
            <ReadingEntries
              items={items}
              current={items[at]?.anchor}
              onChoose={(anchor) => {
                setOpen(false);
                onArrive(anchor, true);
              }}
            />
          </nav>
        ) : null}
      </div>
    </div>
  );
}
