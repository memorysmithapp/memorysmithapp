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
 * "newest first".
 */
export function ShelfControls({
  page,
  choice,
  onChange,
}: {
  page: ShelfPage;
  choice: ShelfChoice;
  onChange: (choice: ShelfChoice) => void;
}) {
  const { t } = useTranslation();
  const id = `shelf-order-${page}`;
  return (
    <div className="shelf-controls">
      <Segmented<ShelfView>
        label={t('shelf.view')}
        value={choice.view}
        onChange={(view) => onChange({ ...choice, view })}
        options={[
          { value: 'cards', label: t('shelf.cards'), icon: <GridIcon /> },
          { value: 'list', label: t('shelf.list'), icon: <ListIcon /> },
        ]}
      />
      <label className="shelf-order" htmlFor={id}>
        <span className="shelf-order-label">{t('shelf.orderBy')}</span>
        <select
          id={id}
          value={choice.order}
          onChange={(event) =>
            onChange({ ...choice, order: event.target.value as ShelfOrder, reversed: false })
          }
        >
          {SHELF_ORDERS[page].map((order) => (
            <option key={order} value={order}>
              {t(`shelf.order.${order}`)}
            </option>
          ))}
        </select>
      </label>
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
