import { type BOMItem, type PlasticDfmView } from '@/lib/api/hooks/useBOMItems';
import {
  isSupersededPlasticCheck,
  isSupersededPlasticWarning,
  plasticDfmReadiness,
} from '@/lib/dfm/plastic-superseded';
import { asProcess, familyToProcessGroupLabel } from '@/lib/features/process-group';
import type { FeatureGraph } from '@/lib/types/manufacturing';

export function costedGrade(item: {
  materialGrade?: string | null;
  material?: string | null;
}): string {
  return item.materialGrade ?? item.material ?? '';
}

export function partProcessGroup(
  item: BOMItem,
  fg: FeatureGraph | null | undefined,
): string | null {
  return (
    // eslint-disable-next-line @typescript-eslint/prefer-nullish-coalescing
    asProcess(item.scenarioOverrides?.processGroup as string | undefined) ||
    // eslint-disable-next-line @typescript-eslint/prefer-nullish-coalescing, @typescript-eslint/no-unnecessary-condition
    familyToProcessGroupLabel(item.familyClassification ?? fg?.classification?.family) ||
    null
  );
}

export function appliedRouteIsStale(
  appliedRouteId: string | null | undefined,
  routes: ReadonlyArray<{ routeId: string }> | undefined,
): boolean {
  return (
    !!appliedRouteId &&
    !!routes &&
    routes.length > 0 &&
    !routes.some((r) => r.routeId === appliedRouteId)
  );
}

export function lastApplyError(item: {
  scenarioOverrides?: Record<string, unknown> | null;
}): string | null {
  const applied = item.scenarioOverrides?.['appliedScenario'] as
    { status?: string; error?: string } | undefined;
  return applied?.status === 'failed' && applied.error ? applied.error : null;
}

export function deriveReadiness(
  item: BOMItem,
  plasticDfm: PlasticDfmView | undefined,
): { label: string; ready: boolean } {
  const hasCritical =
    (item.featureGraph?.dfmWarnings ?? [])
      .filter((w) => !isSupersededPlasticWarning(w))
      .some((w) => w.severity === 'critical') || plasticDfmReadiness(plasticDfm).critical;
  if (hasCritical) return { label: 'DFM Issues Found', ready: false };
  if (!costedGrade(item)) return { label: 'Material Pending', ready: false };
  if (!item.file2dPath && !item.drawingIntelligence)
    return { label: 'Drawing Required', ready: false };
  return { label: 'Ready for RFQ', ready: true };
}

export function buildRiskFlags(
  item: BOMItem,
  plasticDfm: PlasticDfmView | undefined,
): string[] {
  const flags: string[] = [];
  if (!costedGrade(item)) flags.push('Material not confirmed');
  if (item.tightestToleranceMm != null && item.tightestToleranceMm < 0.1)
    flags.push(`Tightest tolerance ±${item.tightestToleranceMm} mm`);
  if ((item.holeCount ?? 0) > 200)
    flags.push(`${item.holeCount ?? 0} holes — high pierce count`);
  if ((item.bendCount ?? 0) > 40) flags.push(`${item.bendCount ?? 0} bends`);
  for (const w of (item.featureGraph?.dfmWarnings ?? []).filter(
    (x) => !isSupersededPlasticWarning(x),
  )) {
    if (w.severity === 'critical' || w.severity === 'warning') flags.push(w.message);
  }
  for (const v of (item.featureGraph?.validationResults ?? []).filter(
    (x) => !isSupersededPlasticCheck(x),
  )) {
    if (!v.passed && v.severity !== 'info') flags.push(v.check);
  }
  flags.push(...plasticDfmReadiness(plasticDfm).flags);
  return flags;
}
