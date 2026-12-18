import { describe, expect, it } from 'vitest';

import type { RawMaterial } from '@/lib/api/hooks/useRawMaterials';
import {
  PROCESS_MATERIALS,
  catalogPricePerKg,
  currentMaterialIn,
  initialMaterialGroup,
  materialPickerQuery,
} from '@/lib/features/material-picker-query';

describe('Material Database group dropdown', () => {
  it("starts on the selected process's materials, or on All Groups without a process", () => {
    expect(initialMaterialGroup('Sand Casting')).toBe(PROCESS_MATERIALS);
    expect(initialMaterialGroup(null)).toBe('');
  });

  it("asks for the process's materials", () => {
    expect(
      materialPickerQuery({ processGroup: 'Sand Casting', group: PROCESS_MATERIALS }),
    ).toEqual({ limit: 1000, processGroup: 'Sand Casting' });
  });

  it('asks for every material on All Groups', () => {
    expect(materialPickerQuery({ processGroup: 'Sand Casting', group: '' })).toEqual({
      limit: 1000,
    });
  });

  it('asks for one group when a group is chosen (the process does not narrow it further)', () => {
    expect(
      materialPickerQuery({ processGroup: 'Sand Casting', group: 'Aluminium' }),
    ).toEqual({ limit: 1000, materialGroup: 'Aluminium' });
  });

  it('keeps the class filter and the search', () => {
    expect(
      materialPickerQuery({
        processGroup: 'Machining',
        group: PROCESS_MATERIALS,
        materialClass: 'Non-Ferrous',
        search: '6061',
      }),
    ).toEqual({
      limit: 1000,
      processGroup: 'Machining',
      materialClass: 'Non-Ferrous',
      search: '6061',
    });
  });
});

describe('Material Database: the current material', () => {
  const row = (id: string, material: string, materialGrade?: string) =>
    ({ id, material, materialGrade }) as RawMaterial;
  const items = [
    row('cu', 'Generic 0.5ozCu', 'Generic 0.5ozCu'),
    row('ti', 'Generic Titanium', 'Ti-6Al-4V'),
    row('al', 'Aluminum', 'AA6061-T6'),
  ];

  it('finds the row whose label is the Material Grade, whatever its case and spaces', () => {
    expect(currentMaterialIn(items, 'Generic Titanium Ti-6Al-4V')?.id).toBe('ti');
    expect(currentMaterialIn(items, '  generic titanium ti-6al-4v ')?.id).toBe('ti');
    expect(currentMaterialIn(items, 'AA6061-T6')?.id).toBe('al');
  });

  it('finds it by grade or by name alone, and nothing for an empty or unknown grade', () => {
    expect(currentMaterialIn(items, 'Ti-6Al-4V')?.id).toBe('ti');
    expect(currentMaterialIn(items, 'Aluminum')?.id).toBe('al');
    expect(currentMaterialIn(items, '')).toBeUndefined();
    expect(currentMaterialIn(items, 'Inconel 718')).toBeUndefined();
  });
});

describe("Material Database: prices in the part's currency", () => {
  it('converts a dollar price to rupees at the rate the cost uses', () => {
    expect(catalogPricePerKg(11.45, { code: 'INR', symbol: '₹', fromUsd: 93.93 })).toBe(
      '₹1,075',
    );
    expect(catalogPricePerKg(0.48, { code: 'INR', symbol: '₹', fromUsd: 93.93 })).toBe(
      '₹45.09',
    );
  });

  it('shows dollars when the part has no display currency yet, and nothing for no price', () => {
    expect(catalogPricePerKg(11.45, null)).toBe('$11.45');
    expect(
      catalogPricePerKg(null, { code: 'INR', symbol: '₹', fromUsd: 93.93 }),
    ).toBeNull();
  });
});
