import { describe, expect, it } from 'vitest';

import {
  MOLDING_ROUTE_KEY,
  moldingRouteOf,
  moldingRoutePatch,
} from '@/lib/routing/molding-route-of-process';
import { MOLDING_APPLY_ROUTE_IDS } from '@/lib/routing/molding-route-selectability';

describe('the route a named molding process means', () => {
  it('is the route of each process of Plastic Molding that has one of its own, however the name is cased', () => {
    expect(moldingRouteOf('Plastic Molding', 'Vacuum Casting')).toBe('im-vacuum-casting');
    expect(moldingRouteOf('Plastic Molding', 'structural foam molding')).toBe(
      'im-structural-foam-molding',
    );
    expect(moldingRouteOf('Plastic Molding', 'Compression Molding')).toBe(
      'im-compression-molding',
    );
    expect(moldingRouteOf('Plastic Molding', ' Reaction Injection Molding ')).toBe(
      'im-reaction-injection-molding',
    );
  });

  it('is none for Injection Molding (the cost engine chooses its press), for no process, and for another group', () => {
    expect(moldingRouteOf('Plastic Molding', 'Injection Molding')).toBeNull();
    expect(moldingRouteOf('Plastic Molding', null)).toBeNull();
    expect(moldingRouteOf('Plastic Molding', undefined)).toBeNull();
    expect(moldingRouteOf('Casting', 'Vacuum Casting')).toBeNull();
    expect(moldingRouteOf(null, 'Vacuum Casting')).toBeNull();
  });

  it('gives the scenario the chosen route under the key the costing reads, or nothing', () => {
    expect(MOLDING_ROUTE_KEY).toBe('moldingRoute');
    expect(moldingRoutePatch('Plastic Molding', 'Vacuum Casting')).toEqual({
      moldingRoute: 'im-vacuum-casting',
    });
    expect(moldingRoutePatch('Plastic Molding', 'Injection Molding')).toEqual({});
    expect(moldingRoutePatch('Machining', 'Turning')).toEqual({});
  });

  it('names only routes that are other molding processes, never an injection tier', () => {
    for (const process of [
      'Vacuum Casting',
      'Structural foam molding',
      'Compression Molding',
      'Reaction Injection Molding',
    ]) {
      expect(moldingRouteOf('Plastic Molding', process)).toMatch(
        /^im-(vacuum-casting|structural-foam-molding|compression-molding|reaction-injection-molding)$/,
      );
    }
    for (const process of [
      'Structural foam molding',
      'Compression Molding',
      'Reaction Injection Molding',
    ])
      expect(
        MOLDING_APPLY_ROUTE_IDS.has(moldingRouteOf('Plastic Molding', process)!),
      ).toBe(true);
  });
});
