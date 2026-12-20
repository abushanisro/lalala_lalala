import { eMithranTerms } from '../../../../../../modules/bom-items/costing/shared/core/engine-kernel';
import {
  estimateBendTonnage,
  recommendedBendTonnage,
} from '../../../../../../modules/bom-items/costing/shared/core/default-rates.constants';
import { computePressBrakeCost } from '../../../../../../modules/bom-items/costing/sheet-metal/process/press-brake-engine';
import { computeLaserCuttingCost } from '../../../../../../modules/bom-items/costing/sheet-metal/process/laser-cutting-engine';
import { computePressStrokeCost } from '../../../../../../modules/bom-items/costing/sheet-metal/process/press-stroke-engine';
import type { MHRRateInput } from '../../../../../../modules/bom-items/costing/shared/core/cost-engine';

const noYieldLoss = { yieldPct: 1, netMatCost: 0, netWeightKg: 0, scrapPricePerKg: 0 };

describe('eMithranTerms — reference cost elements', () => {
  it('laser cutting: machine, setup, labour and inspection elements', () => {
    const t = eMithranTerms({
      mhrPerHr: 30,
      dlrPerHr: 12,
      qairPerHr: 20,
      setupNDL: 0.5,
      cycleNDL: 0.5,
      cycleTimeMin: 300 / 60,
      setupTimeMin: 6,
      inspTimeMin: 5,
      samplingRate: 0.01,
      ...noYieldLoss,
    });
    expect(t.machineCost).toBeCloseTo((300 / 3600) * 30, 9);
    expect(t.machineCost).toBeCloseTo(2.5, 9);
    expect(t.setupCost).toBeCloseTo((6 / 60) * (30 + 12 * 0.5), 9);
    expect(t.setupCost).toBeCloseTo(3.6, 9);
    expect(t.laborCost).toBeCloseTo((300 / 3600) * 12 * 0.5, 9);
    expect(t.laborCost).toBeCloseTo(0.5, 9);
    expect(t.inspCost).toBeCloseTo((5 / 60) * 20 * 0.01, 9);
    expect(t.yieldCost).toBe(0);
    expect(t.total).toBeCloseTo(
      t.machineCost + t.setupCost + t.laborCost + t.inspCost,
      9,
    );
  });

  it('bending: setup is the die loading spread over the lot (30 min / 100)', () => {
    const t = eMithranTerms({
      mhrPerHr: 20,
      dlrPerHr: 12,
      qairPerHr: 20,
      setupNDL: 1,
      cycleNDL: 1,
      cycleTimeMin: 180 / 60,
      setupTimeMin: 30 / 100,
      inspTimeMin: 5,
      samplingRate: 0.01,
      ...noYieldLoss,
    });
    expect(t.machineCost).toBeCloseTo(1, 9);
    expect(t.laborCost).toBeCloseTo(0.6, 9);
    expect(t.setupCost).toBeCloseTo((0.3 / 60) * (20 + 12), 9);
    expect(t.setupCost).toBeCloseTo(0.16, 9);
    expect(t.inspCost).toBeCloseTo((5 / 60) * 20 * 0.01, 9);
  });

  it('manual debur: the four elements add up to the total', () => {
    const t = eMithranTerms({
      mhrPerHr: 6,
      dlrPerHr: 10,
      qairPerHr: 20,
      setupNDL: 1,
      cycleNDL: 1,
      cycleTimeMin: 12 / 60,
      setupTimeMin: 0.05,
      inspTimeMin: 2,
      samplingRate: 0.01,
      ...noYieldLoss,
    });
    expect(t.machineCost).toBeCloseTo(0.02, 9);
    expect(t.laborCost).toBeCloseTo(0.2 / 6, 9);
    expect(t.setupCost).toBeCloseTo((0.05 / 60) * 16, 9);
    expect(t.inspCost).toBeCloseTo((2 / 60) * 20 * 0.01, 9);
    expect(t.total).toBeCloseTo(0.02 + 0.2 / 6 + (0.05 / 60) * 16 + (2 / 60) * 0.2, 9);
  });

  it('yield loss is (1 - yield) x (material + machine + setup + labour + inspection), 0 at 100 %', () => {
    const t = eMithranTerms({
      mhrPerHr: 60,
      dlrPerHr: 0,
      qairPerHr: 0,
      setupNDL: 1,
      cycleNDL: 1,
      cycleTimeMin: 1,
      setupTimeMin: 0,
      inspTimeMin: 0,
      samplingRate: 0,
      yieldPct: 0.9,
      netMatCost: 10,
      netWeightKg: 0,
      scrapPricePerKg: 0,
    });
    expect(t.yieldCost).toBeCloseTo(0.1 * (10 + 1), 9);
  });
});

describe('press brake tonnage — section 5.1', () => {
  it("equals the reference formula with the engine's 8 x t shoulder width", () => {
    const theoretical = estimateBendTonnage(400, 2, 1000)!;
    expect(theoretical).toBeCloseTo((1.33 * 400 * 1000 * 2 ** 2) / (16 * 9810), 2);
    expect(theoretical).toBeCloseTo(13.56, 2);
    expect(recommendedBendTonnage(400, 2, 1000)).toBeCloseTo(theoretical * 1.25, 1);
  });

  it('is null (not 0) when an input is missing', () => {
    expect(estimateBendTonnage(null, 1.5, 100)).toBeNull();
    expect(estimateBendTonnage(440, 0, 100)).toBeNull();
    expect(estimateBendTonnage(440, 1.5, 0)).toBeNull();
  });
});

const brakeRate: MHRRateInput = {
  rate: 20,
  source: 'mhr_database',
  machineClass: 'press_brake',
  machineName: 'PB',
  commodityCode: null,
  labourRate: 12,
};

describe('computePressBrakeCost — setup amortisation', () => {
  it('the calculator setup is already per piece: not divided by the lot a second time', () => {
    const r = computePressBrakeCost({
      bendCount: 12,
      batchSize: 100,
      rate: brakeRate,
      cycleTimeSecFromCalculator: 180,
      setupTimeMinFromCalculator: 0.3,
      yieldPct: 1,
      samplingRate: 0,
      inspTimeMin: 0,
    });
    const line = r.processLines[0]!;
    expect(line.setupTimeMin).toBeCloseTo(30, 6);
    expect(line.setupCost).toBeCloseTo((30 / 100 / 60) * (20 + 12), 6);
    expect(line.runCost).toBeCloseTo((180 / 3600) * (20 + 12), 6);
  });
});

describe('batch amortisation of per-batch setup', () => {
  const laserRate: MHRRateInput = {
    rate: 30,
    source: 'mhr_database',
    machineClass: 'fiber_laser',
    machineName: 'L',
    commodityCode: null,
    labourRate: 12,
    operators: 0.5,
  };
  it('laser setup cost per part falls as 1/batch while run cost is unchanged', () => {
    const at = (batchSize: number) =>
      computeLaserCuttingCost({
        cutLengthMm: 1000,
        pierceCount: 2,
        batchSize,
        grade: 'CRCA',
        sheetThicknessMm: 1.5,
        laserRate,
        cuttingSecFromCalculator: 300,
        setupMin: 500,
        yieldPct: 1,
      }).processLines[0]!;
    const a = at(100),
      b = at(200);
    expect(b.setupCost).toBeCloseTo(a.setupCost / 2, 2);
    expect(b.runCost).toBeCloseTo(a.runCost, 6);
  });
});

describe('computePressStrokeCost — stamping cycle', () => {
  it('cycle = (strokes x press cycle time + handling const + coeff x weight) / 60', () => {
    const rate: MHRRateInput = {
      rate: 60,
      source: 'mhr_database',
      machineClass: 'standard_press',
      machineName: 'P',
      commodityCode: null,
      pressCycleTimeS: 1.5,
      handlingConstS: 2,
      handlingMassCoeffSPerKg: 4,
      setupTimeHr: 0.5,
    };
    const r = computePressStrokeCost('Standard Press', 'standard_press', {
      numberOfStrokes: 1,
      batchSize: 1000,
      partWeightKg: 0.5,
      pressRate: rate,
      yieldPct: 1,
    });
    expect(r.cuttingMin).toBeCloseTo((1.5 + 2 + 4 * 0.5) / 60, 9);
    const line = r.processLines[0]!;
    expect(line.setupTimeMin).toBeCloseTo(30, 9);
    expect(line.setupCost).toBeCloseTo((60 / 60) * (30 / 1000), 4);
  });
});
