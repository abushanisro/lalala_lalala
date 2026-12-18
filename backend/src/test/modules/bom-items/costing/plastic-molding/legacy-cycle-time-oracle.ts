import { formulaById } from '../../../../../modules/bom-items/costing/plastic-molding/formula-registry';
import type { CycleModel } from '../../../../../modules/bom-items/costing/plastic-molding/plastic-reference';
import type { CalculationTraceStep } from '../../../../../modules/bom-items/dto/cost-breakdown.dto';

const step = (
  formulaId: string,
  fieldName: string,
  value: number,
  source: string,
): CalculationTraceStep => {
  const f = formulaById(formulaId);
  if (!f) throw new Error(`Formula ${formulaId} is not in the plastic formula registry`);
  return {
    fieldName,
    displayLabel: `${fieldName} (s)`,
    kind: 'calculated',
    value,
    unit: 's',
    source,
    formulaId,
    formulaVersion: f.version,
    state: f.state,
  };
};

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

export function computeCoolingTimeSec(
  wallMm: number,
  props: ResinThermalProps,
): number | null {
  const { alpha, Tm, Tw, Te } = props;
  if (!hasMengesSolution(wallMm, props)) return null;
  const lnArg = ((4 / Math.PI) * (Tm - Tw)) / (Te - Tw);
  const tCool = ((wallMm * wallMm) / (Math.PI * Math.PI * alpha)) * Math.log(lnArg);
  return Math.round(tCool * 10) / 10;
}

export function bracketFactor(
  rows: ReadonlyArray<{ upTo: number; factor: number }>,
  value: number,
): number {
  return (rows.find((r) => value <= r.upTo) ?? rows[rows.length - 1]!).factor;
}

export function computeFillTimeSec(input: {
  shotMeltVolumeMm3: number;
  injectionRateMm3PerS: number;
  cavityCount: number;
  gatesPerCavity: number;
  model: CycleModel;
}): number {
  const base = input.shotMeltVolumeMm3 / input.injectionRateMm3PerS;
  const t =
    base *
    bracketFactor(input.model.fillFactorByCavities, Math.max(input.cavityCount, 1)) *
    bracketFactor(input.model.fillFactorByGates, Math.max(input.gatesPerCavity, 1));
  return Math.round(t * 100) / 100;
}

const PACK_TO_COOL_RATIO = 0.2;
const PACK_MIN_SEC = 1.0;
const PACK_FILL_MULTIPLE = 2;

function computePackTimeSec(coolingTimeSec: number, fillSec: number): number {
  return Math.max(
    Math.max(PACK_FILL_MULTIPLE * fillSec, PACK_MIN_SEC),
    Math.round(coolingTimeSec * PACK_TO_COOL_RATIO * 10) / 10,
  );
}

const LSR_DEFAULT_MOLD_TEMP_C = 180;
const LSR_A_FACTOR = 0.0022;
const LSR_EA_OVER_R = 3500;
const R_KELVIN_OFFSET = 273.15;

function computeLsrCureTime(
  wallMm: number,
  moldTempC: number = LSR_DEFAULT_MOLD_TEMP_C,
): number {
  const T = moldTempC + R_KELVIN_OFFSET;
  return Math.round(LSR_A_FACTOR * Math.exp(LSR_EA_OVER_R / T) * wallMm * 10) / 10;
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
    }
  | { derivable: false; missing: string[] };

export interface CycleTimeInput {
  wallMm: number | null;
  isLsr: boolean;
  real: RealResinInputs | null | undefined;
  model: CycleModel;
  press: PressTiming | null;
  shotMeltVolumeMm3: number | null;
  cavityCount: number;
  gatesPerCavity: number;
}

export function computeCycleTime(input: CycleTimeInput): CycleTimeResult {
  const missing: string[] = [];
  const wall = input.wallMm != null && input.wallMm > 0 ? input.wallMm : null;
  if (wall == null) missing.push('nominal wall thickness (CAD)');

  let coolSec: number | null = null;
  const trace: CalculationTraceStep[] = [];
  if (input.isLsr) {
    if (wall != null) {
      coolSec = computeLsrCureTime(wall);
      trace.push(
        step(
          'F-09',
          'Cure Time',
          coolSec,
          `LSR Arrhenius at ${LSR_DEFAULT_MOLD_TEMP_C} C, wall ${wall} mm (literature constants)`,
        ),
      );
    }
  } else {
    const thermal = resinThermalProps(input.real, input.model.moldTemperatureIncreaseC);
    if ('missing' in thermal)
      missing.push(...thermal.missing.map((m) => `material ${m}`));
    else if (wall != null) {
      coolSec = computeCoolingTimeSec(wall, thermal.props);
      if (coolSec == null)
        missing.push(
          'material temperatures give no Menges solution (eject must lie between mold and melt)',
        );
      else
        trace.push(
          step(
            'F-04',
            'Cooling Time',
            coolSec,
            `Menges: wall ${wall} mm, α ${thermal.props.alpha.toFixed(4)} mm²/s (k / ρ_melt·cp), Tm ${thermal.props.Tm} / Tw ${thermal.props.Tw} / Te ${thermal.props.Te} C (material reference)`,
          ),
        );
    }
  }

  const rate = input.press?.injectionRateMm3PerS ?? null;
  const dry = input.press?.dryCycleTimeS ?? null;
  if (rate == null || !(rate > 0))
    missing.push('press injection rate (injectionRateMm3PerS)');
  if (dry == null || !(dry > 0)) missing.push('press dry cycle time (dryCycleTimeS)');
  if (input.shotMeltVolumeMm3 == null || !(input.shotMeltVolumeMm3 > 0))
    missing.push('shot melt volume (part volume and melt density)');

  if (missing.length > 0 || coolSec == null) return { derivable: false, missing };

  const fillSec = computeFillTimeSec({
    shotMeltVolumeMm3: input.shotMeltVolumeMm3!,
    injectionRateMm3PerS: rate!,
    cavityCount: input.cavityCount,
    gatesPerCavity: input.gatesPerCavity,
    model: input.model,
  });
  trace.push(
    step(
      'F-05',
      'Fill Time',
      fillSec,
      `${Math.round(input.shotMeltVolumeMm3!)} mm³ shot melt / ${rate} mm³/s press injection rate × injectionTimeAdjustmentFactors (${input.cavityCount} cav, ${input.gatesPerCavity} gate/cav)`,
    ),
  );
  const packSec = input.isLsr ? 0 : computePackTimeSec(coolSec, fillSec);
  if (!input.isLsr)
    trace.push(
      step(
        'F-06',
        'Pack Time',
        packSec,
        '0.20 × cooling, floor max(2 × fill, 1 s): Moldflow default hold, Priamus ratio (the reference data holds no hold time)',
      ),
    );
  trace.push(
    step(
      'F-07',
      'Mold Open/Close Time',
      dry!,
      'Press dry cycle, Euromap 6 (machine reference record)',
    ),
  );
  const factor = input.model.cycleTimeAdjustmentFactor;
  const totalCycleSec =
    Math.round((fillSec + packSec + coolSec + dry!) * factor * 100) / 100;
  trace.push(
    step(
      'F-08',
      'Cycle Time',
      totalCycleSec,
      `(fill + pack + cooling + mold open/close) × cycleTimeAdjustmentFactor ${factor}; ejector travel not modelled (no press ejector velocity on file)`,
    ),
  );
  return {
    derivable: true,
    fillSec,
    packSec,
    coolSec,
    moldMotionSec: dry!,
    totalCycleSec,
    trace,
  };
}
