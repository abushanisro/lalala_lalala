import {
  appliedIsOlder,
  regionCostLines,
  regionNamed,
  regionOfPart,
  type RegionChoice,
} from '../../../modules/cost-studio/part-region';

const region = (
  key: string,
  name: string,
  state: string,
  cluster: string,
  isDefault = false,
): RegionChoice => ({ region: key, name, state, cluster, isDefault });
const PUNE = region(
  'West',
  'Pune (West state)',
  'West state',
  'Pune (Chakan, Bhosari)',
  true,
);
const HOSUR = region('Hosur', 'Hosur (South state)', 'South state', 'Hosur (SIPCOT)');
const CHENNAI = region(
  'South state',
  'Chennai (South state)',
  'South state',
  'Chennai (Ambattur, Oragadam)',
);
const REGIONS = [PUNE, HOSUR, CHENNAI];

describe('the region a person names', () => {
  it('is the one written as its key or its name, in any case', () => {
    expect(regionNamed(REGIONS, 'Hosur')).toBe(HOSUR);
    expect(regionNamed(REGIONS, 'hosur (south state)')).toBe(HOSUR);
    expect(regionNamed(REGIONS, ' WEST ')).toBe(PUNE);
    expect(regionNamed(REGIONS, 'South State')).toBe(CHENNAI);
  });

  it('is the one region whose name, state or cluster holds every word said', () => {
    expect(regionNamed(REGIONS, 'pune')).toBe(PUNE);
    expect(regionNamed(REGIONS, 'Chakan')).toBe(PUNE);
    expect(regionNamed(REGIONS, 'chennai south')).toBe(CHENNAI);
  });

  it('is none when no region or more than one fits: it is never picked for the person', () => {
    expect(regionNamed(REGIONS, 'south')).toBeNull();
    expect(regionNamed(REGIONS, 'Delhi')).toBeNull();
    expect(regionNamed(REGIONS, 'hos')).toBeNull();
    expect(regionNamed(REGIONS, '  ')).toBeNull();
    expect(regionNamed([], 'Hosur')).toBeNull();
  });
});

describe('the region a part is costed in', () => {
  it("is the one its scenario names, else its country's default; none for a country with no regions", () => {
    expect(regionOfPart(REGIONS, 'Hosur')).toBe(HOSUR);
    expect(regionOfPart(REGIONS, null)).toBe(PUNE);
    expect(regionOfPart(REGIONS, 'Texas')).toBe(PUNE);
    expect(regionOfPart([], 'Hosur')).toBeNull();
  });
});

describe("a part's cost region by region", () => {
  const cost = (r: RegionChoice, process: number | null) => ({ region: r, process });

  it('puts the cheapest first, sets each against the region the part is costed in, and carries the applied cost over by that difference', () => {
    const lines = regionCostLines(
      [cost(PUNE, 15), cost(HOSUR, 13.5), cost(CHENNAI, 14)],
      PUNE,
      100,
    );
    expect(
      lines.map((l) => [l.region.region, l.own, l.againstOwn, l.costPerPart]),
    ).toEqual([
      ['Hosur', false, -1.5, 98.5],
      ['South state', false, -1, 99],
      ['West', true, 0, 100],
    ]);
  });

  it("puts a region with no cost last, with no difference and no cost; gives none when the part's own region or its applied cost is missing", () => {
    expect(
      regionCostLines(
        [cost(CHENNAI, null), cost(PUNE, 15), cost(HOSUR, 16)],
        HOSUR,
        50,
      ).map((l) => [l.region.region, l.againstOwn, l.costPerPart]),
    ).toEqual([
      ['West', -1, 49],
      ['Hosur', 0, 50],
      ['South state', null, null],
    ]);
    expect(
      regionCostLines([cost(PUNE, 15), cost(HOSUR, null)], HOSUR, 50).map((l) => [
        l.againstOwn,
        l.costPerPart,
      ]),
    ).toEqual([
      [null, null],
      [null, null],
    ]);
    expect(
      regionCostLines([cost(PUNE, 15), cost(HOSUR, 14)], PUNE, null).map((l) => [
        l.againstOwn,
        l.costPerPart,
      ]),
    ).toEqual([
      [-1, null],
      [0, null],
    ]);
  });

  it('orders regions of one cost by name', () => {
    expect(
      regionCostLines([cost(PUNE, 15), cost(CHENNAI, 15)], null, 1).map(
        (l) => l.region.region,
      ),
    ).toEqual(['South state', 'West']);
  });

  it('knows an applied cost from before the rates changed: its process cost is not what the engines give now, beyond a hundredth', () => {
    expect([
      appliedIsOlder(161.05, 161.05),
      appliedIsOlder(161.9, 161.05),
      appliedIsOlder(146.17, 293.59),
      appliedIsOlder(0.004, 0),
    ]).toEqual([false, false, true, false]);
    expect([appliedIsOlder(null, 5), appliedIsOlder(5, null)]).toEqual([false, false]);
  });
});
