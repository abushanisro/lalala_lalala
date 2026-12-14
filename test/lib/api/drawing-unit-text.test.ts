import { describe, expect, it } from 'vitest';

import { drawingUnitText } from '@/lib/api/drawing-models';

describe('what the page says of the unit of a solid built from a drawing', () => {
  it('says nothing for millimetres that are confirmed, or for a solid with no unit record', () => {
    expect(drawingUnitText({ unit: 'mm', status: 'stated', converted: false, confirmed: true, why: 'The drawing states millimetres (t4)' })).toBeNull();
    expect(drawingUnitText(null)).toBeNull();
    expect(drawingUnitText(undefined)).toBeNull();
  });

  it('says that the sizes were converted for a drawing in inches', () => {
    expect(drawingUnitText({ unit: 'inch', status: 'stated', converted: true, confirmed: true, why: 'The drawing states inches (t4)' }))
      .toBe('Dimensioned in inches: every size of this model is converted to millimetres (25.4 mm to the inch).');
  });

  it("says in the engine's words what an engineer must confirm, converted or not", () => {
    expect(drawingUnitText({ unit: null, status: 'unknown', converted: false, confirmed: false, why: 'The drawing does not state its unit, and it states no scale' }))
      .toBe('Unit to confirm: The drawing does not state its unit, and it states no scale.');
    expect(drawingUnitText({ unit: 'inch', status: 'inferred', converted: true, confirmed: false, why: null }))
      .toBe('Unit to confirm: the drawing does not say what unit its numbers are in.');
  });
});
