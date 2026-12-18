import { describe, expect, it } from 'vitest';

import {
  CONFIGURED_START,
  NOWHERE,
  costRegionOfPlan,
  placeSaid,
  planAt,
  regionMeant,
  regionOfPlan,
  startIn,
} from '@/lib/intake/start-in';
import type { FactoryRegion } from '@/lib/scenario/cost-region';

const region = (key: string, name: string, isDefault = false): FactoryRegion => ({
  location: 'India',
  region: key,
  name,
  state: '',
  cluster: '',
  isDefault,
  currency: 'INR',
  electricityPerKwh: null,
  rentPerM2Month: null,
  asOf: null,
});
const PUNE = region('Maharashtra', 'Pune (Maharashtra)', true),
  HOSUR = region('Hosur', 'Hosur (Tamil Nadu)'),
  CHENNAI = region('Tamil Nadu', 'Chennai (Tamil Nadu)');
const REGIONS = [PUNE, HOSUR, CHENNAI];
const FACTORIES = [
  { location: 'India', code: 'INR' },
  { location: 'USA', code: 'USD' },
];

describe('where a new job starts', () => {
  it('is India in its default region (Pune, Maharashtra), in rupees, unless a deployment configures another place', () => {
    expect(CONFIGURED_START).toEqual({ location: 'India', region: '' });
    expect(startIn(FACTORIES, REGIONS)).toEqual({
      location: 'India',
      region: '',
      regionName: 'Pune (Maharashtra)',
      currency: 'INR',
    });
    expect(startIn(FACTORIES, REGIONS, { location: 'India', region: 'Hosur' })).toEqual({
      location: 'India',
      region: 'Hosur',
      regionName: 'Hosur (Tamil Nadu)',
      currency: 'INR',
    });
  });

  it("names no region for the country's default region, or for a region the country does not have: the default's rates are the cost's", () => {
    expect(startIn(FACTORIES, REGIONS, { location: 'India', region: 'Pune' })).toEqual({
      location: 'India',
      region: '',
      regionName: 'Pune (Maharashtra)',
      currency: 'INR',
    });
    expect(startIn(FACTORIES, REGIONS, { location: 'India', region: 'Texas' })).toEqual({
      location: 'India',
      region: '',
      regionName: 'Pune (Maharashtra)',
      currency: 'INR',
    });
    expect(startIn(FACTORIES, [], { location: 'USA', region: '' })).toEqual({
      location: 'USA',
      region: '',
      regionName: '',
      currency: 'USD',
    });
  });

  it("is nowhere when the configured country is not one of the application's: the place is then asked, as before", () => {
    expect(startIn(FACTORIES, REGIONS, { location: 'ask', region: 'Hosur' })).toEqual(
      NOWHERE,
    );
    expect(startIn([], REGIONS)).toEqual(NOWHERE);
  });
});

describe('the region a name means', () => {
  it('is the one written as its key or its name, or whose name starts with the word', () => {
    expect(regionMeant(REGIONS, 'hosur')).toBe(HOSUR);
    expect(regionMeant(REGIONS, 'Chennai (Tamil Nadu)')).toBe(CHENNAI);
    expect(regionMeant(REGIONS, 'Tamil Nadu')).toBe(CHENNAI);
    expect(regionMeant(REGIONS, 'pune')).toBe(PUNE);
  });

  it('is none for a word no region starts with, and for nothing', () => {
    expect(regionMeant(REGIONS, 'nadu')).toBeNull();
    expect(regionMeant(REGIONS, '')).toBeNull();
    expect(regionMeant([], 'Hosur')).toBeNull();
  });
});

describe('the region a plan is costed in', () => {
  it("is the one it names when the country has it, else the country's default; none for a country with no regions", () => {
    expect(regionOfPlan({ region: 'Hosur' }, REGIONS)).toBe(HOSUR);
    expect(regionOfPlan({}, REGIONS)).toBe(PUNE);
    expect(regionOfPlan({ region: 'Texas' }, REGIONS)).toBe(PUNE);
    expect(regionOfPlan({ region: 'Hosur' }, [])).toBeNull();
  });

  it('is sent to the costing by its key; the default region and a country with none send nothing', () => {
    expect(costRegionOfPlan({ region: 'Hosur' }, REGIONS)).toBe('Hosur');
    expect(costRegionOfPlan({ region: 'Maharashtra' }, REGIONS)).toBeNull();
    expect(costRegionOfPlan({}, REGIONS)).toBeNull();
    expect(costRegionOfPlan({ region: 'Hosur' }, [])).toBeNull();
  });

  it('is written on a plan with its name, and taken off it for the default region or another country', () => {
    const plan = { projectName: 'P', location: 'India' };
    expect(planAt(plan, 'India', HOSUR)).toEqual({
      projectName: 'P',
      location: 'India',
      region: 'Hosur',
      regionName: 'Hosur (Tamil Nadu)',
    });
    expect(
      planAt(
        { ...plan, region: 'Hosur', regionName: 'Hosur (Tamil Nadu)' },
        'India',
        PUNE,
      ),
    ).toEqual({ projectName: 'P', location: 'India' });
    expect(
      planAt({ ...plan, region: 'Hosur', regionName: 'Hosur (Tamil Nadu)' }, 'USA', null),
    ).toEqual({ projectName: 'P', location: 'USA' });
  });

  it('is said with its country', () => {
    expect([
      placeSaid('India', 'Hosur (Tamil Nadu)'),
      placeSaid('USA', ''),
      placeSaid('USA', null),
    ]).toEqual(['India, Hosur (Tamil Nadu)', 'USA', 'USA']);
  });
});
