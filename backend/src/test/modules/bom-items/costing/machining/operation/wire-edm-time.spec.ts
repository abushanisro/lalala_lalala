import {
  areaRateAt,
  cutPathMm,
  cutsFor,
  wireEdmTechOf,
  wireEdmTime,
  type WireEdmTech,
} from '../../../../../../modules/bom-items/costing/machining/operation/wire-edm-time';

const SPECS = {
  source: 'published typical',
  material: 'hardened tool steel',
  wire: '0.25 mm brass',
  area_rate_mm2_min: [
    [10, 150],
    [20, 180],
    [30, 180],
    [50, 130],
    [100, 80],
    [150, 50],
    [200, 30],
    [300, 18],
    [400, 12],
  ],
  skim_feed_ratio: [0.5, 0.35],
  threading_s: 12,
};
const TECH = wireEdmTechOf(SPECS) as WireEdmTech;

describe('wire EDM time from the machine technology table', () => {
  it('reads the table kept in the machine specs, and refuses one it cannot use', () => {
    expect(TECH.areaRate[0]).toEqual([10, 150]);
    expect(TECH.threadingS).toBe(12);
    expect(wireEdmTechOf(null)).toBeNull();
    expect(wireEdmTechOf({ ...SPECS, area_rate_mm2_min: [] })).toBeNull();
    expect(wireEdmTechOf({ ...SPECS, threading_s: 0 })).toBeNull();
  });

  it('interpolates the area rate between thicknesses and holds the end values beyond them', () => {
    expect(areaRateAt(TECH, 40)).toBeCloseTo(155, 6);
    expect(areaRateAt(TECH, 5)).toBe(150);
    expect(areaRateAt(TECH, 500)).toBe(12);
  });

  it('chooses the cuts by the finish the part asks for (Mitsubishi MV catalogue points)', () => {
    expect(cutsFor(null).cuts).toBe(2);
    expect(cutsFor(3.2).cuts).toBe(1);
    expect(cutsFor(1.6).cuts).toBe(2);
    expect(cutsFor(0.8).cuts).toBe(3);
    expect(cutsFor(0.4).cuts).toBe(4);
  });

  it('cuts a slit along its length and a wider slot round its outline', () => {
    expect(cutPathMm({ lengthMm: 40, widthMm: 0.3 }).pathMm).toBe(40);
    expect(cutPathMm({ lengthMm: 40, widthMm: null }).pathMm).toBe(40);
    expect(cutPathMm({ lengthMm: 40, widthMm: 10 }).pathMm).toBeCloseTo(
      2 * 30 + Math.PI * 10,
      9,
    );
  });

  it('times the rough cut by area, each skim by its own feed, and threads a closed slot from a start hole', () => {
    const path = 60 + Math.PI * 10;
    const roughFeed = 130 / 50;
    const rough = (path / roughFeed) * 60;
    const skim = (path / (roughFeed * 0.5)) * 60;
    const t = wireEdmTime(
      [
        {
          label: 's',
          lengthMm: 40,
          widthMm: 10,
          thicknessMm: 50,
          opening: 'closed',
          count: 2,
        },
      ],
      1.6,
      TECH,
    );
    expect(t.cuts).toBe(2);
    expect(t.groups[0]!.roughS).toBeCloseTo(rough, 6);
    expect(t.groups[0]!.skimS).toHaveLength(1);
    expect(t.groups[0]!.skimS[0]).toBeCloseTo(skim, 6);
    expect(t.partThreadingS).toBe(0);
    expect(t.totalS).toBeCloseTo(2 * (rough + skim + 12), 6);
  });

  it('threads the wire once for a part whose slots are all open at an edge, and repeats the last skim ratio', () => {
    const t = wireEdmTime(
      [
        {
          label: 's',
          lengthMm: 20,
          widthMm: 0.3,
          thicknessMm: 20,
          opening: 'open',
          count: 1,
        },
      ],
      0.4,
      TECH,
    );
    const feed = 180 / 20;
    expect(t.cuts).toBe(4);
    expect(t.groups[0]!.skimS.map((s) => Math.round(s))).toEqual(
      [20 / (feed * 0.5), 20 / (feed * 0.35), 20 / (feed * 0.35)].map((m) =>
        Math.round(m * 60),
      ),
    );
    expect(t.partThreadingS).toBe(12);
    expect(t.totalS).toBeCloseTo(t.groups[0]!.eachS + 12, 6);
  });
});
