import {
  BULK_CAVITY_MIN_WIDTH_MM,
  stockExcess,
  withoutBulkCavities,
} from '../../../../../../modules/bom-items/costing/machining/operation/stock-excess';

const pocket = (mm3: number, ...extents: number[]) => ({
  material_removed_mm3: mm3,
  extents_mm: extents,
});

describe('withoutBulkCavities', () => {
  it('takes a pocket wider than twice the roughing cutter in both plan directions out of the features, with its volume', () => {
    const features = [
      {
        feature_type: 'PocketV2',
        occurrences: [pocket(900_000, 684, 311, 0), pocket(210_000, 207, 64, 0)],
      },
    ];
    const r = withoutBulkCavities(features);
    expect(r.cavities).toBe(1);
    expect(r.cavityMm3).toBe(900_000);
    expect((r.kept[0] as { occurrences: unknown[] }).occurrences).toHaveLength(1);
  });

  it('judges a stepped hole by its widest step and a simple hole by its diameter', () => {
    const features = [
      {
        feature_type: 'MultiStepHole',
        occurrences: [
          {
            material_removed_mm3: 98_000_000,
            steps: [
              { diameter_mm: 625, depth_mm: 1 },
              { diameter_mm: 620, depth_mm: 318 },
            ],
          },
          { material_removed_mm3: 3_590, steps: [{ diameter_mm: 27.8, depth_mm: 2.8 }] },
        ],
      },
      {
        feature_type: 'SimpleHole',
        diameter_mm: 654,
        occurrences: [{ material_removed_mm3: 34_000 }],
      },
      {
        feature_type: 'SimpleHole',
        diameter_mm: 12.7,
        occurrences: [{ material_removed_mm3: 900 }],
      },
    ];
    const r = withoutBulkCavities(features);
    expect(r.cavities).toBe(2);
    expect(r.cavityMm3).toBe(98_034_000);
    expect(r.kept).toHaveLength(2);
  });

  it('keeps a wide cavity that states no volume or no width, and leaves features without occurrences alone', () => {
    const features = [
      {
        feature_type: 'PocketV2',
        occurrences: [{ extents_mm: [700, 700, 0] }, { material_removed_mm3: 5e6 }],
      },
      { feature_type: 'Edge', occurrences: [{ material_removed_mm3: 0 }] },
      { feature_type: 'Other' },
    ];
    const r = withoutBulkCavities(features);
    expect(r.cavities).toBe(0);
    expect(r.kept).toEqual(features);
  });

  it('leaves a cavity at the limit width out of bulk only below it', () => {
    const at = withoutBulkCavities([
      {
        feature_type: 'PocketV2',
        occurrences: [pocket(1e6, 300, BULK_CAVITY_MIN_WIDTH_MM, 0)],
      },
    ]);
    const under = withoutBulkCavities([
      {
        feature_type: 'PocketV2',
        occurrences: [pocket(1e6, 300, BULK_CAVITY_MIN_WIDTH_MM - 1, 0)],
      },
    ]);
    expect(at.cavities).toBe(1);
    expect(under.cavities).toBe(0);
  });

  it('adds the cavities to the stock Bulk Milling removes', () => {
    const features = [
      { feature_type: 'PocketV2', occurrences: [pocket(4e6, 400, 300, 0)] },
    ];
    const { kept, cavityMm3 } = withoutBulkCavities(features);
    expect(cavityMm3).toBe(4e6);
    const excess = stockExcess({ pieceMm3: 10e6, partMm3: 2e6, featureRemovedMm3: 0 });
    expect(excess.excessMm3).toBe(8e6);
    expect(kept).toHaveLength(0);
  });
});
