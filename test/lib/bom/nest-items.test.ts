import { describe, expect, it } from 'vitest';

import { moneyOf, shownCostOf } from '@/lib/bom/item-cost';
import { nestItems } from '@/lib/bom/nest-items';

describe('nestItems', () => {
  const rows = [
    { id: 'p2', name: 'Bracket', parentItemId: 'a', sortOrder: 2 },
    { id: 'a', name: 'Liner', sortOrder: 0 },
    { id: 'p1', name: 'Bearing', parentItemId: 'a', sortOrder: 1 },
    { id: 's', name: 'Drive', parentItemId: 'a', sortOrder: 3 },
    { id: 'p3', name: 'Shaft', parentItemId: 's' },
  ];

  it("puts each item under its parent, in the BOM's own order, and keeps every field of it", () => {
    const tree = nestItems(rows);
    expect(tree.map((n) => n.id)).toEqual(['a']);
    expect(tree[0]?.children.map((n) => n.name)).toEqual(['Bearing', 'Bracket', 'Drive']);
    expect(tree[0]?.children[2]?.children.map((n) => n.id)).toEqual(['p3']);
    expect(tree[0]?.name).toBe('Liner');
  });

  it('leaves the rows it was given as they are', () => {
    nestItems(rows);
    expect(rows.every((row) => !('children' in row))).toBe(true);
  });

  it('shows an item whose parent is not in the list, or that names itself, at the top: nothing is left out', () => {
    const tree = nestItems([
      { id: 'x', parentItemId: 'gone' },
      { id: 'y', parentItemId: 'y' },
      { id: 'z', parentItemId: null },
    ]);
    expect(tree.map((n) => n.id).sort()).toEqual(['x', 'y', 'z']);
    expect(nestItems([])).toEqual([]);
  });
});

describe('the cost an item shows', () => {
  it("is its computed cost in that cost's currency, else its bought price with none", () => {
    expect(
      shownCostOf({ computedCost: 14.92, computedCostCurrency: 'USD', unitCost: 3 }),
    ).toEqual({ amount: 14.92, currency: 'USD' });
    expect(shownCostOf({ computedCost: 0, unitCost: 3 })).toEqual({
      amount: 3,
      currency: undefined,
    });
    expect(shownCostOf({})).toEqual({ amount: undefined, currency: undefined });
  });

  it("is written with its currency's symbol, as a bare number without one, and not at all without an amount", () => {
    expect(moneyOf(279.137018, 'USD')).toBe('$279.14');
    expect(moneyOf(1234.5)).toBe(
      (1234.5).toLocaleString(undefined, {
        minimumFractionDigits: 2,
        maximumFractionDigits: 2,
      }),
    );
    expect(moneyOf(undefined, 'USD')).toBeUndefined();
  });
});
