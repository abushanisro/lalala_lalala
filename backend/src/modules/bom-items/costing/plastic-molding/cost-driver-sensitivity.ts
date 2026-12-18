import type { EngineResultLike } from './cost-driver-sensitivity.types';
import {
  computeInjectionMoldedCostSummary,
  type InjectionMoldingCostInput,
} from './process/cost-injection-molding-engine';

export interface DriverImpactLine {
  line: string;
  deltaPerPart: number;
}

export interface DriverImpact {
  driver: string;
  step: string;
  baselineValue: number;
  variantValue: number;
  unit: string;
  deltaPerPart: number;
  lines: DriverImpactLine[];
}

type Money = { total: number; byLine: Map<string, number> };

function moneyOf(result: EngineResultLike): Money {
  const byLine = new Map<string, number>();
  byLine.set('Material', result.materialCost ?? 0);
  for (const l of result.processLines ?? [])
    byLine.set(
      l.operation ?? l.process ?? 'Process',
      (byLine.get(l.operation ?? l.process ?? 'Process') ?? 0) + (l.totalCost ?? 0),
    );
  if (result.tooling)
    byLine.set('Mold (amortised)', result.tooling.moldCostPerPartUsd ?? 0);
  let total = 0;
  for (const v of byLine.values()) total += v;
  return { total, byLine };
}

interface Probe {
  driver: string;
  unit: string;
  step: (i: InjectionMoldingCostInput) => string;
  read: (i: InjectionMoldingCostInput) => number | null;
  apply: (i: InjectionMoldingCostInput) => InjectionMoldingCostInput;
}

const PCT = 1.1;
const withSignals = (
  i: InjectionMoldingCostInput,
  s: Partial<NonNullable<InjectionMoldingCostInput['signals']>>,
): InjectionMoldingCostInput => ({
  ...i,
  signals: { ...(i.signals ?? {}), ...s } as InjectionMoldingCostInput['signals'],
});

const PROBES: Probe[] = [
  {
    driver: 'Part volume',
    unit: 'mm³',
    step: () => '+10 %',
    read: (i) => i.volume,
    apply: (i) => ({ ...i, volume: i.volume * PCT }),
  },
  {
    driver: 'Surface area',
    unit: 'mm²',
    step: () => '+10 %',
    read: (i) => i.surfaceArea,
    apply: (i) => ({ ...i, surfaceArea: i.surfaceArea * PCT }),
  },
  {
    driver: 'Nominal wall thickness',
    unit: 'mm',
    step: () => '+10 %',
    read: (i) => i.wallThicknessNominalMm,
    apply: (i) => ({ ...i, wallThicknessNominalMm: i.wallThicknessNominalMm * PCT }),
  },
  {
    driver: 'Footprint (two longest sides)',
    unit: 'mm²',
    step: () => '+10 %',
    read: (i) => i.signals?.projectedAreaMm2 ?? null,
    apply: (i) =>
      withSignals(i, { projectedAreaMm2: (i.signals?.projectedAreaMm2 ?? 0) * PCT }),
  },
  {
    driver: 'Undercut features',
    unit: 'pcs',
    step: (i) =>
      (i.signals?.undercutCount ?? 0) <= 2
        ? 'to 3 features (the mold class rises)'
        : '+1 feature',
    read: (i) => i.signals?.undercutCount ?? null,
    apply: (i) =>
      withSignals(i, {
        undercutCount:
          (i.signals?.undercutCount ?? 0) <= 2 ? 3 : (i.signals?.undercutCount ?? 0) + 1,
      }),
  },
  {
    driver: 'Parting complexity',
    unit: '0-1',
    step: (i) =>
      (i.signals?.partingComplexity ?? 0) <= 0.6
        ? 'to 0.61 (the mold class rises)'
        : '+0.1',
    read: (i) => i.signals?.partingComplexity ?? null,
    apply: (i) =>
      withSignals(i, {
        partingComplexity:
          (i.signals?.partingComplexity ?? 0) <= 0.6
            ? 0.61
            : Math.min(1, (i.signals?.partingComplexity ?? 0) + 0.1),
      }),
  },
];

const r4 = (n: number) => Math.round(n * 1e4) / 1e4;

export function driverImpacts(
  input: InjectionMoldingCostInput,
  baseline: EngineResultLike,
): DriverImpact[] {
  const base = moneyOf(baseline);
  const out: DriverImpact[] = [];
  for (const p of PROBES) {
    const value = p.read(input);
    if (
      value == null ||
      !Number.isFinite(value) ||
      (value <= 0 && p.driver !== 'Parting complexity')
    )
      continue;
    const variantInput = p.apply(input);
    const variantValue = p.read(variantInput);
    if (variantValue == null || variantValue === value) continue;
    const money = moneyOf(
      computeInjectionMoldedCostSummary(variantInput) as unknown as EngineResultLike,
    );
    const lines: DriverImpactLine[] = [];
    for (const k of new Set([...base.byLine.keys(), ...money.byLine.keys()])) {
      const d = (money.byLine.get(k) ?? 0) - (base.byLine.get(k) ?? 0);
      if (Math.abs(d) >= 5e-5) lines.push({ line: k, deltaPerPart: r4(d) });
    }
    lines.sort((a, b) => Math.abs(b.deltaPerPart) - Math.abs(a.deltaPerPart));
    out.push({
      driver: p.driver,
      step: p.step(input),
      unit: p.unit,
      baselineValue: value,
      variantValue,
      deltaPerPart: r4(money.total - base.total),
      lines,
    });
  }
  return out;
}
