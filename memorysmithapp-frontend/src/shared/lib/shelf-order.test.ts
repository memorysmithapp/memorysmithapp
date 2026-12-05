/**
 * How a shelf is ordered and what the browser remembers of it (#600).
 */

import { describe, expect, it } from 'vitest';
import { orderShelf, shelfChoiceOf, ulidTime, type ShelfKeys } from './shelf-order';

const names = (items: ShelfKeys[]) => items.map((item) => item.name);
const keys = (item: ShelfKeys) => item;

const SHELF: ShelfKeys[] = [
  {
    name: 'Ata 10',
    updatedAt: '2026-12-01T10:00:00Z',
    noteCount: 3,
    createdAt: '2026-01-01T00:00:00Z',
  },
  {
    name: 'Ética',
    updatedAt: '2026-12-04T10:00:00Z',
    noteCount: 40,
    createdAt: '2026-06-01T00:00:00Z',
  },
  {
    name: 'Ata 2',
    updatedAt: '2026-11-01T10:00:00Z',
    noteCount: 12,
    createdAt: '2026-12-03T00:00:00Z',
  },
  { name: 'Execução', updatedAt: null, noteCount: null, createdAt: null },
];

describe('ordering a shelf', () => {
  it('orders by name as the language compares, numbers by value and accents ignored', () => {
    expect(names(orderShelf(SHELF, keys, 'name', false, 'pt-BR'))).toEqual([
      'Ata 2',
      'Ata 10',
      'Ética',
      'Execução',
    ]);
    expect(names(orderShelf(SHELF, keys, 'name', true, 'pt-BR'))).toEqual([
      'Execução',
      'Ética',
      'Ata 10',
      'Ata 2',
    ]);
  });

  it('puts the last changed first, and the oldest first reversed', () => {
    expect(names(orderShelf(SHELF, keys, 'updated', false, 'pt-BR'))).toEqual([
      'Ética',
      'Ata 10',
      'Ata 2',
      'Execução',
    ]);
    expect(names(orderShelf(SHELF, keys, 'updated', true, 'pt-BR'))).toEqual([
      'Ata 2',
      'Ata 10',
      'Ética',
      'Execução',
    ]);
  });

  it('puts the most notes first, and an item that counts none last either way', () => {
    expect(names(orderShelf(SHELF, keys, 'notes', false, 'pt-BR'))).toEqual([
      'Ética',
      'Ata 2',
      'Ata 10',
      'Execução',
    ]);
    expect(names(orderShelf(SHELF, keys, 'notes', true, 'pt-BR')).at(-1)).toBe('Execução');
  });

  it('puts the newest created first', () => {
    expect(names(orderShelf(SHELF, keys, 'created', false, 'pt-BR'))).toEqual([
      'Ata 2',
      'Ética',
      'Ata 10',
      'Execução',
    ]);
  });

  it('breaks a tie by name', () => {
    const tied = [
      { name: 'B', noteCount: 1 },
      { name: 'A', noteCount: 1 },
    ];
    expect(names(orderShelf(tied, keys, 'notes', false, 'en'))).toEqual(['A', 'B']);
  });
});

describe('the date a notebook was created', () => {
  it('is read from its ULID', () => {
    // 01ARYZ6S41 is 1469918176385 ms, the example of the ULID specification.
    expect(ulidTime('01ARYZ6S41TSV4RRFFQ69G5FAV')).toBe(new Date(1469918176385).toISOString());
    expect(ulidTime('01ARYZ6S41TSV4RRFFQ69G5FAV'.toLowerCase())).toBe(
      new Date(1469918176385).toISOString(),
    );
  });

  it('is unknown for anything that is not a ULID', () => {
    expect(ulidTime('not-a-ulid')).toBeNull();
    expect(ulidTime('01ARZ3NDEKTSV4RRFFQ69G5FAU!')).toBeNull();
  });
});

describe('the choice the browser remembers', () => {
  it('starts as each page always was', () => {
    expect(shelfChoiceOf('notebooks', undefined)).toEqual({
      view: 'cards',
      order: 'name',
      reversed: false,
    });
    expect(shelfChoiceOf('community', undefined).order).toBe('updated');
  });

  it('keeps what was chosen, and drops what the page does not offer', () => {
    expect(shelfChoiceOf('models', { view: 'list', order: 'notes', reversed: true })).toEqual({
      view: 'list',
      order: 'notes',
      reversed: true,
    });
    // The community counts no notes, so that order falls back.
    expect(shelfChoiceOf('community', { view: 'list', order: 'notes', reversed: true })).toEqual({
      view: 'list',
      order: 'updated',
      reversed: true,
    });
    expect(shelfChoiceOf('notebooks', { view: 'tiles', order: 7 })).toEqual({
      view: 'cards',
      order: 'name',
      reversed: false,
    });
  });
});
