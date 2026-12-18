// formula-registry: F-16
import { componentNameKey, type MoldToolingTables } from '../plastic-reference';

const SIDE_ACTION_ONLY_COMPONENTS = new Set(['Hydraulic Cylinder'].map(componentNameKey));

interface MoldToolingInput {
  moldBaseAreaMm2: number;
  cavityCount: number;
  undercutCount: number;
  slideBundles: number | null;
  slideOrLifterBundles: number;
  tables: MoldToolingTables;
  scope: {
    runner: 'hot' | 'cold';
    classUsesInserts: boolean | null;
    cavityTexture: string;
    sideActionsPriced: boolean;
    ribInsertsPriced: boolean;
    steelTreatmentKnown: boolean;
  };
}

interface MoldToolingResult {
  items: Array<{
    componentName: string;
    qty: number;
    unitCostUsd: number;
    totalCostUsd: number;
  }>;
  bomSubtotalUsd: number;
  missingComponents: string[];
  estimatedDesignHrs: number;
  designHoursRowAreaMm2: number;
  estimatedAssemblyHrs: number;
  estimatedAssemblyOperators: number;
  warnings: string[];
}

function bracket<T>(rows: readonly T[], bound: (r: T) => number, value: number): T {
  return rows.find((r) => value <= bound(r)) ?? rows[rows.length - 1]!;
}

const CALCULATOR_PRICED_COMPONENTS = new Set(['Ejector Pin'].map(componentNameKey));

export function toolingGapIds(scope: MoldToolingInput['scope']): string[] {
  return [
    ...(scope.sideActionsPriced ? [] : ['G-03']),
    ...(scope.ribInsertsPriced ? [] : ['G-04']),
    ...(scope.cavityTexture.toLowerCase() !== 'none' ? ['G-05'] : []),
    ...(scope.classUsesInserts !== false ? ['G-07'] : []),
    ...(scope.runner === 'hot' ? ['G-08'] : []),
  ];
}

export function toolingScopeWarning(scope: MoldToolingInput['scope']): string {
  const left = [
    ...(scope.sideActionsPriced ? [] : ['slides and lifters']),
    ...(scope.ribInsertsPriced ? [] : ['rib inserts']),
    ...(scope.runner === 'hot' ? ['the hot-runner manifold'] : []),
    ...(scope.steelTreatmentKnown ? [] : ['tool steel heat treatment']),
    ...(scope.classUsesInserts !== false ? ['cavity inserts'] : []),
    ...(scope.cavityTexture.toLowerCase() !== 'none'
      ? [`the ${scope.cavityTexture} texture`]
      : []),
  ];
  return left.length
    ? `Mold tooling excludes ${left.join(', ')} (no data yet): the real investment is higher.`
    : '';
}

export function computeMoldToolingCost(input: MoldToolingInput): MoldToolingResult {
  const items: MoldToolingResult['items'] = [];
  const missingComponents: string[] = [];
  const noAssemblyTime: string[] = [];
  let assemblyHrs = 0;

  const needsSlideHardware =
    input.slideBundles == null ? input.undercutCount > 0 : input.slideBundles > 0;
  const t = input.tables;
  const assemblyHrByKey = new Map(
    t.assemblyTimes.map((a) => [componentNameKey(a.name), a.hours]),
  );
  for (const c of t.components) {
    if (SIDE_ACTION_ONLY_COMPONENTS.has(componentNameKey(c.name)) && !needsSlideHardware)
      continue;
    if (CALCULATOR_PRICED_COMPONENTS.has(componentNameKey(c.name))) continue;
    if (c.quantity === null) {
      missingComponents.push(
        `${c.name} (real unit cost on file, but this part's real quantity is not derivable from any sourced table)`,
      );
      continue;
    }
    if (c.unitCostUsd === null) continue;
    items.push({
      componentName: c.name,
      qty: c.quantity,
      unitCostUsd: c.unitCostUsd,
      totalCostUsd: c.unitCostUsd * c.quantity,
    });
    const hr = assemblyHrByKey.get(componentNameKey(c.name));
    if (hr == null) noAssemblyTime.push(c.name);
    else assemblyHrs += hr * c.quantity;
  }

  const bomSubtotalUsd = items.reduce((s, i) => s + i.totalCostUsd, 0);

  const areaM2 = Math.max(input.moldBaseAreaMm2, 0) / 1_000_000;
  const designRow = bracket(t.designHoursByArea, (r) => r.areaMm2, input.moldBaseAreaMm2);
  const estimatedDesignHrs = designRow.hours;
  const estimatedAssemblyOperators = bracket(
    t.operatorsByArea,
    (r) => r.areaM2,
    areaM2,
  ).operators;

  const warnings = [toolingScopeWarning(input.scope)].filter(Boolean);
  if (
    input.slideBundles != null &&
    input.slideBundles === 0 &&
    input.slideOrLifterBundles > 0
  ) {
    warnings.push(
      `Slide hardware (hydraulic cylinder) is not priced: ${input.slideOrLifterBundles} side-action bundle${input.slideOrLifterBundles === 1 ? '' : 's'} could be lifters or slides, ` +
        'which depends on the clearance beside the part in the tool and is not assessed. No lifter hardware cost is on file.',
    );
  }
  if (input.slideBundles != null && input.slideBundles > 0) {
    warnings.push(
      `Slide hardware is priced at the staged quantity for one mold set (cmStandardToolingComponents), not scaled by the ${input.slideBundles} slide bundle${input.slideBundles === 1 ? '' : 's'}: no per-slide quantity is on file.`,
    );
  }
  if (missingComponents.length > 0) {
    warnings.push(
      `Real components with no derivable quantity on file, so not included: ${missingComponents.join(', ')}.`,
    );
  }
  if (noAssemblyTime.length > 0) {
    warnings.push(
      `No assembly time on file for: ${noAssemblyTime.join(', ')}; not counted in assembly hours.`,
    );
  }
  return {
    items,
    bomSubtotalUsd,
    missingComponents,
    estimatedDesignHrs,
    designHoursRowAreaMm2: designRow.areaMm2,
    estimatedAssemblyHrs: assemblyHrs,
    estimatedAssemblyOperators,
    warnings,
  };
}
