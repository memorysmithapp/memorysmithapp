import { describe, expect, it } from 'vitest';
import {
  FIRST_ATTRIBUTE_SLOT,
  GRAPH_SLOTS,
  KIND_SLOT,
  freeAttributeSlot,
  slotToken,
} from './graph-colors';

describe('the colours of the notebook graph (#502, #641)', () => {
  it('gives the kinds the list from the green on, the same in every notebook', () => {
    expect(slotToken(KIND_SLOT.folder)).toBe('--palette-3');
    expect(slotToken(KIND_SLOT.file)).toBe('--palette-4');
    expect(slotToken(KIND_SLOT.table)).toBe('--palette-5');
    expect(slotToken(KIND_SLOT.dashboard)).toBe('--palette-6');
  });

  it('gives the attributes the next ones, and ink once the list ran out', () => {
    expect(freeAttributeSlot([])).toBe(FIRST_ATTRIBUTE_SLOT);
    expect(freeAttributeSlot([FIRST_ATTRIBUTE_SLOT])).toBe(FIRST_ATTRIBUTE_SLOT + 1);
    expect(slotToken(FIRST_ATTRIBUTE_SLOT)).toBe('--palette-7');
    expect(slotToken(GRAPH_SLOTS - 1)).toBe('--palette-12');
    expect(slotToken(GRAPH_SLOTS)).toBe('--palette-none');
    expect(slotToken(-1)).toBe('--palette-none');
  });
});
