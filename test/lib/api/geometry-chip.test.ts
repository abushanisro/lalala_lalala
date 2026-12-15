import { describe, expect, it } from 'vitest';

import { costGeometryText, geometryChip, type GeometryState } from '@/lib/api/drawing-models';

const built = (over: Partial<NonNullable<GeometryState['reconstruction']>> = {}): GeometryState => ({
  state: 'reconstructed', says: 'Built from the drawing and verified against it.',
  reconstruction: {
    buildId: 'm1', validation: 'verified', builder: 'd3b_3', verifier: 'd3v_2', unit: 'mm', unitConverted: false, approvedBy: null, approvedAt: null,
    adoptedAt: '2026-12-10T10:00:00.000Z', fromCurrentDrawing: true, ...over,
  },
});

describe("the words a part's page shows for its geometry", () => {
  it('a CAD model and a drawing alone are said plainly, and nothing asks for attention', () => {
    expect(geometryChip({ state: 'native', says: "The customer's own CAD model.", reconstruction: null })).toEqual({ label: 'CAD model', detail: "The customer's own CAD model.", attention: false });
    expect(geometryChip({ state: 'drawing_only', says: 'No 3D model: read and costed from the drawing.', reconstruction: null })).toEqual({ label: 'Drawing only', detail: 'No 3D model: read and costed from the drawing.', attention: false });
  });

  it('a part with neither, and a state not read yet, show nothing', () => {
    expect(geometryChip({ state: 'none', says: 'No 3D model and no drawing.', reconstruction: null })).toBeNull();
    expect(geometryChip(undefined)).toBeNull();
    expect(geometryChip(null)).toBeNull();
  });

  it('a model built from the drawing says how it was validated, with its builder and checker behind it', () => {
    expect(geometryChip(built())).toEqual({ label: 'Model from drawing: verified', detail: 'Built from the drawing and verified against it. Builder d3b_3, checker d3v_2.', attention: false });
    const approved = geometryChip({ ...built({ validation: 'approved', approvedBy: { id: 'u', name: 'R. Engineer' }, approvedAt: '2026-12-11T08:30:00.000Z' }), says: 'Built from the drawing, approved by R. Engineer on 2026-12-11.' });
    expect(approved).toMatchObject({ label: 'Model from drawing: approved', attention: false });
    expect(approved?.detail).toContain('approved by R. Engineer on 2026-12-11');
  });

  it('sizes converted from inches are said', () => {
    expect(geometryChip(built({ unit: 'inch', unitConverted: true }))?.detail).toContain('Its sizes were converted from inches.');
  });

  it('asks for attention when the record does not support the model, or the drawing was replaced since', () => {
    expect(geometryChip(built({ validation: 'unsupported' }))).toMatchObject({ label: 'Model from drawing: not validated', attention: true });
    const stale = geometryChip(built({ fromCurrentDrawing: false }));
    expect(stale?.attention).toBe(true);
    expect(stale?.detail).toContain("The part's drawing was replaced since");
  });
});

describe('what a saved cost says of the geometry it was made from', () => {
  it('names the state kept with the cost', () => {
    expect(costGeometryText({ state: 'native', says: "The customer's own CAD model.", reconstruction: null })).toEqual({ text: 'Costed from the CAD model', detail: "The customer's own CAD model.", attention: false });
    expect(costGeometryText({ state: 'drawing_only', says: 'No 3D model: read and costed from the drawing.', reconstruction: null })?.text).toBe('Costed from the drawing (no 3D model)');
    expect(costGeometryText(built())?.text).toBe('Costed from a model built from the drawing: verified');
    expect(costGeometryText(built({ validation: 'approved' }))?.text).toBe('Costed from a model built from the drawing: approved');
    expect(costGeometryText(built({ validation: 'unsupported' }))).toMatchObject({ text: 'Costed from a model built from the drawing: not validated', attention: true });
  });

  it('says nothing for a cost applied before the state was recorded, or for a part with neither a model nor a drawing', () => {
    expect(costGeometryText(undefined)).toBeNull();
    expect(costGeometryText({ state: 'none', says: 'No 3D model and no drawing.', reconstruction: null })).toBeNull();
  });
});
