import { describe, expect, it } from 'vitest';

import { costGeometryText, geometryChip } from '@/lib/api/geometry-state';

describe("the words a part's page shows for its geometry", () => {
  it('a CAD model and a drawing alone are said plainly', () => {
    expect(
      geometryChip({ state: 'native', says: "The customer's own CAD model." }),
    ).toEqual({ label: 'CAD model', detail: "The customer's own CAD model." });
    expect(
      geometryChip({
        state: 'drawing_only',
        says: 'No 3D model: read and costed from the drawing.',
      }),
    ).toEqual({
      label: 'Drawing only',
      detail: 'No 3D model: read and costed from the drawing.',
    });
  });

  it('a part with neither, and a state not read yet, show nothing', () => {
    expect(
      geometryChip({ state: 'none', says: 'No 3D model and no drawing.' }),
    ).toBeNull();
    expect(geometryChip(undefined)).toBeNull();
    expect(geometryChip(null)).toBeNull();
  });
});

describe('what a saved cost says of the geometry it was made from', () => {
  it('names the state kept with the cost', () => {
    expect(
      costGeometryText({ state: 'native', says: "The customer's own CAD model." }),
    ).toEqual({
      text: 'Costed from the CAD model',
      detail: "The customer's own CAD model.",
    });
    expect(
      costGeometryText({
        state: 'drawing_only',
        says: 'No 3D model: read and costed from the drawing.',
      })?.text,
    ).toBe('Costed from the drawing (no 3D model)');
  });

  it('still says so for a cost that was made from a solid built from the drawing', () => {
    expect(
      costGeometryText({
        state: 'reconstructed',
        says: 'Built from the drawing and verified against it.',
      }),
    ).toEqual({
      text: 'Costed from a model built from the drawing',
      detail: 'Built from the drawing and verified against it.',
    });
  });

  it('says nothing for a cost applied before the state was recorded, or for a part with neither a model nor a drawing', () => {
    expect(costGeometryText(undefined)).toBeNull();
    expect(
      costGeometryText({ state: 'none', says: 'No 3D model and no drawing.' }),
    ).toBeNull();
  });
});
