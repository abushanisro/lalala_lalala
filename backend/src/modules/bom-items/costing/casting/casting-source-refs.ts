import type { CalculationTraceStep, SourceRef } from '../../dto/cost-breakdown.dto';
import type { CalcSeed } from '../shared/calculators/reference-calculator';

const round = (v: number): number =>
  Math.abs(v) >= 100 ? Math.round(v * 100) / 100 : Math.round(v * 10000) / 10000;

export const BATCH_REF: SourceRef = { kind: 'costingInput', field: 'batchSize' };

export const batchSeed = (
  batchSize: number,
  source = "The part's batch size",
): CalcSeed => ({ value: batchSize, source, ref: BATCH_REF });

export function inputStep(
  label: string,
  unit: string | null,
  value: number | string,
  source: string,
  ref?: SourceRef | null,
): CalculationTraceStep {
  return {
    fieldName: label,
    displayLabel: unit ? `${label} (${unit})` : label,
    kind: 'input',
    value: typeof value === 'number' ? round(value) : value,
    unit,
    source,
    ...(ref ? { ref } : {}),
  };
}

export const seedStep = (
  label: string,
  unit: string | null,
  seed: CalcSeed,
): CalculationTraceStep => inputStep(label, unit, seed.value, seed.source, seed.ref);

export function resultStep(
  label: string,
  unit: string | null,
  value: number,
  formula: string,
): CalculationTraceStep {
  return {
    fieldName: label,
    displayLabel: unit ? `${label} (${unit})` : label,
    kind: 'calculated',
    value: round(value),
    unit,
    formula,
    stepType: 'physics',
  };
}

export const calculationRef = (
  name: string,
  steps: CalculationTraceStep[],
): SourceRef => ({ kind: 'calculation', name, evidence: null, steps });

export const calculatedSeed = (
  value: number,
  source: string,
  name: string,
  steps: CalculationTraceStep[],
): CalcSeed => ({ value, source, ref: calculationRef(name, steps) });

export interface EnergyPriceInput {
  energyPricePerKwh: number | null;
  energyPriceSource?: string | null;
  energyPriceRef?: SourceRef | null;
}

export function costGuideRef(
  name: string,
  unit: string | null,
  value: number,
  key: string,
  instead: string,
): SourceRef {
  return calculationRef(`${name}: the Cost Guide`, [
    inputStep(
      `${name} set in the Cost Guide`,
      unit,
      value,
      `The part's Cost Guide (${key})`,
    ),
    resultStep(name, unit, value, `The Cost Guide's value is used instead of ${instead}`),
  ]);
}

export const costGuideSeed = (
  name: string,
  unit: string | null,
  value: number,
  key: string,
  instead: string,
  source?: string,
): CalcSeed => ({
  value,
  source: source ?? `${name} set in the Cost Guide`,
  ref: costGuideRef(name, unit, value, key, instead),
});

export const costGuideEnergyRef = (usdPerKwh: number, key: string): SourceRef =>
  costGuideRef(
    'Energy Price',
    'USD/kWh',
    usdPerKwh,
    key,
    "the location's electricity price",
  );

export function measuredRef(
  name: string,
  unit: string | null,
  value: number,
  how: string,
  ref?: SourceRef | null,
): SourceRef {
  return calculationRef(name, [inputStep(name, unit, value, how, ref)]);
}

export const measuredSeed = (
  value: number,
  source: string,
  name: string,
  unit: string | null,
  how: string,
  ref?: SourceRef | null,
): CalcSeed => ({ value, source, ref: measuredRef(name, unit, value, how, ref) });

const WALL_PROFILE =
  'CAD casting analysis: the wall thickness profile, rays cast inward from every face of the part (shared/casting_geometry.py wall_thickness_profile)';

export const wallSeed = (
  value: number,
  which: 'thickest' | 'nominal',
  source: string,
): CalcSeed =>
  measuredSeed(
    value,
    source,
    which === 'thickest' ? 'Thickest wall' : 'Nominal wall',
    'mm',
    `${WALL_PROFILE}: ${which === 'thickest' ? 'its thickest sample' : 'its nominal (most common) thickness'}`,
    { kind: 'cad', evidence: 'part_surface' },
  );

export const partLengthSeed = (value: number, source: string): CalcSeed =>
  measuredSeed(
    value,
    source,
    'Part length',
    'mm',
    "CAD: the longest side of the part's bounding box",
  );

export function energySeed(e: EnergyPriceInput): CalcSeed {
  if (e.energyPricePerKwh != null) {
    return {
      value: e.energyPricePerKwh,
      source: e.energyPriceSource ?? 'energy price (USD/kWh)',
      ...(e.energyPriceRef ? { ref: e.energyPriceRef } : {}),
    };
  }
  return {
    value: 0,
    source: 'no energy price: none set in the Cost Guide and none for the location',
    ref: calculationRef('Energy price: none', [
      inputStep(
        'Energy price set in the Cost Guide',
        'USD/kWh',
        'none',
        "The part's Cost Guide (energyPriceUsdPerKwh): not set",
      ),
      inputStep(
        'Electricity price of the location',
        'USD/kWh',
        'none',
        'location_electricity_prices: no row for the location (or no exchange rate to USD)',
      ),
      resultStep(
        'Energy Price',
        'USD/kWh',
        0,
        'No price: energy is not charged, and each line says so',
      ),
    ]),
  };
}
