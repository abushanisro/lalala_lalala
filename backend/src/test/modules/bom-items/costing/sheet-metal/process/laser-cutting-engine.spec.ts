import {
  computeLaserCuttingCost,
  Co2LaserCuttingEngine,
  ThreeDLaserCuttingEngine,
  type LaserCuttingInput,
} from '../../../../../../modules/bom-items/costing/sheet-metal/process/laser-cutting-engine';
import type { UnsupportedOperationGap } from '../../../../../../modules/bom-items/dto/cost-breakdown.dto';
import type { MHRRateInput } from '../../../../../../modules/bom-items/costing/shared/core/cost-engine';

function baseInput(overrides: Partial<LaserCuttingInput> = {}): LaserCuttingInput {
  return {
    cutLengthMm: 1000,
    pierceCount: 5,
    batchSize: 10,
    grade: 'SS304',
    sheetThicknessMm: 3,
    cuttingSecFromCalculator: 120,
    ...overrides,
  };
}

const rateWithLabor: MHRRateInput = {
  rate: 60,
  source: 'mhr_database',
  machineClass: 'fiber_laser',
  machineName: 'Trumpf TruLaser 3030',
  commodityCode: null,
  labourRate: 9,
};

describe('computeLaserCuttingCost — direct-labor cost (Track B Phase 1 bug fix)', () => {
  it('charges a direct-labor cost when the rate has a resolved labourRate, same formula as waterjet/turret', () => {
    const input = baseInput({ laserRate: rateWithLabor, setupMin: 20 });
    const result = computeLaserCuttingCost(input);
    const line = result.processLines[0];

    const cuttingMin = input.cuttingSecFromCalculator! / 60;
    const dlrMin = rateWithLabor.labourRate! / 60;
    const expectedSetupCost =
      ((20 / 60) * rateWithLabor.rate) / input.batchSize +
      (dlrMin * 20) / input.batchSize;
    const expectedRunCost =
      (input.cuttingSecFromCalculator! / 3600) * rateWithLabor.rate + dlrMin * cuttingMin;

    expect(line.setupCost).toBeCloseTo(expectedSetupCost, 5);
    expect(line.runCost).toBeCloseTo(expectedRunCost, 5);
    expect(line.labourRate).toBe(rateWithLabor.labourRate);
    const machineOnlyRunCost =
      Math.round((input.cuttingSecFromCalculator! / 3600) * rateWithLabor.rate * 100) /
      100;
    expect(line.runCost).toBeGreaterThan(machineOnlyRunCost);
  });

  it('excludes labor cost (never a guessed number) when no labourRate resolved', () => {
    const rateNoLabor: MHRRateInput = {
      rate: 60,
      source: 'mhr_database',
      machineClass: 'fiber_laser',
      machineName: 'Trumpf TruLaser 3030',
      commodityCode: null,
    };
    const input = baseInput({ laserRate: rateNoLabor, setupMin: 20 });
    const result = computeLaserCuttingCost(input);
    const line = result.processLines[0];

    expect(line.labourRate).toBeNull();
    expect(line.runCost).toBeCloseTo(
      (input.cuttingSecFromCalculator! / 3600) * rateNoLabor.rate,
      5,
    );
  });

  it('does not cost setup, and says so, when no real setup time resolved', () => {
    const input = baseInput({ laserRate: rateWithLabor, setupMin: undefined });
    const result = computeLaserCuttingCost(input);
    expect(
      result.warnings.some((w) => w.startsWith('Laser Cutting: setup not costed')),
    ).toBe(true);
    expect(result.processLines[0]!.setupTimeMin).toBe(0);
    expect(result.processLines[0]!.setupTimeSource).toBe('none');
    expect(result.processLines[0].setupCost).toBe(0);
  });

  it('returns no process lines when there is nothing to cut', () => {
    const result = computeLaserCuttingCost(
      baseInput({ cutLengthMm: 0, pierceCount: 0, cuttingSecFromCalculator: undefined }),
    );
    expect(result.processLines).toHaveLength(0);
  });
});

describe('Co2LaserCuttingEngine — reports the real CO2 data gap, never a phantom resolver bug', () => {
  const co2Rate: MHRRateInput = {
    rate: 30.13,
    source: 'mhr_database',
    machineClass: 'co2_laser',
    machineName: 'Laser Cutter - 8000 Watts',
    commodityCode: null,
    labourRate: 9,
  };

  const co2Gap: UnsupportedOperationGap = {
    gapType: 'unsupported_operation',
    process: 'Laser Cutting',
    machineClass: 'co2_laser',
    reason:
      'no CO2 cutting-speed/pierce-time data exists for any material or thickness -- ' +
      'sm_lookup_laser_cut is fiber-only by design (migration 457, which found no ' +
      'published CO2 table meeting the sourcing bar). CO2 cycle time stays ' +
      'unavailable until real CO2 cutting conditions are sourced; fiber data is ' +
      'never substituted for it.',
    requiredCapability: 'sm_lookup_laser_cut rows with laser_technology = co2',
  };

  it('names the CO2 data gap and does not blame resolvePhysicsQuantity', () => {
    const result = computeLaserCuttingCost(
      baseInput({
        laserRate: co2Rate,
        setupMin: 20,
        cuttingSecFromCalculator: undefined,
        physicsGap: co2Gap,
      }),
    );

    const gapWarning = result.warnings.find((w) =>
      w.startsWith('Laser cutting cycle time unavailable'),
    );
    expect(gapWarning).toBeDefined();
    expect(gapWarning).toContain('sm_lookup_laser_cut is fiber-only by design');
    expect(gapWarning).toContain('migration 457');
    expect(gapWarning).not.toContain('unexpected');
    expect(gapWarning).not.toContain('resolvePhysicsQuantity');
  });

  it('costs no cutting time rather than substituting fiber cycle time', () => {
    const result = computeLaserCuttingCost(
      baseInput({
        laserRate: co2Rate,
        setupMin: 20,
        cuttingSecFromCalculator: undefined,
        physicsGap: co2Gap,
      }),
    );
    expect(result.cuttingMin).toBe(0);
    expect(result.processLines[0]!.cycleTimeMin).toBe(0);
  });

  it('still hits the honest gap path when driven through the registered engine', () => {
    const engine = new Co2LaserCuttingEngine();
    expect(engine.machineClass).toBe('co2_laser');

    const result = engine.computeCost({
      cutLengthMm: 1000,
      pierceCount: 5,
      batchSize: 10,
      grade: 'SS304',
      sheetThicknessMm: 3,
      rate: co2Rate,
      cuttingSecFromCalculator: undefined,
      physicsGap: co2Gap,
      opSetupMin: 20,
    } as unknown as Parameters<Co2LaserCuttingEngine['computeCost']>[0]);

    const gapWarning = result.warnings.find((w) =>
      w.startsWith('Laser cutting cycle time unavailable'),
    );
    expect(gapWarning).toContain('fiber-only by design');
    expect(gapWarning).not.toContain('unexpected');
  });
});

describe('computeLaserCuttingCost — profile and through-holes in one operation', () => {
  it('emits a single Laser Cutting line covering profile plus pierces', () => {
    const result = computeLaserCuttingCost(
      baseInput({
        laserRate: rateWithLabor,
        setupMin: 20,
        cutLengthMm: 1000,
        pierceCount: 14,
      }),
    );
    expect(result.processLines).toHaveLength(1);
    expect(result.processLines[0].process).toBe('Laser Cutting');
  });

  it('still emits one line when the part has no holes at all', () => {
    const result = computeLaserCuttingCost(
      baseInput({
        laserRate: rateWithLabor,
        setupMin: 20,
        pierceCount: 0,
      }),
    );
    expect(result.processLines).toHaveLength(1);
  });
});

describe('ThreeDLaserCuttingEngine — real, separate machine class', () => {
  it('ThreeDLaserCuttingEngine is registered on laser_3d, not fiber_laser', () => {
    const engine = new ThreeDLaserCuttingEngine();
    expect(engine.machineClass).toBe('laser_3d');
    expect(engine.processFamily).toBe('sheet_metal_cutting');
  });

  it('ThreeDLaserCuttingEngine prices a real "3D Laser Cutting Machine" the same real formula', () => {
    const laser3dRate: MHRRateInput = {
      rate: 55.0,
      source: 'mhr_database',
      machineClass: 'laser_3d',
      machineName: '3D Laser - 3300 Watts',
      commodityCode: null,
      labourRate: 9,
    };
    const engine = new ThreeDLaserCuttingEngine();
    const result = engine.computeCost({
      cutLengthMm: 500,
      pierceCount: 2,
      batchSize: 10,
      grade: 'SS304',
      sheetThicknessMm: 2,
      rate: laser3dRate,
      cuttingSecFromCalculator: 60,
      opSetupMin: 20,
    } as unknown as Parameters<ThreeDLaserCuttingEngine['computeCost']>[0]);

    expect(result.processLines).toHaveLength(1);
    expect(result.processLines[0].process).toBe('Laser Cutting');
    expect(result.processLines[0].hourlyRate).toBe(laser3dRate.rate);
    expect(result.processLines[0].totalCost).toBeGreaterThan(0);
  });
});
