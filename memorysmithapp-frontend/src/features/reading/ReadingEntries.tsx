import { type CSSProperties, type MouseEvent } from 'react';

/** A folder or a note of the page, as its contents names it. */
export interface ReadingItem {
  readonly anchor: string;
  readonly name: string;
  readonly depth: number;
  readonly kind: 'folder' | 'note';
}

/** The contents of what is read, in the panel of the band (#745). */
export function ReadingEntries({
  items,
  current,
  onChoose,
}: {
  items: readonly ReadingItem[];
  current?: string | undefined;
  onChoose: (anchor: string) => void;
}) {
  const choose = (anchor: string) => (event: MouseEvent) => {
    if (event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey) return;
    event.preventDefault();
    onChoose(anchor);
  };
  return (
    <ul>
      {items.map((item) => (
        <li
          key={item.anchor}
          className={item.kind === 'folder' ? 'is-folder' : undefined}
          style={{ '--reading-depth': item.depth } as CSSProperties}
        >
          <a
            href={`#${item.anchor}`}
            aria-current={item.anchor === current ? 'location' : undefined}
            onClick={choose(item.anchor)}
          >
            {item.name}
          </a>
        </li>
      ))}
    </ul>
  );
}
