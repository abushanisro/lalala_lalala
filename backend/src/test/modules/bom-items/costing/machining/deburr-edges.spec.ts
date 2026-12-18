import {
  burrEdgeLength,
  burrEdgesOf,
} from '../../../../../modules/bom-items/costing/machining/deburr-edges';

describe('the edges of a machined part that carry a burr', () => {
  const edges = {
    sharp_edge_length_mm: 655,
    outside_edge_length_mm: 505,
    inside_corner_length_mm: 150,
    outside_edge_length_by_angle_mm: {
      30: 0,
      60: 0,
      90: 400,
      120: 40,
      150: 10,
      180: 50,
      unknown: 5,
    },
  };

  it('are read from the analysis: the outside edges by angle and the inside corners', () => {
    expect(burrEdgesOf(edges)).toEqual({
      outsideByAngleMm: { 30: 0, 60: 0, 90: 400, 120: 40, 150: 10, 180: 50, unknown: 5 },
      insideCornerMm: 150,
    });
  });

  it('are not stated by an analysis made before they were measured apart', () => {
    expect(burrEdgesOf({ sharp_edge_length_mm: 655 })).toBeNull();
    expect(burrEdgesOf(null)).toBeNull();
    expect(burrEdgesOf(undefined)).toBeNull();
    expect(burrEdgesOf({ outside_edge_length_by_angle_mm: [1, 2] })).toBeNull();
  });

  it('a length that is no number counts as none', () => {
    expect(
      burrEdgesOf({
        outside_edge_length_by_angle_mm: { 90: '12', 120: -3, 150: Number.NaN },
        inside_corner_length_mm: 'x',
      }),
    ).toEqual({ outsideByAngleMm: { 90: 0, 120: 0, 150: 0 }, insideCornerMm: 0 });
  });

  it('what is deburred is the outside edges up to the cut-off angle, and those whose angle was not measured', () => {
    const read = burrEdgesOf(edges);
    if (!read) throw new Error('the analysis states its burr edges');
    expect(burrEdgeLength(read, 150)).toEqual({
      deburredMm: 455,
      bluntMm: 50,
      insideMm: 150,
    });
    expect(burrEdgeLength(read, 100)).toEqual({
      deburredMm: 405,
      bluntMm: 100,
      insideMm: 150,
    });
    expect(burrEdgeLength(read, 180)).toEqual({
      deburredMm: 505,
      bluntMm: 0,
      insideMm: 150,
    });
  });

  it('with no cut-off on file every outside edge is deburred', () => {
    const read = burrEdgesOf(edges);
    if (!read) throw new Error('the analysis states its burr edges');
    expect(burrEdgeLength(read, null)).toEqual({
      deburredMm: 505,
      bluntMm: 0,
      insideMm: 150,
    });
  });
});
