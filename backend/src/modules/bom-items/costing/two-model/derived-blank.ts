import type {
  CostSummaryResponseDto,
  ProcessLineCost,
} from '../../dto/cost-breakdown.dto';
import type { MachiningAllowanceResult } from '../casting/machining-allowance';
import { routeToolingItems } from '../shared/route-tooling';
import type { SourceComponentCost } from './two-model-cost';

export const BLANK_PROCESS = 'Sand Casting';
export const BLANK_FAMILY = 'sand_cast';

export interface DerivedBlankOut {
  allowanceVolumeMm3?: number;
  allowanceNotes?: string[];
  asSuppliedFaceIds?: number[];
  asSuppliedFeatures?: number;
}

type Occurrence = {
  face_ids?: number[];
  area_mm2?: number | null;
  diameter_mm?: number | null;
  depth_mm?: number | null;
};
type GraphFeature = {
  id?: string;
  diameter_mm?: number | null;
  occurrences?: Occurrence[];
};

export function allowanceVolume(
  allowance: MachiningAllowanceResult | null,
  fg: { feature_graph_v2?: { features?: GraphFeature[] } } | null | undefined,
): { volumeMm3: number; notes: string[] } {
  if (!allowance)
    return {
      volumeMm3: 0,
      notes: ['No machining allowance was resolved: the blank is the part as cast.'],
    };
  const byId = new Map(
    (fg?.feature_graph_v2?.features ?? []).map((f) => [String(f.id ?? ''), f]),
  );
  let volumeMm3 = 0;
  const notes: string[] = [];
  for (const a of allowance.features) {
    if (a.allowanceMm == null) {
      notes.push(`${a.label}: no allowance (needs review), none added.`);
      continue;
    }
    const f = a.featureId ? byId.get(a.featureId) : undefined;
    const o = f?.occurrences?.[a.occurrenceIndex];
    const d = o?.diameter_mm ?? f?.diameter_mm ?? null;
    const area =
      o?.area_mm2 != null && o.area_mm2 > 0
        ? o.area_mm2
        : d != null && d > 0 && o?.depth_mm != null && o.depth_mm > 0
          ? Math.PI * d * o.depth_mm
          : null;
    if (area == null) {
      notes.push(`${a.label}: its area is not measured, no allowance added.`);
      continue;
    }
    volumeMm3 += a.allowanceMm * (a.sides ?? 1) * area;
  }
  return { volumeMm3, notes };
}

export function asPrimaryFaceIds(
  need:
    | { features: ReadonlyArray<{ verdict: string; faceIds: number[] }> }
    | null
    | undefined,
): { faceIds: number[]; count: number } {
  const held = (need?.features ?? []).filter((f) => f.verdict === 'as_primary');
  return { faceIds: [...new Set(held.flatMap((f) => f.faceIds))], count: held.length };
}

export const isMachiningLine = (l: Pick<ProcessLineCost, 'processGroup'>) =>
  l.processGroup === 'Machining';

export function deriveBlankSource(
  blank: CostSummaryResponseDto,
  input: { partName: string; blankProcess: string; fullyBurdened: boolean },
): { source: SourceComponentCost; machiningLines: ProcessLineCost[] } {
  const machiningLines = blank.processLines.filter(isMachiningLine);
  const castingLines = blank.processLines.filter((l) => !isMachiningLine(l));
  const processCost = castingLines.reduce((s, l) => s + l.totalCost, 0);
  const toolingUsd = input.fullyBurdened
    ? routeToolingItems(blank).reduce(
        (s, t) =>
          s + (t.amortizationParts > 0 ? t.investmentUsd / t.amortizationParts : 0),
        0,
      )
    : 0;
  const toolingCost = toolingUsd * (blank.usdToDisplayRate ?? 1);
  const charged = blank.castingMetal?.chargedKg ?? blank.grossWeightKg;
  return {
    source: {
      itemId: '',
      name: `${input.partName} (derived ${input.blankProcess.toLowerCase()} blank)`,
      basis: input.fullyBurdened ? 'fully_burdened' : 'piece_part',
      materialCost: blank.materialCost,
      processCost,
      toolingCost,
      totalCost: blank.materialCost + processCost + toolingCost,
      massKg: charged > 0 ? charged : null,
    },
    machiningLines,
  };
}
