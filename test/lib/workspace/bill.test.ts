import { describe, expect, it } from 'vitest';

import { billOf } from '@/lib/workspace/bill';
import type { WorkspacePart } from '@/lib/workspace/workspace';

const part = (itemId: string, over: Partial<WorkspacePart> = {}): WorkspacePart => ({
  itemId,
  projectId: 'P1',
  bomId: 'B1',
  file: `${itemId}.png`,
  costed: false,
  detail: '',
  ...over,
});

describe('the bill of material beside a chat', () => {
  it("names each part by its file until the BOM's records are read", () => {
    expect(billOf([part('I1'), part('I2', { costed: true })], 'B1', undefined)).toEqual({
      rows: [
        { itemId: 'I1', name: 'I1.png', about: '', costed: false, picture: null },
        { itemId: 'I2', name: 'I2.png', about: '', costed: true, picture: null },
      ],
      more: 0,
    });
  });

  it("tells each part's name, number, quantity and material from its record, the grade before the material as read", () => {
    const items = [
      {
        id: 'I1',
        name: ' MOUNTING BRACKET ',
        partNumber: 'TEST-BRKT-100',
        quantity: 2,
        material: 'AL 6061-T6',
        materialGrade: 'Aluminum, ANSI 6061',
        thumbnailUrl: 'https://files/i1.png',
      },
      { id: 'I2', name: 'COVER', quantity: 1200, material: 'ABS' },
    ];
    expect(billOf([part('I1', { costed: true }), part('I2')], 'B1', items).rows).toEqual([
      {
        itemId: 'I1',
        name: 'MOUNTING BRACKET',
        about: 'TEST-BRKT-100 · Qty 2 · Aluminum, ANSI 6061',
        costed: true,
        picture: 'https://files/i1.png',
      },
      {
        itemId: 'I2',
        name: 'COVER',
        about: 'Qty 1,200 · ABS',
        costed: false,
        picture: null,
      },
    ]);
  });

  it("lists the parts of the shown part's BOM only, in the conversation's order, and counts what else that BOM holds", () => {
    const parts = [part('I4', { bomId: 'B2' }), part('I1'), part('I2')];
    const items = [
      { id: 'I2', name: 'B' },
      { id: 'I1', name: 'A' },
      { id: 'I9', name: 'Imported from CAD' },
      { id: 'I8', name: 'Added on the BOM page' },
    ];
    const bill = billOf(parts, 'B1', items);
    expect(bill.rows.map((row) => row.name)).toEqual(['A', 'B']);
    expect(bill.more).toBe(2);
    expect(billOf(parts, 'B2', [{ id: 'I4', name: 'D' }])).toEqual({
      rows: [{ itemId: 'I4', name: 'D', about: '', costed: false, picture: null }],
      more: 0,
    });
  });

  it('leaves out what a record does not state, and falls back to the file for a record with no name', () => {
    expect(
      billOf([part('I1')], 'B1', [
        { id: 'I1', name: '  ', partNumber: ' ', quantity: 0, material: ' ' },
      ]).rows,
    ).toEqual([
      { itemId: 'I1', name: 'I1.png', about: '', costed: false, picture: null },
    ]);
  });
});
