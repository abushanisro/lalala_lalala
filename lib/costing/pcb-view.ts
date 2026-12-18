import type { BOMItem, CostSummaryDto } from '@/lib/api/hooks/useBOMItems';

export type PcbSummary = NonNullable<CostSummaryDto['pcb']>;
export type PcbFact = PcbSummary['board']['layers'];

export const PCB_SCENARIO_KEYS = {
  route: 'pcbRoute',
  layers: 'pcbLayers',
  thickness: 'pcbThicknessMm',
  outerOz: 'pcbOuterCopperOz',
  innerOz: 'pcbInnerCopperOz',
  finish: 'pcbFinish',
  maskSides: 'pcbSolderMaskSides',
  legendSides: 'pcbLegendSides',
  testPoints: 'pcbTestPoints',
  stackup: 'pcbStackupPreference',
  viaPlugging: 'pcbViaPlugging',
  assembly: 'pcbAssembly',
  thtSolder: 'pcbThtSolder',
  assemblyTest: 'pcbAssemblyTest',
} as const;

export type PcbAssemblyView = NonNullable<PcbSummary['assembly']>;

export const PCB_ASSEMBLY_OPTIONS = [
  { key: 'include', label: 'Include (board + assembly)' },
  { key: 'bare', label: 'Bare board only' },
] as const;

export const PCB_THT_SOLDER_OPTIONS = [
  { key: 'wave', label: 'Wave solder' },
  { key: 'selective', label: 'Selective solder' },
  { key: 'hand', label: 'Hand solder' },
] as const;

export const PCB_ASSEMBLY_TEST_OPTIONS = [
  { key: 'ict', label: 'In-circuit test (fixture)' },
  { key: 'flying_probe', label: 'Flying probe' },
] as const;

export function choiceOf(
  overrides: Record<string, unknown> | null | undefined,
  key: string,
  options: readonly { key: string }[],
): string {
  const v = overrides?.[key];
  return typeof v === 'string' && options.some((o) => o.key === v) ? v : '';
}

export function processesIncluded(a: PcbAssemblyView | null | undefined): string[] {
  return (a?.processes ?? []).map(
    (p) => `${p.group}: ${p.steps.join(', ')}${p.basis === 'user' ? ' (set)' : ''}`,
  );
}

export const PCB_ROUTE_OPTIONS = [
  { key: 'router_flying_probe', label: 'Routed, flying probe test' },
  { key: 'router_bed_of_nails', label: 'Routed, bed of nails test' },
  { key: 'stamp_flying_probe', label: 'Stamped, flying probe test' },
  { key: 'stamp_bed_of_nails', label: 'Stamped, bed of nails test' },
] as const;

export const PCB_FINISH_OPTIONS = [
  { key: 'hasl', label: 'HASL (hot air solder leveling)' },
  { key: 'enig', label: 'ENIG (nickel, immersion gold)' },
  { key: 'osp', label: 'OSP (organic preservative)' },
] as const;

export const PCB_COPPER_OZ = [0.5, 1, 1.5, 2] as const;

export function isPcbItem(
  item: Pick<BOMItem, 'scenarioOverrides'> | null | undefined,
): boolean {
  return (
    (item?.scenarioOverrides as Record<string, unknown> | null | undefined)
      ?.processGroup === 'PCB'
  );
}

export function pcbRouteOf(
  overrides: Record<string, unknown> | null | undefined,
): string | null {
  const v = overrides?.[PCB_SCENARIO_KEYS.route];
  return typeof v === 'string' && PCB_ROUTE_OPTIONS.some((o) => o.key === v) ? v : null;
}

export function basisLabel(basis: PcbFact['basis']): string {
  return {
    board_files: 'measured from the board files',
    cad_model: 'measured from the 3D model',
    cost_guide: 'set in the Cost Guide',
    reference_default: 'reference default',
    derived: 'derived',
  }[basis];
}

export function numberOf(
  overrides: Record<string, unknown> | null | undefined,
  key: string,
): number | null {
  const raw = overrides?.[key];
  const v = Number(raw);
  return raw != null && raw !== '' && Number.isFinite(v) ? v : null;
}
