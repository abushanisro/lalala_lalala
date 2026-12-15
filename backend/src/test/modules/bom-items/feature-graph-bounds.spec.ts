import { BadRequestException } from '@nestjs/common';
import { assertFeatureGraphBounds, MAX_FEATURE_GRAPH_LIST } from '../../../modules/bom-items/feature-graph-bounds';
import { cleaningFeatures, MAX_CLEANING_ENTRIES } from '../../../modules/bom-items/costing/additive/feature-cleaning';
import { turnedGrooveGroups } from '../../../modules/bom-items/costing/machining/operation/turned-grooves';
import { planStations, MAX_STATION_OPS } from '../../../modules/bom-items/costing/multi-spindle/multi-spindle-stations';

const big = (n: number, make: (i: number) => unknown = (i) => i) => Array.from({ length: n }, (_, i) => make(i));

describe('assertFeatureGraphBounds', () => {
  it('accepts a real-sized graph and non-graphs', () => {
    expect(() => assertFeatureGraphBounds({ feature_graph_v2: { features: big(500, () => ({ occurrences: big(200, () => ({ face_ids: [1, 2, 3] })) })) } })).not.toThrow();
    expect(() => assertFeatureGraphBounds(null)).not.toThrow();
    expect(() => assertFeatureGraphBounds([1, 2])).not.toThrow();
  });
  it.each([
    ['features', { feature_graph_v2: { features: big(MAX_FEATURE_GRAPH_LIST + 1, () => ({})) } }],
    ['occurrences', { machining_features: { feature_graph_v2: { features: [{ occurrences: big(MAX_FEATURE_GRAPH_LIST + 1, () => ({})) }] } } }],
    ['face ids', { feature_graph_v2: { features: [{ occurrences: [{ face_ids: big(MAX_FEATURE_GRAPH_LIST + 1) }] }] } }],
    ['holes', { summary: { additiveBuild: { holes: big(MAX_FEATURE_GRAPH_LIST + 1, () => ({})), voids: [] } } }],
    ['voids', { summary: { additiveBuild: { holes: [], voids: big(MAX_FEATURE_GRAPH_LIST + 1, () => ({})) } } }],
  ])('refuses too many %s', (_n, graph) => {
    expect(() => assertFeatureGraphBounds(graph)).toThrow(BadRequestException);
  });
});

describe('hot loops over a stored graph stay bounded', () => {
  it('cleaning reads at most MAX_CLEANING_ENTRIES holes and voids, all of a real build', () => {
    const hole = (i: number) => ({ id: `h${i}`, feature_type: 'SimpleHole', diameter_mm: 5, depth_mm: 10 });
    expect(cleaningFeatures({ holes: big(30, hole), voids: [] })).toHaveLength(30);
    expect(cleaningFeatures({ holes: big(MAX_CLEANING_ENTRIES + 500, hole), voids: [] })).toHaveLength(MAX_CLEANING_ENTRIES);
  });

  it('groove face ids are deduplicated in linear time, in first-seen order', () => {
    const ids = big(200_000);
    const start = Date.now();
    const [g] = turnedGrooveGroups([{ feature_type: 'Ring', variant: 'groove', id: 'f', diameter_mm: 20, occurrences: [{ depth_mm: 1, width_mm: 2, face_ids: [...ids, ...ids, 7.5] }] }]);
    expect(Date.now() - start).toBeLessThan(2000);
    expect(g.faceIds).toEqual(ids);
    expect(g.grooves).toBe(1);
  });

  it('the station plan refuses more operations than any real part has, and plans a real one', () => {
    const layout = { spindles: 6, od: [1, 2, 3, 4, 5, 6], end: [1, 2, 3, 4, 5, 6], live: [1, 2, 3, 4, 5, 6], back: [6] };
    const times = { toolPositioningSec: 0.9, partEjectSec: 1 };
    const ops = (n: number): Parameters<typeof planStations>[0] => big(n, (i) => ({ name: `Drilling ${i}`, seconds: 3, slide: 'end' as const })) as Parameters<typeof planStations>[0];
    const start = Date.now();
    expect(planStations(ops(MAX_STATION_OPS + 1), layout, times)).toHaveProperty('missing');
    expect(Date.now() - start).toBeLessThan(1000);
    expect(planStations(ops(12), layout, times)).not.toHaveProperty('missing');
  });
});
