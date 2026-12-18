import { BadRequestException } from '@nestjs/common';

import { featureInstances } from '../../../modules/bom-items/costing/shared/tolerance/feature-tolerances';
import { FeatureToleranceService } from '../../../modules/bom-items/services/feature-tolerance.service';
import { fakeClient } from '../../support/fake-db-client';

import type { DatabaseService } from '../../../common/database/database.service';

const GRAPH = {
  feature_graph_v2: {
    features: [
      {
        id: 'h',
        feature_type: 'SimpleHole',
        occurrences: [
          { face_ids: [2], source_face_stable_ids: ['s2'] },
          { face_ids: [3], source_face_stable_ids: ['s3'] },
        ],
      },
      {
        id: 'p',
        feature_type: 'PlanarFace',
        occurrences: [{ face_ids: [0], source_face_stable_ids: ['s0'] }],
      },
    ],
  },
};
const [HOLE_1, HOLE_2, FACE] = featureInstances(GRAPH.feature_graph_v2).map(
  (instance) => instance.key!,
) as [string, string, string];

describe("the tolerances entered on a part's features", () => {
  const service = (rows: unknown[] = []) => {
    const db = fakeClient((call) => ({
      data:
        call.op !== 'select'
          ? null
          : call.table === 'bom_items'
            ? {
                id: 'item-1',
                organization_id: 'org-1',
                feature_graph: GRAPH,
                scenario_overrides: null,
              }
            : rows,
      error: null,
    }));
    const database = { getUserClient: () => db.client } as unknown as DatabaseService;
    return {
      db,
      tolerances: new FeatureToleranceService(database, {} as never, {} as never),
    };
  };
  const written = (db: ReturnType<typeof service>['db']) =>
    db.calls.filter((call) => call.op !== 'select');

  it("are read as the part's own rows, without one of a category that is no tolerance", async () => {
    const { tolerances } = service([
      { feature_key: HOLE_1, category: 'diamTolerance', value: '0.01' },
      { feature_key: FACE, category: 'flatness', value: 0.05 },
      { feature_key: FACE, category: 'colour', value: 1 },
    ]);
    await expect(tolerances.entered('item-1', 'their-token')).resolves.toEqual([
      { featureKey: HOLE_1, category: 'diamTolerance', value: 0.01 },
      { featureKey: FACE, category: 'flatness', value: 0.05 },
    ]);
  });

  it("are entered on several features in one write, each with its feature's kind, and returned to Auto feature by feature", async () => {
    const { db, tolerances } = service();
    await tolerances.setEntered(
      'item-1',
      [
        { featureKey: HOLE_1, category: 'diamTolerance', value: 0.01 },
        { featureKey: HOLE_2, category: 'diamTolerance', value: 0.01 },
        { featureKey: FACE, category: 'flatness', value: null },
        { featureKey: FACE, category: 'roughness', value: null },
      ],
      'their-token',
    );
    const [upsert, clear, ...rest] = written(db);
    expect(rest).toEqual([]);
    expect(upsert).toMatchObject({ table: 'feature_tolerances', op: 'upsert' });
    expect(upsert!.payload).toEqual(
      [HOLE_1, HOLE_2].map((feature_key) => ({
        bom_item_id: 'item-1',
        organization_id: 'org-1',
        feature_key,
        feature_type: 'SimpleHole',
        category: 'diamTolerance',
        value: 0.01,
        updated_at: expect.any(String) as string,
      })),
    );
    expect(clear).toMatchObject({
      table: 'feature_tolerances',
      op: 'delete',
      filters: [
        ['bom_item_id', 'item-1'],
        ['feature_key', FACE],
        ['category', ['flatness', 'roughness']],
      ],
    });
  });

  it('write nothing when one of them names no feature of the part, or is no tolerance', async () => {
    const good = { featureKey: HOLE_1, category: 'diamTolerance', value: 0.01 };
    for (const [bad, said] of [
      [
        { featureKey: 'SimpleHole:gone', category: 'diamTolerance', value: 0.01 },
        /^No feature SimpleHole:gone on this item/,
      ],
      [
        { featureKey: HOLE_2, category: 'colour', value: 0.01 },
        /unknown tolerance category "colour"/,
      ],
      [
        { featureKey: HOLE_2, category: 'diamTolerance', value: 0 },
        /diamTolerance must be a positive number or null \(Auto\)/,
      ],
      [
        { featureKey: HOLE_2, category: 'diamTolerance', value: '0.01' },
        /diamTolerance must be a positive number or null \(Auto\)/,
      ],
    ] as const) {
      const { db, tolerances } = service();
      await expect(
        tolerances.setEntered('item-1', [good, bad], 'their-token'),
      ).rejects.toThrow(said);
      await expect(
        tolerances.setEntered('item-1', [good, bad], 'their-token'),
      ).rejects.toBeInstanceOf(BadRequestException);
      expect(written(db)).toEqual([]);
    }
  });

  it('of one feature are set as the Tolerance Editor sends them, and a feature the part does not have is refused even with nothing to set', async () => {
    const { db, tolerances } = service();
    const view = { features: [] } as never;
    jest.spyOn(tolerances, 'get').mockResolvedValue(view);
    await expect(
      tolerances.setFeature(
        'item-1',
        HOLE_1,
        { diamTolerance: 0.02, positionTolerance: null },
        'their-token',
      ),
    ).resolves.toBe(view);
    expect(written(db).map((call) => call.op)).toEqual(['upsert', 'delete']);
    await expect(
      tolerances.setFeature('item-1', 'SimpleHole:gone', {}, 'their-token'),
    ).rejects.toThrow(/^No feature SimpleHole:gone on this item/);
  });
});
