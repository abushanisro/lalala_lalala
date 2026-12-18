import { computeCompressionMoldingCost } from '../../../../../../modules/bom-items/costing/plastic-molding/process/cost-compression-molding-engine';
import { computeReactionInjectionMoldingCost } from '../../../../../../modules/bom-items/costing/plastic-molding/process/cost-reaction-injection-molding-engine';
import type { MHRRateInput } from '../../../../../../modules/bom-items/costing/shared/core/cost-engine';
import { plasticMoldingCalculatorsByName } from '../../../../../../modules/bom-items/costing/plastic-molding/calculators/plastic-molding-calculator-spec';
import { realRimMachines } from '../real-plastic-reference';

const realMachineRate = (machineClass: string): MHRRateInput => ({
  rate: 1200,
  source: 'mhr_database',
  machineClass,
  machineName: 'Real Test Machine',
  commodityCode: null,
  operators: 1,
  pressCycleTimeS: 45,
  setupTimeHr: 1.0,
});

const noCycleTimeMachineRate = (machineClass: string): MHRRateInput => ({
  rate: 1200,
  source: 'mhr_database',
  machineClass,
  machineName: 'Real Test Machine',
  commodityCode: null,
  pressCycleTimeS: null,
});

const noMachineSelectedRate = (machineClass: string): MHRRateInput => ({
  rate: 0,
  source: 'no_db_rate',
  machineClass,
  machineName: null,
  commodityCode: null,
  pressCycleTimeS: null,
});

describe('computeCompressionMoldingCost — real cure-time folding', () => {
  it('material WITH real cure time → cycle time = real press motion + real cure time, disclosure warning names it', () => {
    const withoutCure = computeCompressionMoldingCost({
      calculators: plasticMoldingCalculatorsByName(),
      batchSize: 100,
      partWeightKg: 0.5,
      rate: realMachineRate('compression_molding'),
      cureTimeMinFromMaterial: null,
    });
    const withCure = computeCompressionMoldingCost({
      calculators: plasticMoldingCalculatorsByName(),
      batchSize: 100,
      partWeightKg: 0.5,
      rate: realMachineRate('compression_molding'),
      cureTimeMinFromMaterial: 4,
    });
    expect(withCure.cuttingMin).toBeCloseTo(withoutCure.cuttingMin + 4, 5);
    expect(withCure.warnings.some((w) => w.includes('real cure time (4 min)'))).toBe(
      true,
    );
  });

  it('material WITHOUT real cure time → cycle time reflects only real press motion, honest gap disclosed, never fabricated', () => {
    const result = computeCompressionMoldingCost({
      calculators: plasticMoldingCalculatorsByName(),
      batchSize: 100,
      partWeightKg: 0.5,
      rate: realMachineRate('compression_molding'),
      cureTimeMinFromMaterial: null,
    });
    expect(result.cuttingMin).toBeCloseTo(45 / 60, 5);
    expect(
      result.warnings.some((w) =>
        w.includes('no real cure-time data on file for this material'),
      ),
    ).toBe(true);
    expect(result.warnings.some((w) => w.includes('real cure time'))).toBe(false);
  });

  it('machine itself has no real press_cycle_time_s → underlying $0 warning fires, no redundant cure-time warning added', () => {
    const result = computeCompressionMoldingCost({
      calculators: plasticMoldingCalculatorsByName(),
      batchSize: 100,
      partWeightKg: 0.5,
      rate: noCycleTimeMachineRate('compression_molding'),
      cureTimeMinFromMaterial: 4,
    });
    expect(result.cuttingMin).toBe(0);
    expect(
      result.warnings.some((w) => w.includes('no real press_cycle_time_s on file')),
    ).toBe(true);
    expect(
      result.warnings.some(
        (w) =>
          w.toLowerCase().includes('cure time') || w.toLowerCase().includes('cure-time'),
      ),
    ).toBe(false);
  });

  it('no machine selected at all -> reports the capability gap, not a missing press_cycle_time_s', () => {
    const result = computeCompressionMoldingCost({
      calculators: plasticMoldingCalculatorsByName(),
      batchSize: 100,
      partWeightKg: 0.5,
      rate: noMachineSelectedRate('compression_molding'),
      cureTimeMinFromMaterial: 4,
    });
    expect(result.cuttingMin).toBe(0);
    expect(
      result.warnings.some((w) => w.includes('no capable machine on file for this part')),
    ).toBe(true);
    expect(
      result.warnings.some((w) => w.includes('no real press_cycle_time_s on file')),
    ).toBe(false);
  });
});

describe('computeReactionInjectionMoldingCost: dry cycle + fill + real cure/reaction time', () => {
  const RIM = realRimMachines()[0]!;
  const fill = { partVolumeMm3: 80_000, injectionRateMm3PerS: RIM.injectionRateMm3PerS };
  const run = (over: Record<string, unknown>) =>
    computeReactionInjectionMoldingCost({
      calculators: plasticMoldingCalculatorsByName(),
      batchSize: 50,
      partWeightKg: 1.2,
      rate: realMachineRate('reaction_injection_molding'),
      cureTimeMinFromMaterial: null,
      ...fill,
      ...over,
    });

  it('material WITH real cure time → cycle time = dry cycle + fill + real reaction/cure time', () => {
    const withoutCure = run({ cureTimeMinFromMaterial: null });
    const withCure = run({ cureTimeMinFromMaterial: 6 });
    expect(withCure.cuttingMin).toBeCloseTo(withoutCure.cuttingMin + 6, 5);
    expect(
      withCure.warnings.some((w) => w.includes('real cure/reaction time (6 min)')),
    ).toBe(true);
    const dry = realMachineRate('reaction_injection_molding').pressCycleTimeS!;
    expect(withCure.cuttingMin).toBeCloseTo(
      (dry + 80_000 / RIM.injectionRateMm3PerS + 6 * 60) / 60,
      9,
    );
  });

  it('the fill is the part volume (mm3) over the machine injection rate (mm3/s), in seconds: a larger part fills longer, a faster machine shorter', () => {
    const base = run({}).cuttingMin * 60;
    expect(run({ partVolumeMm3: 160_000 }).cuttingMin * 60 - base).toBeCloseTo(0.8, 9);
    expect(
      run({ injectionRateMm3PerS: RIM.injectionRateMm3PerS * 2 }).cuttingMin * 60 - base,
    ).toBeCloseTo(-0.4, 9);
  });

  it('material WITHOUT real cure time → honest gap disclosure, no fabricated constant', () => {
    const result = run({ cureTimeMinFromMaterial: null });
    expect(
      result.warnings.some(
        (w) =>
          w.includes('fill time') &&
          w.includes('no real cure/reaction-time data on file'),
      ),
    ).toBe(true);
  });

  it.each([
    ['no part volume', { partVolumeMm3: null }, 'part volume'],
    ['a zero part volume', { partVolumeMm3: 0 }, 'part volume'],
    ['a negative part volume', { partVolumeMm3: -5 }, 'part volume'],
    ['no injection rate', { injectionRateMm3PerS: null }, 'machine injection rate'],
    ['a zero injection rate', { injectionRateMm3PerS: 0 }, 'machine injection rate'],
    [
      'a non-finite injection rate',
      { injectionRateMm3PerS: Number.NaN },
      'machine injection rate',
    ],
  ])(
    '%s: the cycle is a named gap (no time, no calculator run), never a default fill',
    (_label, over, named) => {
      const result = run(over);
      expect(result.cuttingMin).toBe(0);
      expect(result.processLines[0]?.calculatorId).toBeUndefined();
      expect(
        result.warnings.some(
          (w) => w.includes('cycle time not derivable') && w.includes(named),
        ),
      ).toBe(true);
      expect(
        result.warnings.some((w) => w.includes('no real press_cycle_time_s on file')),
      ).toBe(false);
    },
  );

  it('the line carries the calculator and the fill step with its registered formula', () => {
    const line = run({ cureTimeMinFromMaterial: 6 }).processLines[0]!;
    expect(line.calculatorId).toBe('Reaction Injection Molding - Cycle Time');
    expect(line.calculatorVersion).toBe(2);
    expect(line.calculationTrace!.find((t) => t.fieldName === 'Fill Time')).toMatchObject(
      { formulaId: 'F-19', state: 'ASSUMED', unit: 's' },
    );
    expect(
      line.calculationTrace!.find((t) => t.fieldName === 'Part Volume'),
    ).toMatchObject({ unit: 'mm³', value: 80_000 });
    expect(
      line.calculationTrace!.find((t) => t.fieldName === 'Machine Injection Rate'),
    ).toMatchObject({ unit: 'mm³/s' });
  });
});
