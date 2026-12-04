import { findRouteDataGaps } from '../../../../../modules/bom-items/costing/shared/core/engine-kernel';
import {
  resolveSecondarySelection,
  secondaryChargeSplit,
  secondaryProcessLine,
  SECONDARY_GROUP_LABEL,
  type SecondaryResultLike,
} from '../../../../../modules/bom-items/costing/shared/secondary-operations';

const drawing = { heat: ['Stress Relief'], surface: ['Anodize'], other: [] };

describe('secondary operations selection', () => {
  it('nothing saved: the drawing callouts are the selection', () => {
    expect(resolveSecondarySelection({}, drawing)).toEqual({ selection: drawing, source: 'drawing' });
    expect(resolveSecondarySelection(null, drawing).source).toBe('drawing');
  });

  it('a saved choice wins, including an empty one (the engineer unticked the drawing callout)', () => {
    const saved = { secondaryOperations: { heat: [], surface: ['Zinc Plating'], other: ['CMM Inspection'] } };
    expect(resolveSecondarySelection(saved, drawing)).toEqual({ selection: saved.secondaryOperations, source: 'scenario' });
  });

  it('a malformed saved value is not a choice', () => {
    expect(resolveSecondarySelection({ secondaryOperations: { heat: 'x' } }, drawing).source).toBe('drawing');
  });
});

describe('secondary operation as a quote line', () => {
  const costed: SecondaryResultLike = {
    process: 'Stress Relief', machineClass: 'heat_treat_stress_relief', status: 'costed', reason: 'priced by weight',
    machine: { id: 'm1', name: 'Oven', operators: 1 }, cycleTimeSec: 30, setupMin: 15,
    local: { machineRate: 20, laborRate: 30, costPerPart: 1.5 },
  };

  it('a costed result: its per-part cost, converted to the display currency, in its HR Rates group', () => {
    const line = secondaryProcessLine(costed, 'heat', 2, 25);
    expect(line.totalCost).toBe(3);
    expect(line.hourlyRate).toBe(40);
    expect(line.labourRate).toBe(60);
    expect(line.cycleTimeMin).toBe(0.5);
    expect(line.processGroup).toBe(SECONDARY_GROUP_LABEL.heat);
    expect(line.physicsGap).toBeUndefined();
  });

  it('a selected process the reference cannot cost is a named, uncosted line', () => {
    const line = secondaryProcessLine({ ...costed, status: 'gap', reason: 'no machine', local: { machineRate: null, laborRate: null, costPerPart: null } }, 'surface', 1, 25);
    expect(line.totalCost).toBe(0);
    expect(line.physicsGap).toBeDefined();
  });
});

// Reported on Rtp2 Mag2 Backframe: a route with Bead Blast selected could not be applied ("cycle time is
// unavailable"). Bead blast is a priced service (USD per m2, no machine time), costed at 0.2767 per part.
describe('a priced service (no machine time) is a per-part charge a route can be applied with', () => {
  const beadBlast: SecondaryResultLike = {
    process: 'Bead Blast', machineClass: 'surface_bead_blast', status: 'costed',
    reason: 'Priced per area from the reference machine rate (a priced service: no machine time).',
    machine: { id: 'm2', name: 'Default Bead Blast', operators: 1 }, cycleTimeSec: null, setupMin: null,
    local: { machineRate: 14, laborRate: 30, costPerPart: 0.2767 },
  };

  it('is marked as a per-part charge, so the apply does not ask for a cycle time', () => {
    const line = secondaryProcessLine(beadBlast, 'surface', 1, 25);
    expect(line.rateSource).toBe('consumable_allowance');
    expect(line.totalCost).toBeCloseTo(0.2767, 4);
    expect(findRouteDataGaps([line])).toEqual([]);
  });

  it('a costed line with machine time stays a machine-time line', () => {
    const line = secondaryProcessLine({ ...beadBlast, process: 'Dot Peen', cycleTimeSec: 40, setupMin: 5 }, 'surface', 1, 25);
    expect(line.rateSource).toBe('mhr_database');
    expect(findRouteDataGaps([line])).toEqual([]);
  });

  it('a priced service with no price is still a gap', () => {
    const line = secondaryProcessLine({ ...beadBlast, status: 'gap', local: { machineRate: null, laborRate: null, costPerPart: null } }, 'surface', 1, 25);
    expect(findRouteDataGaps([line])).toHaveLength(1);
  });
});

// A saved line is read back from its minutes, its seconds and its rates: the Cost Guide works the cost out from them and spreads the
// setup over the batch being viewed. A line that charges more than its time (materials, a service price, a minimum batch cost) and
// did not say so was shown there without that charge, while every total taken from the stored cost had it. Made-up figures: an anodizing
// line at 14 USD an hour with one operator at 2, a 30 minute setup, 1.5 s a part, a batch of 25, 90 of the factory's currency a dollar.
describe("a secondary line states its setup, its cycle and what it charges beyond its time", () => {
  const HOURLY = 14 + 2;                                    // machine + one operator
  const SETUP = (30 / 60) * HOURLY / 25;                    // 0.32 a part
  const TIME = (1.5 / 3600) * HOURLY;                       // 0.0066667 a part
  const line = (costPerPartUsd: number, over: Partial<SecondaryResultLike> = {}): SecondaryResultLike => ({
    process: 'Anodize', machineClass: 'surface_anodize', status: 'costed', reason: 'costed',
    machine: { id: 'm3', name: 'Type III Line', operators: 1, mhrUsd: 14, lhrUsd: 2 }, cycleTimeSec: 1.5, setupMin: 30,
    costPerPartUsd, materialUsdPerPart: 0, local: { machineRate: 14 * 90, laborRate: 2 * 90, costPerPart: costPerPartUsd * 90 }, ...over,
  });
  /** The cost a reader works out from the line as it is saved: setup minutes and cycle seconds at the line's rates, plus what it says it charges beyond them. */
  const readBack = (l: ReturnType<typeof secondaryProcessLine>, batch: number, crew = 1): number => {
    const hourly = l.hourlyRate + (l.labourRate ?? 0) * crew;
    return ((l.setupTimeMin ?? 0) / 60) * hourly / batch + (l.cycleTimeMin / 60) * hourly + (l.otherCostPerPart ?? 0);
  };

  it('a line charged for its time alone: setup and cycle, nothing beyond', () => {
    const own = Number((SETUP + TIME).toFixed(4));           // as the engines round a charge
    expect(secondaryChargeSplit(line(own), 25)).toEqual({ setupUsd: SETUP, timeUsd: own - SETUP, otherUsd: 0 });
    const l = secondaryProcessLine(line(own), 'surface', 1, 25);
    expect(l.setupCost).toBeCloseTo(SETUP * 90, 6);
    expect(l.setupCost + l.runCost).toBeCloseTo(l.totalCost, 9);
    expect(l.otherCostPerPartUsd).toBeUndefined();
    expect(readBack(l, 25)).toBeCloseTo(l.totalCost, 2);
  });

  it('a line charged at its minimum batch cost: what is above its own time is said, in USD and in the line\'s currency', () => {
    // 75 USD a batch over 25 parts: 3.00 a part, of which 0.3267 is the line's own setup and cycle.
    const l = secondaryProcessLine(line(3, { chargedAtLeast: 'the minimum batch cost of Type III Line, 75 USD a batch, over a batch of 25' }), 'surface', 1, 25);
    expect(l.totalCost).toBeCloseTo(270, 9);
    expect(l.setupCost).toBeCloseTo(SETUP * 90, 6);
    expect(l.setupCost + l.runCost).toBeCloseTo(270, 9);
    expect(l.otherCostPerPartUsd).toBeCloseTo(3 - SETUP - TIME, 9);
    expect(l.otherCostPerPart).toBeCloseTo((3 - SETUP - TIME) * 90, 6);
    expect(l.otherCostDetail).toBe("charged at the minimum batch cost of Type III Line, 75 USD a batch, over a batch of 25: 2.6733 USD per part above the line's own time");
    // Read back from the saved figures, the line costs what the engine charged: not its time alone (29.40 here).
    expect(readBack(l, 25)).toBeCloseTo(270, 6);
    expect(readBack({ ...l, otherCostPerPart: 0 }, 25)).toBeCloseTo((SETUP + TIME) * 90, 6);
    // The time and the rates the row is saved with are unchanged.
    expect([l.setupTimeMin, l.cycleTimeMin, l.hourlyRate, l.labourRate, l.rateSource]).toEqual([30, 0.025, 1260, 180, 'mhr_database']);
  });

  it('a line that adds materials or a service price says them, converted with the line by the one rate', () => {
    const paint = secondaryProcessLine(line(Number((SETUP + TIME + 0.45).toFixed(4)), { process: 'Painting', materialUsdPerPart: 0.45 }), 'surface', 0.5, 25);
    expect(paint.otherCostPerPartUsd).toBeCloseTo(0.45, 3);
    expect(paint.otherCostPerPart).toBeCloseTo(0.45 * 90 * 0.5, 2);
    expect(paint.otherCostDetail).toMatch(/^materials or service price 0\.45\d\d USD per part$/);
    expect(readBack(paint, 25)).toBeCloseTo(paint.totalCost, 2);
  });

  it('counts a machine that runs unattended at no crew, as the row is saved with it', () => {
    const oven = line(Number(((30 / 60) * 14 / 25 + (1.5 / 3600) * 14).toFixed(4)), { machine: { id: 'm4', name: 'Oven', operators: 0, mhrUsd: 14, lhrUsd: 2 } });
    expect(secondaryChargeSplit(oven, 25)?.otherUsd).toBe(0);
    expect(readBack(secondaryProcessLine(oven, 'heat', 1, 25), 25, 0)).toBeCloseTo(oven.local.costPerPart ?? NaN, 2);
  });

  it('does not split what has no time or no USD figure, and never states a charge below zero', () => {
    // A priced service has no machine time: its whole charge is per part, as before.
    const service = secondaryProcessLine(line(0.2767, { cycleTimeSec: null, setupMin: null }), 'surface', 1, 25);
    expect([service.setupCost, service.otherCostPerPartUsd, service.rateSource]).toEqual([0, undefined, 'consumable_allowance']);
    expect(service.runCost).toBeCloseTo(0.2767 * 90, 6);
    // A result that states no USD figures (an older caller) is one amount, as before.
    const bare = secondaryProcessLine({ ...line(3), costPerPartUsd: undefined, machine: { id: 'm3', name: 'Type III Line', operators: 1 } }, 'surface', 1, 25);
    expect([bare.setupCost, bare.runCost, bare.otherCostPerPartUsd]).toEqual([0, 270, undefined]);
    // A charge under the line's own time (nothing in the reference gives one) is the cycle's, never a negative amount beyond time.
    expect(secondaryChargeSplit(line(0.1), 25)).toEqual({ setupUsd: 0, timeUsd: 0.1, otherUsd: 0 });
  });

  it('spreads the setup over the batch the line was costed for', () => {
    const at = (batch: number) => secondaryProcessLine(line(3), 'surface', 1, batch);
    expect(at(50).setupCost).toBeCloseTo(at(25).setupCost / 2, 9);
    expect(readBack(at(50), 50)).toBeCloseTo(270, 6);
  });
});
