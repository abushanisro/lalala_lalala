import {
  catalogGapSummary,
  machiningCatalogCompatibility,
  workTheMachineCanMake,
} from '../../../../../../modules/bom-items/costing/machining/operation/catalog-compatibility';
import { resolveCanonicalOperation } from '../../../../../../modules/bom-items/costing/machining/process/canonical-operation';
import { readMachiningMemoryCsv } from '../real-reference-tables';

const CATALOG = readMachiningMemoryCsv('operations_full__operations.csv').map(
  (r) => r['processName']!,
);

const feature = (feature_type: string, operation: string, n: number) => ({
  id: `${feature_type}-${n}`,
  feature_type,
  variant: 'default',
  canonical_operation: `${operation} // ${feature_type}`,
  occurrences: Array(n).fill({}),
});
const PART = [
  feature('Edge', 'Rounding', 32),
  feature('SimpleHole', 'Tapping', 8),
  feature('SimpleHole', 'Drilling', 5),
  feature('PocketV2', 'Rough Milling', 16),
  feature('Keyway', 'Obround Slot Milling', 1),
  feature('Slot', 'Groove Milling', 6),
  feature('PlanarFace', 'Fine Finish Milling', 19),
  feature('CurvedWall', 'Contouring', 4),
  feature('CurvedSurface', 'Contouring', 8),
];

describe('machiningCatalogCompatibility: what a machine can make, read from the reference catalog', () => {
  it.each(['3 Axis Mill', '4 Axis Mill', '5 Axis Mill'])(
    '%s makes every feature of the part',
    (process) => {
      expect(machiningCatalogCompatibility(PART, CATALOG, process)).toMatchObject({
        status: 'compatible',
        incompatibilities: [],
      });
    },
  );

  it('a 2 axis lathe cannot: it has no milling operation for pockets, faces, the keyway or the curved surfaces', () => {
    const v = machiningCatalogCompatibility(PART, CATALOG, '2 Axis Lathe')!;
    expect(v.status).toBe('incompatible');
    expect(v.incompatibilities.map((i) => i.featureType)).toEqual(
      expect.arrayContaining(['PocketV2', 'PlanarFace', 'Keyway', 'CurvedWall']),
    );
    expect(v.incompatibilities.find((i) => i.featureType === 'PocketV2')).toMatchObject({
      count: 16,
      kind: 'not_in_process_vocabulary',
      reason:
        '2 Axis Lathe has no "Rough Milling // PocketV2" operation in the machining catalog',
    });
  });

  it('MillTurn contours with its live tooling (the catalog calls it Mill Contouring) but has no edge rounding, so it is ruled out by the 32 rounded edges alone', () => {
    const v = machiningCatalogCompatibility(PART, CATALOG, 'MillTurn')!;
    expect(v.incompatibilities.map((i) => i.featureType)).toEqual(['Edge']);
    expect(
      machiningCatalogCompatibility(
        PART.filter((f) => f.feature_type !== 'Edge'),
        CATALOG,
        'MillTurn',
      )!.status,
    ).toBe('compatible');
  });

  it('an operation that is a step of a compound feature counts (Rounding // SimpleHole : Rounding // Edge)', () => {
    expect(
      machiningCatalogCompatibility(
        [feature('Edge', 'Rounding', 1)],
        ['X:Rounding//SimpleHole:Rounding//Edge'],
        'X',
      )!.status,
    ).toBe('compatible');
  });

  it('says why in one sentence: each operation the machine lacks, with the features that need it', () => {
    const v = machiningCatalogCompatibility(PART, CATALOG, '2 Axis Lathe')!;
    const sentence = catalogGapSummary('2 Axis Lathe', PART, v.incompatibilities);
    expect(sentence).toMatch(
      /^2 Axis Lathe cannot make this part: the machining catalog gives it no /,
    );
    expect(sentence).toContain('Rough Milling (16 × PocketV2)');
    expect(sentence).toContain('Obround Slot Milling (1 × Keyway)');
    expect(sentence).toContain('Rounding (32 × Edge)');
    expect(sentence.match(/2 Axis Lathe/g)).toHaveLength(1);
  });

  describe('a keyway, labelled as the analysis labels it (canonical-operation.ts)', () => {
    const keyway = (family: 'milling' | 'turning') => [
      {
        id: 'Keyway-1',
        feature_type: 'Keyway',
        variant: 'default',
        canonical_operation: resolveCanonicalOperation('Keyway', 'default', family)!,
        occurrences: [{}, {}],
      },
    ];

    it.each([
      '3 Axis Mill',
      '4 Axis Mill',
      '5 Axis Mill',
      '3 Axis Lathe',
      '3 Axis Bar Feed Lathe with Sub Spindle',
      'MillTurn',
      'Simultaneous Turning',
    ])(
      '%s mills it: the catalog gives it the operation the keyway is costed by',
      (process) => {
        for (const family of ['milling', 'turning'] as const) {
          expect(
            machiningCatalogCompatibility(keyway(family), CATALOG, process),
          ).toMatchObject({ status: 'compatible', incompatibilities: [] });
        }
      },
    );

    it.each(['2 Axis Lathe', '2 Axis Bar Feed Lathe with Sub Spindle'])(
      '%s cannot: the catalog gives it no milling operation for a keyway',
      (process) => {
        const v = machiningCatalogCompatibility(keyway('turning'), CATALOG, process)!;
        expect(v.incompatibilities).toEqual([
          expect.objectContaining({
            featureType: 'Keyway',
            count: 2,
            reason: `${process} has no "Obround Slot Milling // Keyway" operation in the machining catalog`,
          }),
        ]);
      },
    );

    it('an analysis stored with the earlier label "Rough Milling" still rules out the 3 axis bar feed lathe and Simultaneous Turning: the catalog gives them no Rough Milling for a keyway', () => {
      const storedEarlier = [feature('Keyway', 'Rough Milling', 2)];
      for (const process of [
        '3 Axis Bar Feed Lathe with Sub Spindle',
        'Simultaneous Turning',
      ]) {
        expect(
          machiningCatalogCompatibility(storedEarlier, CATALOG, process)!.status,
        ).toBe('incompatible');
      }
    });
  });

  describe('a flat, labelled as the analysis labels it (canonical-operation.ts)', () => {
    const flats = (family: 'milling' | 'turning') => [
      {
        id: 'Flat-default_c2',
        feature_type: 'Flat',
        variant: 'default',
        canonical_operation: resolveCanonicalOperation('Flat', 'default', family)!,
        occurrences: [{}, {}],
      },
    ];

    it.each(['3 Axis Mill', '4 Axis Mill', '5 Axis Mill', '3 Axis Lathe', 'MillTurn'])(
      '%s mills them: the catalog gives it Rough Milling of a flat in its setup',
      (process) => {
        for (const family of ['milling', 'turning'] as const) {
          expect(
            machiningCatalogCompatibility(flats(family), CATALOG, process),
          ).toMatchObject({ status: 'compatible', incompatibilities: [] });
        }
      },
    );

    it.each([
      '2 Axis Lathe',
      '2 Axis Bar Feed Lathe with Sub Spindle',
      '3 Axis Bar Feed Lathe with Sub Spindle',
      'Simultaneous Turning',
    ])('%s cannot: the catalog gives it no operation on a flat', (process) => {
      const v = machiningCatalogCompatibility(flats('turning'), CATALOG, process)!;
      expect(v.incompatibilities).toEqual([
        expect.objectContaining({
          featureType: 'Flat',
          count: 2,
          reason: `${process} has no "Rough Milling // Flat" operation in the machining catalog`,
        }),
      ]);
      expect(catalogGapSummary(process, flats('turning'), v.incompatibilities)).toBe(
        `${process} cannot make this part: the machining catalog gives it no Rough Milling (2 × Flat).`,
      );
    });

    it("a step of the setup counts only as that machine's own step", () => {
      expect(
        machiningCatalogCompatibility(
          flats('turning'),
          ['X:Setup:Rough Milling//Flat'],
          'X',
        )!.status,
      ).toBe('compatible');
      expect(
        machiningCatalogCompatibility(
          flats('turning'),
          ['X:Setup:Rough Milling//Flat'],
          'Y',
        )!.status,
      ).toBe('incompatible');
    });
  });

  it('gives no verdict without a catalog or without a feature that states its operation', () => {
    expect(machiningCatalogCompatibility(PART, null, '3 Axis Mill')).toBeNull();
    expect(
      machiningCatalogCompatibility([{ feature_type: 'Edge' }], CATALOG, '3 Axis Mill'),
    ).toBeNull();
  });
});

describe("workTheMachineCanMake: the part's work without what a machine has no operation for", () => {
  const verdict = (process: string) => {
    const v = machiningCatalogCompatibility(PART, CATALOG, process);
    if (!v) throw new Error(`no verdict for ${process}`);
    return v;
  };
  const lathe = verdict('2 Axis Lathe');
  const unmade = new Set(lathe.incompatibilities.flatMap((i) => i.featureIds));
  const op = (name: string, feature?: { id: string; type: string; count?: number }) => ({
    name,
    timeSec: 10,
    ...(feature
      ? {
          featureIds: [feature.id],
          cadFeatureType: feature.type,
          count: feature.count ?? 1,
        }
      : {}),
  });
  const HOLES = { id: 'SimpleHole-5', type: 'SimpleHole', count: 5 };
  const OPERATIONS = [
    op('Facing'),
    op('Bulk Milling'),
    op('Rough Milling', { id: 'PocketV2-16', type: 'PocketV2' }),
    op('Rounding', { id: 'Edge-32', type: 'Edge' }),
    op('Center Drilling', HOLES),
    op('Drilling', HOLES),
    op('Chamfering', HOLES),
    op('Tapping', { id: 'SimpleHole-8', type: 'SimpleHole' }),
  ];
  const THREADS = [
    {
      size: 'M6',
      count: 8,
      occurrences: Array(8).fill({ featureId: 'SimpleHole-8' }) as {
        featureId: string;
      }[],
    },
  ];

  it('the catalog gives a 2 axis lathe the holes of this part, and not its pockets or rounded edges', () => {
    expect(unmade.has('PocketV2-16')).toBe(true);
    expect(unmade.has('Edge-32')).toBe(true);
    expect(unmade.has('SimpleHole-5')).toBe(false);
    expect(unmade.has('SimpleHole-8')).toBe(false);
  });

  it('a 2 axis lathe drills and taps the holes: the milling of the stock, of the ruled-out features and the hole chamfers are left out', () => {
    const made = workTheMachineCanMake(
      lathe,
      CATALOG,
      '2 Axis Lathe',
      OPERATIONS,
      THREADS,
    );
    expect(made.operations?.map((o) => o.name)).toEqual([
      'Center Drilling',
      'Drilling',
      'Tapping',
    ]);
    expect(made.threads).toEqual(THREADS);
    expect(made.leftOut).toEqual([
      'Facing',
      'Bulk Milling',
      'Chamfering (SimpleHole) x 5',
    ]);
  });

  it('a 3 axis lathe mills with live tools: it keeps the facing and the bulk milling its catalog gives it', () => {
    const lathe3 = verdict('3 Axis Lathe');
    const made = workTheMachineCanMake(
      lathe3,
      CATALOG,
      '3 Axis Lathe',
      OPERATIONS,
      THREADS,
    );
    expect(made.operations?.map((o) => o.name)).toEqual(
      expect.arrayContaining(['Facing', 'Bulk Milling', 'Drilling']),
    );
    expect(made.leftOut).not.toContain('Bulk Milling');
  });

  it('a machine that makes every feature keeps every operation and thread', () => {
    const mill = verdict('3 Axis Mill');
    const made = workTheMachineCanMake(mill, CATALOG, '3 Axis Mill', OPERATIONS, THREADS);
    expect(made).toEqual({ operations: OPERATIONS, threads: THREADS, leftOut: [] });
  });

  it('keeps an operation whose name the catalog gives no machine: it is not a catalog operation', () => {
    const made = workTheMachineCanMake(
      lathe,
      CATALOG,
      '2 Axis Lathe',
      [op('Perimeter Milling with Drop-off'), op('Not In Any Catalog')],
      [],
    );
    expect(made.operations?.map((o) => o.name)).toContain('Not In Any Catalog');
  });

  it('a thread group loses the holes of the features ruled out, and goes when none is left', () => {
    const ruledOut = {
      incompatibilities: [{ featureIds: ['hole-a'] }],
    } as unknown as Parameters<typeof workTheMachineCanMake>[0];
    const threads = [
      {
        size: 'M6',
        count: 3,
        occurrences: [
          { featureId: 'hole-a' },
          { featureId: 'hole-b' },
          { featureId: 'hole-b' },
        ],
      },
      { size: 'M8', count: 1, occurrences: [{ featureId: 'hole-a' }] },
      { size: 'M10', count: 2 },
    ];
    expect(
      workTheMachineCanMake(ruledOut, CATALOG, '2 Axis Lathe', undefined, threads),
    ).toEqual({
      operations: undefined,
      leftOut: [],
      threads: [
        {
          size: 'M6',
          count: 2,
          occurrences: [{ featureId: 'hole-b' }, { featureId: 'hole-b' }],
        },
        { size: 'M10', count: 2 },
      ],
    });
  });

  it('a machine with no Tapping in its catalog taps nothing, and says so', () => {
    const made = workTheMachineCanMake(
      { incompatibilities: [] },
      ['X:Drilling//SimpleHole', 'Y:Tapping//SimpleHole'],
      'X',
      [],
      THREADS,
    );
    expect(made).toEqual({ operations: [], threads: [], leftOut: ['Tapping x 8'] });
  });
});
