// formula-registry: F-04, F-05, F-06, F-07, F-08, F-09
import type { CycleModel } from '../plastic-reference';
import type { CalculationTraceStep, SourceRef } from '../../../dto/cost-breakdown.dto';
import type { MachineRecord, MaterialRecord } from '../calculators/plastic-input-sources';

export type GateType = 'edge' | 'fan' | 'sub' | 'hot_tip';

export interface RealResinInputs {
  meltingTempC: number | null;
  moldTempC: number | null;
  ejectionTempC: number | null;
  specificHeatMeltJgC: number | null;
  thermalConductivityMeltWMK: number | null;
  densityOfMeltKgM3: number | null;
}

export interface ResinThermalProps {
  alpha: number;
  Tm: number;
  Tw: number;
  Te: number;
}

export interface PressTiming {
  injectionRateMm3PerS: number | null;
  dryCycleTimeS: number | null;
  record?: MachineRecord | null;
}

type ThermalResult = { props: ResinThermalProps } | { missing: string[] };

export function resinThermalProps(
  real: RealResinInputs | null | undefined,
  moldTemperatureIncreaseC: number,
): ThermalResult {
  const need: Array<[keyof RealResinInputs, string]> = [
    ['meltingTempC', 'melting temperature'],
    ['moldTempC', 'mold temperature'],
    ['ejectionTempC', 'eject temperature'],
    ['specificHeatMeltJgC', 'specific heat of melt'],
    ['thermalConductivityMeltWMK', 'thermal conductivity of melt'],
    ['densityOfMeltKgM3', 'density of melt'],
  ];
  const missing = need
    .filter(([k]) => !(real?.[k] != null && Number(real[k]) > 0))
    .map(([, label]) => label);
  if (missing.length > 0) return { missing };
  const r = real!;
  const alpha =
    (r.thermalConductivityMeltWMK! /
      (r.densityOfMeltKgM3! * r.specificHeatMeltJgC! * 1000)) *
    1e6;
  return {
    props: {
      alpha,
      Tm: r.meltingTempC!,
      Tw: r.moldTempC! + moldTemperatureIncreaseC,
      Te: r.ejectionTempC!,
    },
  };
}

export function hasMengesSolution(wallMm: number, props: ResinThermalProps): boolean {
  const { alpha, Tm, Tw, Te } = props;
  if (!(wallMm > 0) || !(alpha > 0) || Te - Tw <= 0) return false;
  return ((4 / Math.PI) * (Tm - Tw)) / (Te - Tw) > 1;
}

export function bracketFactor(
  rows: ReadonlyArray<{ upTo: number; factor: number }>,
  value: number,
): number {
  return (rows.find((r) => value <= r.upTo) ?? rows[rows.length - 1]!).factor;
}

export type CycleTimeResult =
  | {
      derivable: true;
      fillSec: number;
      packSec: number;
      coolSec: number;
      moldMotionSec: number;
      totalCycleSec: number;
      trace: CalculationTraceStep[];
      lookups: Record<string, { table: string; row: Record<string, string | number> }>;
      calculator: {
        id: string | null;
        version: number | null;
        name: string;
        fingerprint: string;
      };
    }
  | { derivable: false; missing: string[]; calculatorProblem?: string };

export interface CycleTimeInput {
  wallMm: number | null;
  isLsr: boolean;
  real: RealResinInputs | null | undefined;
  model: CycleModel;
  press: PressTiming | null;
  shotMeltVolumeMm3: number | null;
  shotMeltVolumeRef?: SourceRef | null;
  cavityCount: number;
  gatesPerCavity: number;
  material?: MaterialRecord | null;
}
