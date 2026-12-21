import { describe, expect, it } from 'vitest';

import {
  compositesOverrideCount,
  parsePlyCount,
  plyGroups,
  routeOptionText,
} from '@/lib/costing/composites-view';
import { compositesRouteKeyOf } from '@/lib/routing/composites-route-id';

describe('the composites Cost Guide', () => {
  it('lists each route with its plies, layup time and machine, material and total in the factory currency', () => {
    expect(
      routeOptionText(
        {
          route: 'fiber_placement',
          label: 'Automated fiber placement · autoclave cure',
          complete: true,
          totalCost: 6111.09,
          reason: null,
          plies: 98,
          layupMin: 78.77,
          layupMachine: 'AFP 2m x 1m',
          totalMin: 198.35,
          materialCost: 791.98,
        },
        '₹',
      ),
    ).toBe(
      'Automated fiber placement · autoclave cure · 98 plies · layup 1.31 h on AFP 2m x 1m · material ₹791.98 · ₹6111.09',
    );
    expect(
      routeOptionText(
        {
          route: 'tape_layup',
          label: 'Automated tape layup',
          complete: false,
          totalCost: null,
          reason: 'a honeycomb core is placed by hand',
        },
        '₹',
      ),
    ).toBe('Automated tape layup · a honeycomb core is placed by hand');
  });

  it('lists the ply stack by the region the plies cover: the whole part, then each drop-off', () => {
    const plies = [
      ...Array.from({ length: 8 }, (_, i) => ({
        index: i + 1,
        areaMm2: 60000,
        perimeterMm: 1000,
        level: 0,
      })),
      ...Array.from({ length: 4 }, (_, i) => ({
        index: i + 9,
        areaMm2: 10000,
        perimeterMm: 400,
        level: 1,
      })),
    ];
    expect(plyGroups(plies)).toEqual([
      { level: 0, count: 8, areaMm2: 60000 },
      { level: 1, count: 4, areaMm2: 10000 },
    ]);
  });

  it("takes a whole, positive ply count, or an empty field for the laminate's own", () => {
    expect(parsePlyCount('')).toBeNull();
    expect(parsePlyCount('12')).toBe(12);
    expect(parsePlyCount('2.5')).toBe('invalid');
    expect(parsePlyCount('0')).toBe('invalid');
  });

  it("counts the settings set over the engine's, not the route picked in the Workflow Builder", () => {
    expect(
      compositesOverrideCount({
        compositesPlyCount: 10,
        compositesCore: 'none',
        compositesRoute: 'tape_layup',
      }),
    ).toBe(2);
    expect(compositesOverrideCount({})).toBe(0);
  });

  it('a composites route id names its route key; any other route has none', () => {
    expect(compositesRouteKeyOf('composites-tape_layup')).toBe('tape_layup');
    expect(compositesRouteKeyOf('forging-closed_die_press')).toBeUndefined();
    expect(compositesRouteKeyOf('composites-')).toBeUndefined();
  });
});
