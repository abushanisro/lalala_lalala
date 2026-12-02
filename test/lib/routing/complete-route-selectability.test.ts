import { describe, expect, it } from 'vitest';

import type { ProcessLineCost, RouteResultDto } from '@/lib/api/hooks/useBOMItems';
import { MANUAL_OVERRIDE_NOTE, completeRouteSelectability } from '@/lib/routing/complete-route-selectability';

type Route = Parameters<typeof completeRouteSelectability>[0];

const line = { process: '3 Axis Mill', machineClass: '3_axis_mill', hourlyRate: 20, totalCost: 384.12, cycleTimeMin: 13.1 } as ProcessLineCost;
const capability = (warnings: string[]): RouteResultDto['capability'] =>
  ({ cuttingCapable: warnings.length === 0, pressBrakeCapable: true, overallCapable: warnings.length === 0, confidence: 'high', estimatedTonnage: null, reasonCodes: [], warnings });

function route(over: Partial<Route> = {}): Route {
  return { isFeasible: true, processLines: [line], warnings: [], capability: capability([]), compatibility: null, ...over };
}

const NEEDS_5_AXIS = 'Features need a 5 axis mill or higher: 1 oblique setup (a 3 or 4 axis mill takes none).';
const LATHE_GAP = '2 Axis Lathe cannot make this part: the machining catalog gives it no Rounding (40 × Edge), Chamfering (6 × Edge).';

describe('which complete routes manual routing can set', () => {
  it('sets a route the engine recommends, with nothing to add', () => {
    expect(completeRouteSelectability(route())).toEqual({ selectable: true, note: null });
  });

  // The report: a 3 Axis Mill priced at 384.12 could not be picked because the part has one oblique setup. The engineer decides.
  it('sets a priced route on a machine the engine finds not capable, and says it is an override', () => {
    expect(completeRouteSelectability(route({ isFeasible: false, capability: capability([NEEDS_5_AXIS]) }))).toEqual({ selectable: true, note: MANUAL_OVERRIDE_NOTE });
  });

  it('sets a priced route whose process lacks an operation in the catalog, as an override too', () => {
    const compatibility = { status: 'incompatible', incompatibilities: [], notAssessed: [], warnings: [] } as unknown as NonNullable<Route['compatibility']>;
    expect(completeRouteSelectability(route({ compatibility }))).toEqual({ selectable: true, note: MANUAL_OVERRIDE_NOTE });
  });

  // The row of a route that is not feasible already shows its reason: the note does not repeat it.
  it('does not set a route with no operation priced', () => {
    const unpriced = route({ isFeasible: false, processLines: [], capability: capability([LATHE_GAP]) });
    expect(completeRouteSelectability(unpriced)).toEqual({ selectable: false, note: 'Not priced, so it cannot be set.' });
  });

  // A router can make the part but the reference has no feed table to time it: feasible, unpriced, and its reason is only in this note.
  it('gives the reason on a route that is feasible but not priced', () => {
    const router = route({ processLines: [], capability: capability([]), warnings: ['The reference holds no router feed table.'] });
    expect(completeRouteSelectability(router)).toEqual({ selectable: false, note: 'Not priced, so it cannot be set: The reference holds no router feed table.' });
    expect(completeRouteSelectability(route({ processLines: [] })).note).toBe('Not priced, so it cannot be set: no operation of it could be priced for this part');
  });
});
