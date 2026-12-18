import { describe, expect, it } from 'vitest';

import type { CostRegion } from '@/lib/mhr/hr-rates-display';
import {
  costRegionPatch,
  regionInScenario,
  savedCostRegion,
} from '@/lib/scenario/cost-region';

const region = (name: string, isDefault = false): CostRegion => ({
  location: 'Testland',
  region: name,
  name: `${name} city`,
  state: name,
  cluster: name,
  isDefault,
  currency: 'INR',
  electricityPerKwh: 10,
  rentPerM2Month: 200,
  asOf: null,
});
const north = region('North');
const east = region('East', true);
const south = region('South');
const regions = [north, east, south];

describe('the region a part page shows', () => {
  it('is the pick, else the saved one, else the default, else the first', () => {
    expect(regionInScenario(regions, 'South', 'North')?.region).toBe('South');
    expect(regionInScenario(regions, null, 'North')?.region).toBe('North');
    expect(regionInScenario(regions, null, null)?.region).toBe('East');
    expect(regionInScenario([region('North'), region('South')], null, null)?.region).toBe(
      'North',
    );
  });

  it('falls through a name that is not a region of the factory, and is none for a factory with no regions', () => {
    expect(regionInScenario(regions, 'Elsewhere', 'Nowhere')?.region).toBe('East');
    expect(regionInScenario([], 'North', 'North')).toBeNull();
  });
});

describe('the region a saved scenario names', () => {
  it('is its costRegion as text, or none', () => {
    expect(savedCostRegion({ costRegion: ' North ' })).toBe('North');
    expect([
      savedCostRegion({ costRegion: '' }),
      savedCostRegion({ costRegion: 3 }),
      savedCostRegion({}),
      savedCostRegion(null),
      savedCostRegion(undefined),
    ]).toEqual([null, null, null, null, null]);
  });
});

describe('what an apply writes for the region', () => {
  it('is nothing when the shown region is the saved one', () => {
    expect(costRegionPatch(north, 'North')).toBeNull();
    expect(costRegionPatch(east, null)).toBeNull();
    expect(costRegionPatch(null, null)).toBeNull();
  });

  it('is the name of a region other than the default', () => {
    expect(costRegionPatch(south, null)).toEqual({ costRegion: 'South' });
    expect(costRegionPatch(south, 'North')).toEqual({ costRegion: 'South' });
  });

  it('clears the saved name for the default region and for a factory with no regions', () => {
    expect(costRegionPatch(east, 'North')).toEqual({ costRegion: null });
    expect(costRegionPatch(null, 'North')).toEqual({ costRegion: null });
  });
});
