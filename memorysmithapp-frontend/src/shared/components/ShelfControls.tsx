import type { ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { usePreferences } from '../store/preferences';
import {
  SHELF_ORDERS,
  shelfChoiceOf,
  type ShelfChoice,
  type ShelfOrder,
  type ShelfPage,
  type ShelfView,
} from '../lib/shelf-order';
import { Button } from './Button';
import { Segmented } from './Segmented';
import { SelectMenu } from './SelectMenu';
import { GridIcon, ListIcon, SortDirectionIcon } from './icons';

/** The choice of a shelf, as the browser remembers it (#600), and how to change it. */
export function useShelfChoice(page: ShelfPage): [ShelfChoice, (choice: ShelfChoice) => void] {
  const remembered = usePreferences((state) => state.shelves[page]);
  const setShelf = usePreferences((state) => state.setShelf);
  return [shelfChoiceOf(page, remembered), (choice) => setShelf(page, choice)];
}

/**
 * Above a shelf (#600): cards or a list, the order, and its direction. The
 * direction says what it does in words, since an arrow alone says nothing of
 * "newest first". A shelf that filters puts its filter first in the same row
 * (#640), taking the room the rest leave: what narrows the list comes before
 * how it is ordered.
 */
export function ShelfControls({
  page,
  choice,
  onChange,
  filter,
}: {
  page: ShelfPage;
  choice: ShelfChoice;
  onChange: (choice: ShelfChoice) => void;
  filter?: ReactNode;
}) {
  const { t } = useTranslation();
  const id = `shelf-order-${page}`;
  return (
    <div className={filter ? 'shelf-controls has-filter' : 'shelf-controls'}>
      {filter}
      <Segmented<ShelfView>
        label={t('shelf.view')}
        value={choice.view}
        onChange={(view) => onChange({ ...choice, view })}
        options={[
          { value: 'cards', label: t('shelf.cards'), icon: <GridIcon /> },
          { value: 'list', label: t('shelf.list'), icon: <ListIcon /> },
        ]}
      />
      {/* A div, not a label: a click in the open list would reach the button
          through a label and open it again. */}
      <div className="shelf-order">
        <span className="shelf-order-label">{t('shelf.orderBy')}</span>
        <SelectMenu<ShelfOrder>
          id={id}
          label={t('shelf.orderBy')}
          value={choice.order}
          onChange={(order) => onChange({ ...choice, order, reversed: false })}
          options={SHELF_ORDERS[page].map((order) => ({
            value: order,
            label: t(`shelf.order.${order}`),
          }))}
        />
      </div>
      <Button
        variant="quiet"
        small
        className="shelf-direction"
        aria-pressed={choice.reversed}
        onClick={() => onChange({ ...choice, reversed: !choice.reversed })}
      >
        <SortDirectionIcon />
        <span>
          {t(`shelf.direction.${choice.order}.${choice.reversed ? 'reversed' : 'natural'}`)}
        </span>
      </Button>
    </div>
  );
}
