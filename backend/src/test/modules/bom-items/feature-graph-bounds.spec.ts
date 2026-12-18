import { BadRequestException } from '@nestjs/common';
import {
  assertFeatureGraphBounds,
  boundedFeatureCount,
  MAX_FEATURE_GRAPH_LIST,
  MAX_PART_FEATURE_COUNT,
} from '../../../modules/bom-items/feature-graph-bounds';
import { validate } from 'class-validator';
import { plainToInstance } from 'class-transformer';
import { UpdateBOMItemDto } from '../../../modules/bom-items/dto/bom-items.dto';
import {
  holeGroupsOfFeatures,
  tappedHolesOfGraph,
} from '../../../modules/bom-items/costing/machining/feature-holes';
import {
  cleaningFeatures,
  MAX_CLEANING_ENTRIES,
} from '../../../modules/bom-items/costing/additive/feature-cleaning';
import { turnedGrooveGroups } from '../../../modules/bom-items/costing/machining/operation/turned-grooves';
import {
  planStations,
  MAX_STATION_OPS,
} from '../../../modules/bom-items/costing/multi-spindle/multi-spindle-stations';

const big = (n: number, make: (i: number) => unknown = (i) => i) =>
  Array.from({ length: n }, (_, i) => make(i));

describe('assertFeatureGraphBounds', () => {
  it('accepts a real-sized graph and non-graphs', () => {
    expect(() =>
      assertFeatureGraphBounds({
        feature_graph_v2: {
          features: big(500, () => ({
            occurrences: big(200, () => ({ face_ids: [1, 2, 3] })),
          })),
        },
      }),
    ).not.toThrow();
    expect(() => assertFeatureGraphBounds(null)).not.toThrow();
    expect(() => assertFeatureGraphBounds([1, 2])).not.toThrow();
  });
  it.each([
    [
      'features',
      { feature_graph_v2: { features: big(MAX_FEATURE_GRAPH_LIST + 1, () => ({})) } },
    ],
    [
      'occurrences',
      {
        machining_features: {
          feature_graph_v2: {
            features: [{ occurrences: big(MAX_FEATURE_GRAPH_LIST + 1, () => ({})) }],
          },
        },
      },
    ],
    [
      'face ids',
      {
        feature_graph_v2: {
          features: [{ occurrences: [{ face_ids: big(MAX_FEATURE_GRAPH_LIST + 1) }] }],
        },
      },
    ],
    [
      'holes',
      {
        summary: {
          additiveBuild: {
            holes: big(MAX_FEATURE_GRAPH_LIST + 1, () => ({})),
            voids: [],
          },
        },
      },
    ],
    [
      'voids',
      {
        summary: {
          additiveBuild: {
            holes: [],
            voids: big(MAX_FEATURE_GRAPH_LIST + 1, () => ({})),
          },
        },
      },
    ],
  ])('refuses too many %s', (_n, graph) => {
    expect(() => assertFeatureGraphBounds(graph)).toThrow(BadRequestException);
  });
});

describe('hot loops over a stored graph stay bounded', () => {
  it('cleaning reads at most MAX_CLEANING_ENTRIES holes and voids, all of a real build', () => {
    const hole = (i: number) => ({
      id: `h${i}`,
      feature_type: 'SimpleHole',
      diameter_mm: 5,
      depth_mm: 10,
    });
    expect(cleaningFeatures({ holes: big(30, hole), voids: [] })).toHaveLength(30);
    expect(
      cleaningFeatures({ holes: big(MAX_CLEANING_ENTRIES + 500, hole), voids: [] }),
    ).toHaveLength(MAX_CLEANING_ENTRIES);
  });

  it('groove face ids are deduplicated in linear time, in first-seen order', () => {
    const ids = big(200_000);
    const start = Date.now();
    const [g] = turnedGrooveGroups([
      {
        feature_type: 'Ring',
        variant: 'groove',
        id: 'f',
        diameter_mm: 20,
        occurrences: [{ depth_mm: 1, width_mm: 2, face_ids: [...ids, ...ids, 7.5] }],
      },
    ]);
    expect(Date.now() - start).toBeLessThan(2000);
    expect(g.faceIds).toEqual(ids);
    expect(g.grooves).toBe(1);
  });

  it('the station plan refuses more operations than any real part has, and plans a real one', () => {
    const layout = {
      spindles: 6,
      od: [1, 2, 3, 4, 5, 6],
      end: [1, 2, 3, 4, 5, 6],
      live: [1, 2, 3, 4, 5, 6],
      back: [6],
    };
    const times = { toolPositioningSec: 0.9, partEjectSec: 1 };
    const ops = (n: number): Parameters<typeof planStations>[0] =>
      big(n, (i) => ({
        name: `Drilling ${i}`,
        seconds: 3,
        slide: 'end' as const,
      })) as Parameters<typeof planStations>[0];
    const start = Date.now();
    expect(planStations(ops(MAX_STATION_OPS + 1), layout, times)).toHaveProperty(
      'missing',
    );
    expect(Date.now() - start).toBeLessThan(1000);
    expect(planStations(ops(12), layout, times)).not.toHaveProperty('missing');
  });
});

describe('hole and bend counts are bounded', () => {
  it('refuses a feature graph summary with a count above the limit', () => {
    expect(() =>
      assertFeatureGraphBounds({ summary: { holeCount: 2_000_000_000 } }),
    ).toThrow(BadRequestException);
    expect(() =>
      assertFeatureGraphBounds({ summary: { bendCount: MAX_PART_FEATURE_COUNT + 1 } }),
    ).toThrow(BadRequestException);
    expect(() =>
      assertFeatureGraphBounds({ summary: { holeCount: 400, bendCount: 60 } }),
    ).not.toThrow();
  });
  it('refuses holeCount and bendCount above the limit in the update body', async () => {
    const errs = async (b: object) =>
      (await validate(plainToInstance(UpdateBOMItemDto, b))).map((e) => e.property);
    expect(await errs({ holeCount: 2_000_000_000, bendCount: -1 })).toEqual(
      expect.arrayContaining(['holeCount', 'bendCount']),
    );
    expect(await errs({ holeCount: 40, bendCount: 8 })).toEqual([]);
  });
  it('clamps a count to a whole number in range before it sizes an array', () => {
    expect(boundedFeatureCount(2_000_000_000)).toBe(MAX_PART_FEATURE_COUNT);
    expect(boundedFeatureCount(-5)).toBe(0);
    expect(boundedFeatureCount(Number.NaN)).toBe(0);
    expect(boundedFeatureCount('abc')).toBe(0);
    expect(boundedFeatureCount(6.9)).toBe(6);
  });
});

describe('hole and thread grouping keeps every occurrence, in order', () => {
  it('groups holes of one diameter', () => {
    const hole = (i: number) => ({
      type: 'SimpleHole',
      variant: 'through',
      face_ids: [i],
      params: { diameter_mm: 5 },
    });
    const groups = holeGroupsOfFeatures(big(2000, hole) as never, (ids) => [
      { featureId: `f${ids?.[0]}`, occurrenceIndex: 0 },
    ]);
    expect(groups).toHaveLength(1);
    expect(groups[0].count).toBe(2000);
    expect(groups[0].occurrences?.map((o) => o.featureId).slice(0, 3)).toEqual([
      'f0',
      'f1',
      'f2',
    ]);
    expect(groups[0].occurrences).toHaveLength(2000);
  });
  it('groups tapped occurrences of one feature by size', () => {
    const occ = (i: number) => ({
      tapped: true,
      spec: i % 2 ? 'M4' : 'M6',
      hole_count: 1,
    });
    const out = tappedHolesOfGraph([
      { id: 'h1', feature_type: 'SimpleHole', occurrences: big(4000, occ) },
    ]);
    expect(out.map((e) => [e.size, e.count, e.occurrences?.length]).sort()).toEqual([
      ['M4', 2000, 2000],
      ['M6', 2000, 2000],
    ]);
    expect(out.find((e) => e.size === 'M6')?.occurrences?.slice(0, 2)).toEqual([
      { featureId: 'h1', occurrenceIndex: 0 },
      { featureId: 'h1', occurrenceIndex: 2 },
    ]);
  });
});
