import { describe, expect, it } from 'vitest';

import type { HeldTolerance } from '@/lib/api/hooks/useFeatureTolerances';
import {
  GDT_CATEGORY_BY_KEY,
  finerEffect,
  heldStart,
  heldText,
  typedAgainstHeld,
} from '@/lib/features/gdt-categories';

const meta = (key: HeldTolerance['category']) => GDT_CATEGORY_BY_KEY.get(key)!;
const diameter: HeldTolerance = {
  category: 'diamTolerance',
  best: 0.0375,
  worst: 0.24,
  unit: 'mm',
  grade: { best: 11, worst: 15 },
};
const position: HeldTolerance = {
  category: 'positionTolerance',
  best: 0.075,
  worst: 0.48,
  unit: 'mm',
  grade: { best: 11, worst: 15 },
};
const roughness: HeldTolerance = {
  category: 'roughness',
  best: 1.6,
  worst: 6.3,
  unit: 'um',
  grade: null,
};

describe('what Auto amounts to in the Tolerance Editor', () => {
  it("is what the feature's process holds, written with the category's sign and unit and the grades behind it", () => {
    expect(heldText(meta('diamTolerance'), diameter, 'Drilling')).toBe(
      '±0.24 mm (Drilling, IT15; down to ±0.0375 needs no other operation)',
    );
    expect(heldText(meta('positionTolerance'), position, 'Drilling')).toBe(
      '0.48 mm (Drilling, IT15; down to 0.075 needs no other operation)',
    );
    expect(heldText(meta('roughness'), roughness, 'Drilling')).toBe(
      '6.3 µm (Drilling; down to 1.6 needs no other operation)',
    );
  });

  it('is one value where the finest and the coarsest are the same, and keeps a figure to four digits', () => {
    expect(
      heldText(
        meta('flatness'),
        {
          category: 'flatness',
          best: 0.05,
          worst: 0.05,
          unit: 'mm',
          grade: { best: 9, worst: 9 },
        },
        'Milling Fine',
      ),
    ).toBe('0.05 mm (Milling Fine, IT9)');
    expect(
      heldText(
        meta('roughnessRz'),
        { category: 'roughnessRz', best: 7.2, worst: 28.349999, unit: 'um', grade: null },
        'Drilling',
      ),
    ).toBe('28.35 µm (Drilling; down to 7.2 needs no other operation)');
  });

  it('gives a Manual field the coarsest value the process holds to start from', () => {
    expect(heldStart(diameter)).toBe('0.24');
    expect(heldStart(roughness)).toBe('6.3');
  });

  it('says whether a typed value is one the process holds or a finer one, and nothing while none is typed', () => {
    expect(typedAgainstHeld('0.24', diameter)).toBe('held');
    expect(typedAgainstHeld('0.0375', diameter)).toBe('held');
    expect(typedAgainstHeld('0.03', diameter)).toBe('finer');
    expect(typedAgainstHeld('0.8', roughness)).toBe('finer');
    for (const none of ['', '  ', 'abc', '0', '-1'])
      expect(typedAgainstHeld(none, diameter)).toBeNull();
  });

  it("says what a finer value leads to as the part's process treats it: priced, or listed for review", () => {
    expect(finerEffect('priced')).toEqual({
      rule: 'selects a finishing operation, and the cost follows.',
      typed: 'a finishing operation is selected for this feature.',
    });
    expect(finerEffect('none').rule).toMatch(/listed for review/);
  });
});
