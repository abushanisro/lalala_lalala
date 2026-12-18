import {
  hydroformFeatures,
  hydroformingCatalogOperations,
  type HydroformGraphFeature,
} from './hydroforming-features';
import {
  cappingTools,
  hydroformTooling,
  isHighStrength,
  stepRow,
  type HydroformingTool,
  type HydroformToolShop,
} from './hydroforming-tooling';
import { machineValue, type SandMachine } from '../casting/sand/sand-machines';
import { fail, routeKit, type RouteKit } from '../shared/calculators/route-kit';
import {
  calculationRef,
  inputStep,
  resultStep,
  runRef,
  withSeedRef,
} from '../shared/calculators/seed-refs';
import { HYDROFORMING_PROCESS_GROUP } from '../shared/core/part-family-process-group';
import {
  NOT_A_SHEET_CAUSES,
  NOT_A_SHEET_RATIO,
  SHEET_WARN_RATIO,
  sheetShare,
} from '../shared/physics/sheet-share';

import type { HydroformPart } from './hydroforming-part';
import type { FeatureOp, ProcessLineCost, SourceRef } from '../../dto/cost-breakdown.dto';
import type { CostContext } from '../casting/casting-finishing';
import type { SandReference } from '../casting/sand/sand-reference';
import type { SeedProvider } from '../casting/sand/sand-seeds';
import type { StepOutcome } from '../casting/sand/sand-steps';
import type { DomainCalculatorSpec } from '../shared/calculators/domain-calculator-spec';
import type {
  CalcSeed,
  ReferenceCalcRun,
  ReferenceCalculatorDef,
} from '../shared/calculators/reference-calculator';

export { HYDROFORMING_PROCESS_GROUP };
export const HYDROFORMING_DOMAIN = 'hydroforming';
export const HYDROFORMING_CLASS = {
  press: 'hydroform',
  blank: 'hydroform_offline_blank',
} as const;
export const HYDROFORMING_ROUTE_CLASSES: readonly string[] =
  Object.values(HYDROFORMING_CLASS);
export const HYDROFORMING_ROUTES = [
  {
    key: 'deep-draw',
    label: 'Hydroform Deep Draw',
    formingType: 'deep draw',
    formingOp: 'Deep Draw Forming',
  },
  {
    key: 'fluid-cell',
    label: 'Hydroform Fluid Cell',
    formingType: 'fluid cell',
    formingOp: 'Fluid Cell Forming',
  },
] as const;
export type HydroformingRouteKey = (typeof HYDROFORMING_ROUTES)[number]['key'];
export const HYDROFORMING_ROUTE_LABEL = Object.fromEntries(
  HYDROFORMING_ROUTES.map((r) => [r.key, r.label]),
) as Readonly<Record<HydroformingRouteKey, string>>;
export const HYDROFORMING_KEYS = {
  route: 'hydroformRoute',
  partsPerTray: 'hydroformPartsPerTray',
  intensifier: 'hydroformIntensifier',
} as const;
export const HYDRO_CALC = {
  press: 'Hydroforming - Hydroform',
  blank: 'Hydroforming - Offline blank',
  clean: 'Hydroforming - Clean tooling',
  throwPad: 'Hydroforming - Throw pad',
  hand: 'Hydroforming - Hand adjusting',
  tray: 'Hydroforming - Parts per tray',
  force: 'Hydroforming - Blanking force',
  blankSize: 'Hydroforming - Blank',
  material: 'Hydroforming - Material',
} as const;

export interface HydroformingMaterial {
  id: string | null;
  name: string;
  materialType: string | null;
  densityKgM3: number | null;
  costPerKgUsd: number | null;
  utsMpa: number | null;
  shearStrengthMpa: number | null;
}

export interface HydroformingNest {
  grossKgPerPart: number;
  partsPerSheet: number;
  utilizationPct: number;
  sheetLengthMm: number;
  sheetWidthMm: number;
  method: 'true_shape' | 'rectangle';
  note: string | null;
  kerfMm?: number;
  kerfSource?: string;
  edgeMarginMm?: number;
  sheetSource?: string;
  candidateSheets?: { widthMm: number; lengthMm: number; source: string }[];
}

export interface HydroformingScenario {
  batchSize: number;
  route: HydroformingRouteKey | null;
  partsPerTray: number | null;
  intensifier: boolean;
  amortizationParts: number | null;
}

export interface HydroformingRouteInput {
  ref: SandReference;
  spec: DomainCalculatorSpec;
  calculators: Readonly<Record<string, ReferenceCalculatorDef>>;
  material: HydroformingMaterial;
  part: HydroformPart;
  thicknessMm: number;
  machinesByClass: Readonly<Record<string, readonly SandMachine[]>>;
  scenario: HydroformingScenario;
  costContext: CostContext;
  nest: HydroformingNest | null;
  toolShop: HydroformToolShop | null;
  catalog?: readonly string[];
  graphFeatures?: readonly HydroformGraphFeature[];
}

export { NOT_A_SHEET_RATIO, SHEET_WARN_RATIO };

export function sheetMeasure(
  part: HydroformPart,
  thicknessMm: number,
  partVolumeMm3: number | null | undefined,
): { ratio: number; refuse: string | null; warn: string | null } | null {
  const share = sheetShare(
    partVolumeMm3,
    part.developedAreaMm2,
    thicknessMm,
    'developed',
  );
  if (!share) return null;
  const { ratio, found } = share;
  if (ratio > NOT_A_SHEET_RATIO)
    return {
      ratio,
      refuse: `the part is not hydroformed from one sheet: ${found}; ${NOT_A_SHEET_CAUSES}`,
      warn: null,
    };
  if (ratio > SHEET_WARN_RATIO)
    return {
      ratio,
      refuse: null,
      warn: `Not all of the part is sheet: ${found}. The quote prices that sheet; ${NOT_A_SHEET_CAUSES}.`,
    };
  return { ratio, refuse: null, warn: null };
}

export interface HydroformingRule {
  route: HydroformingRouteKey;
  ratio: number;
  depthMm: number;
  widthMm: number;
  threshold: number;
  basis: 'drawn form' | 'part';
}

export interface HydroformingRoute {
  key: HydroformingRouteKey;
  label: string;
  lines: ProcessLineCost[];
  material: {
    costUsd: number;
    grossKg: number;
    blankKg: number;
    partKg: number;
    blankAreaMm2: number;
    addendumMm: number;
    run: ReferenceCalcRun | null;
    blankRun: ReferenceCalcRun | null;
  };
  blankingForceKn: number | null;
  draws: number;
  drawRatiosPct: number[];
  partsPerTray: number;
  partsThatFit: number | null;
  press: { name: string; formingCycleTimeS: number } | null;
  handAdjustingLengthMm: number;
  throwPadAreaMm2: number;
  cappingTools: number;
  tooling: HydroformingTool[];
  totalUsd: number | null;
  complete: boolean;
  warnings: string[];
}

const r2 = (n: number) => Math.round(n * 100) / 100;
const isGap = (l: ProcessLineCost) => l.physicsGap != null;

export function hydroformingRule(
  ref: SandReference,
  part: HydroformPart,
): HydroformingRule {
  const threshold = ref.number('fluidCellFormingRatioThreshold') ?? 0.65;
  const surfaceShare = ref.number('partSurfaceAreaMultiplier') ?? 0.75;
  const projectedShare = ref.number('partProjectedAreaMultiplier') ?? 0.85;
  const d = part.drawn;
  const drawnForm =
    d != null &&
    d.formDevelopedAreaMm2 >= surfaceShare * part.developedAreaMm2 &&
    d.formProjectedAreaMm2 >= projectedShare * part.projectedAreaMm2;
  const [depthMm, widthMm] = drawnForm
    ? [d.depthMm, d.openingWidthMm]
    : [part.depthMm, part.minWidthMm];
  const ratio = widthMm > 0 ? depthMm / widthMm : 0;
  return {
    route: ratio >= threshold ? 'deep-draw' : 'fluid-cell',
    ratio,
    depthMm,
    widthMm,
    threshold,
    basis: drawnForm ? 'drawn form' : 'part',
  };
}

export function blankAddendum(
  ref: SandReference,
  part: HydroformPart,
): { mm: number; row: Readonly<Record<string, unknown>> | null; source: string } {
  if (!part.drawn)
    return {
      mm: 0,
      row: null,
      source: 'no drawn form: the blank is cut to its net shape',
    };
  const row = stepRow(
    ref.table('blankAddendumWidth'),
    'Total Form Depth (mm)',
    part.drawn.depthMm,
  );
  const mm = Number(row?.['Addendum Width (mm)']);
  return row && Number.isFinite(mm)
    ? {
        mm,
        row,
        source: `blankAddendumWidth at ${r2(part.drawn.depthMm)} mm drawn depth`,
      }
    : { mm: 0, row: null, source: 'blankAddendumWidth has no row for the drawn depth' };
}

export function drawCount(
  ref: SandReference,
  blankDiaMm: number,
  openingMm: number,
  thicknessMm: number,
  highStrength: boolean,
): { draws: number; ratiosPct: number[] } | null {
  const row = stepRow(
    ref.table('drawReductionPercentage'),
    'Material Thickness (mm)',
    thicknessMm,
  );
  if (!row) return null;
  const pct = [
    'Draw Punch Ratio00',
    'Draw Punch Ratio01',
    'Draw Punch Ratio02',
    'Draw Punch Ratio03',
  ]
    .map((c) => Number(row[c]))
    .filter((n) => Number.isFinite(n) && n > 0);
  if (pct.length === 0) return null;
  const derate = highStrength
    ? (ref.number('highStrengthMatlDeratePercent') ?? 0) / 100
    : 0;
  const ratios = pct.map((p) => 100 - (100 - p) * (1 - derate));
  let dia = blankDiaMm;
  for (let n = 1; n <= 20; n++) {
    dia *= ratios[Math.min(n - 1, ratios.length - 1)] / 100;
    if (dia <= openingMm)
      return {
        draws: n,
        ratiosPct: Array.from({ length: n }, (_, i) =>
          r2(ratios[Math.min(i, ratios.length - 1)] ?? 0),
        ),
      };
  }
  return null;
}

export function manualFormLength(ref: SandReference, part: HydroformPart): number {
  const beyond = ref.number('bendAngleFormingThreshold') ?? Infinity;
  const curvature = ref.number('excessiveCurvedFormThreshold') ?? Infinity;
  const minFlange = ref.number('flangeAngleThreshold') ?? 0;
  return part.flanges
    .filter(
      (f) =>
        f.kind === 'curved' &&
        f.angleDeg >= minFlange &&
        (f.angleDeg > beyond ||
          (f.heightMm != null &&
            f.edgeRadiusMm != null &&
            f.edgeRadiusMm > 0 &&
            f.heightMm / f.edgeRadiusMm > curvature)),
    )
    .reduce((s, f) => s + f.lengthMm, 0);
}

interface PressTiming {
  outcome: StepOutcome;
  ops: FeatureOp[];
  parts: number;
  partsThatFit: number | null;
}

export function buildHydroformingRoutes(input: HydroformingRouteInput): {
  routes: HydroformingRoute[];
  missing: string[];
} {
  const { ref, part, material, scenario } = input;
  const none = (...missing: string[]) => ({ routes: [] as HydroformingRoute[], missing });
  if (material.densityKgM3 == null || !(material.densityKgM3 > 0))
    return none(`${material.name}: its density`);
  if (material.costPerKgUsd == null || !(material.costPerKgUsd > 0))
    return none(`${material.name}: its price per kg`);
  if (!(input.thicknessMm > 0))
    return none(
      'the sheet thickness: the sheet is measured by its analysis, which starts by itself',
    );
  if (!input.nest) return none('the blank could not be nested on a sheet');
  const nest = input.nest;

  const seed = (value: number, source: string): CalcSeed => ({ value, source });
  const handLength = manualFormLength(ref, part);
  const wallHoles = part.holes.filter((h) => !h.inFlat);
  const features = hydroformFeatures(input.graphFeatures ?? [], part);
  const everyFeature = [...features.forms, ...features.bends, ...features.graphHoles];
  const wallHolePerimeterMm = wallHoles.reduce((sum, h) => sum + h.perimeterMm, 0);
  const addendum = blankAddendum(ref, part);
  const measured = (
    label: string,
    unit: string,
    value: number,
    where: string,
  ): SourceRef =>
    calculationRef(`${label}: measured on the CAD`, [
      inputStep(
        label,
        unit,
        value,
        `CAD: ${where} (the cad-engine's hydroform measurement, feature_graph.summary.hydroformGeometry)`,
      ),
      resultStep(label, unit, value, `{${label}}`),
    ]);
  const blankFeatures: SourceRef | undefined = features.blank.length
    ? {
        kind: 'features',
        label: 'the blank',
        features: features.blank.map((featureId) => ({ featureId })),
      }
    : undefined;
  const cadSeed = (
    value: number,
    source: string,
    label: string,
    unit: string,
    where: string,
    faces?: SourceRef,
  ): CalcSeed => ({ value, source, ref: faces ?? measured(label, unit, value, where) });
  const holeFaces = part.holes.flatMap((h) => h.faceIds);
  const perimeter =
    part.blank.perimeterMm != null
      ? cadSeed(
          part.blank.perimeterMm,
          `the blank's outline (${part.blank.method}, mm)`,
          'Blank perimeter',
          'mm',
          `the blank's outer cut length (${part.blank.method})`,
          blankFeatures,
        )
      : addendum.mm === 0
        ? {
            value: 0,
            source:
              "the blank's outline was not measured; with no addendum it adds nothing to the blank",
            ref: calculationRef('Blank perimeter: not measured', [
              inputStep('Addendum', 'mm', 0, addendum.source),
              resultStep(
                'Blank perimeter',
                'mm',
                0,
                'the outline adds nothing to the blank when there is no addendum to grow it by',
              ),
            ]),
          }
        : undefined;
  const cad: Record<string, CalcSeed | undefined> = {
    tool_area_mm2: cadSeed(
      part.developedAreaMm2,
      "the part's developed area (mm²)",
      'Developed area',
      'mm²',
      "the part's developed area",
    ),
    plan_length_mm: cadSeed(
      part.planLengthMm,
      "the part's plan along the press axis, long side (mm)",
      'Plan length',
      'mm',
      "the part's plan along the press axis, long side",
    ),
    plan_width_mm: cadSeed(
      part.planWidthMm,
      "the part's plan along the press axis, short side (mm)",
      'Plan width',
      'mm',
      "the part's plan along the press axis, short side",
    ),
    manual_form_length_mm: {
      value: handLength,
      source: 'the curved flanges the press cannot form (mm)',
      ref: calculationRef('Manual form length: the flanges the press cannot form', [
        ...part.flanges.map((f, i) =>
          inputStep(
            `Flange ${i + 1} (${f.kind}, ${r2(f.angleDeg)}°)`,
            'mm',
            f.lengthMm,
            `CAD: a ${f.kind} flange, ${f.heightMm != null ? `${r2(f.heightMm)} mm high` : 'height not measured'}${f.edgeRadiusMm != null ? `, ${r2(f.edgeRadiusMm)} mm edge radius` : ''}`,
          ),
        ),
        ...(
          [
            'bendAngleFormingThreshold',
            'excessiveCurvedFormThreshold',
            'flangeAngleThreshold',
          ] as const
        )
          .filter((n) => ref.number(n) != null)
          .map((n) =>
            inputStep(n, null, ref.number(n)!, `Hydroforming variable ${n}`, {
              kind: 'variable',
              domain: HYDROFORMING_DOMAIN,
              name: n,
            }),
          ),
        resultStep(
          'Manual Form Length',
          'mm',
          handLength,
          'the length of the curved flanges turned beyond {bendAngleFormingThreshold} or curved beyond {excessiveCurvedFormThreshold} (none under {flangeAngleThreshold})',
        ),
      ]),
    },
    blank_perimeter_mm: perimeter,
    pierced_hole_perimeter_mm: cadSeed(
      part.blank.piercedHolePerimeterMm + wallHolePerimeterMm,
      wallHoles.length
        ? `every hole, pierced in the flat blank: ${r2(part.blank.piercedHolePerimeterMm)} mm in the flat + ${r2(wallHolePerimeterMm)} mm of ${wallHoles.length} through a formed wall (mm)`
        : 'the holes pierced in the flat (mm)',
      'Pierced hole perimeter',
      'mm',
      'the perimeters of the holes pierced in the blank',
      holeFaces.length
        ? {
            kind: 'faces',
            label: `${part.holes.length} hole(s) pierced in the blank`,
            faceIds: holeFaces,
          }
        : undefined,
    ),
    thickness_mm: cadSeed(
      input.thicknessMm,
      'the sheet thickness (mm)',
      'Sheet thickness',
      'mm',
      'the sheet thickness',
    ),
    blank_area_mm2: cadSeed(
      part.blank.areaMm2,
      `the measured blank (${part.blank.method}, mm²)`,
      'Blank area',
      'mm²',
      `the blank's area (${part.blank.method})`,
      blankFeatures,
    ),
  };
  const materialProvider: SeedProvider = (column) => {
    const v =
      column === 'density_kg_m3'
        ? material.densityKgM3
        : column === 'cost'
          ? material.costPerKgUsd
          : column === 'shear_strength_mpa'
            ? material.shearStrengthMpa
            : null;
    if (v == null) return null;
    const label =
      column === 'cost'
        ? 'price (USD/kg)'
        : column === 'density_kg_m3'
          ? 'density (kg/m³)'
          : 'shear strength (MPa)';
    return {
      value: v,
      source: `${material.name}: ${label}`,
      ...(material.id
        ? {
            ref: {
              kind: 'material' as const,
              materialId: material.id,
              materialName: material.name,
              column,
            },
          }
        : {}),
    };
  };
  const kit: RouteKit = routeKit({
    ref,
    spec: input.spec,
    calculators: input.calculators,
    machinesByClass: input.machinesByClass,
    batchSize: scenario.batchSize,
    costContext: input.costContext,
    domain: HYDROFORMING_DOMAIN,
    domainLabel: 'Hydroforming',
    processGroup: HYDROFORMING_PROCESS_GROUP,
    processClass: {
      Hydroform: HYDROFORMING_CLASS.press,
      'Offline Blank': HYDROFORMING_CLASS.blank,
    },
    partName: 'part',
    cad,
    material: materialProvider,
  });

  const blankRun = kit.run(HYDRO_CALC.blankSize, null, {
    addendum_mm: addendum.row
      ? kit.lookupSeed('blankAddendumWidth', addendum.row, 'Addendum Width (mm)', [
          'Total Form Depth (mm)',
        ])
      : {
          value: 0,
          source: addendum.source,
          ref: calculationRef('Addendum: none', [
            inputStep(
              'Drawn depth',
              'mm',
              part.drawn?.depthMm ?? 0,
              part.drawn
                ? "CAD: the drawn form's depth"
                : 'CAD: the part has no drawn form',
            ),
            ...(part.drawn
              ? [
                  inputStep(
                    'blankAddendumWidth',
                    null,
                    'no row',
                    'Hydroforming lookup blankAddendumWidth: no row for the drawn depth',
                    {
                      kind: 'lookup',
                      domain: HYDROFORMING_DOMAIN,
                      table: 'blankAddendumWidth',
                      column: 'Addendum Width (mm)',
                      row: null,
                    },
                  ),
                ]
              : []),
            resultStep(
              'Addendum',
              'mm',
              0,
              part.drawn
                ? 'no addendum: blankAddendumWidth has no row for the drawn depth'
                : 'no addendum: the blank is cut to its net shape',
            ),
          ]),
        },
  });
  if (!('run' in blankRun)) return none(...blankRun.reasons);
  const blankKg = blankRun.sec;
  const blankAreaMm2 = blankRun.run.outputs['Blank Area'] ?? part.blank.areaMm2;
  const partKg = (part.developedAreaMm2 * input.thicknessMm * material.densityKgM3) / 1e9;
  const materialRun = kit.run(HYDRO_CALC.material, null, {
    gross_kg: {
      ...seed(
        nest.grossKgPerPart,
        `${nest.method === 'true_shape' ? 'true-shape' : 'rectangular'} nest on ${nest.sheetLengthMm} x ${nest.sheetWidthMm} mm: ${nest.partsPerSheet} blanks a sheet, ${r2(nest.utilizationPct)} % used`,
      ),
      ref: calculationRef('Gross mass per part: the blank nested on the sheet', [
        inputStep(
          'Sheet',
          'mm',
          `${nest.sheetLengthMm} x ${nest.sheetWidthMm}`,
          'The stock sheet the blanks are nested on',
        ),
        inputStep(
          'Blanks a sheet',
          null,
          nest.partsPerSheet,
          `${nest.method === 'true_shape' ? 'True-shape' : 'Rectangular'} nest of the blank`,
        ),
        inputStep(
          'Sheet used',
          '%',
          nest.utilizationPct,
          "The nest: the blanks' area over the sheet's",
        ),
        inputStep('Sheet thickness', 'mm', input.thicknessMm, 'CAD: the sheet thickness'),
        inputStep(
          'Density',
          'kg/m³',
          material.densityKgM3,
          `${material.name}: density_kg_m3`,
          material.id
            ? {
                kind: 'material',
                materialId: material.id,
                materialName: material.name,
                column: 'density_kg_m3',
              }
            : undefined,
        ),
        resultStep(
          'Gross Mass per Part',
          'kg',
          nest.grossKgPerPart,
          '{Sheet} length x width x {Sheet thickness} x {Density} / {Blanks a sheet}',
        ),
      ]),
    },
  });
  if (!('run' in materialRun)) return none(...materialRun.reasons);
  const warnings: string[] = [];
  if (nest.note) warnings.push(nest.note);
  if (addendum.mm > 0)
    warnings.push(
      `The blank carries ${r2(addendum.mm)} mm of addendum on each side (${addendum.source}), trimmed after drawing.`,
    );
  if (wallHoles.length) {
    warnings.push(
      `${wallHoles.length} hole(s) through a formed wall are pierced in the flat blank with the others, as memory's Offline Blank pierces every hole; ` +
        'one whose position tolerance is under toleranceLooseThresholdHole would be trimmed after forming, which is not modelled.',
    );
  }

  const shear = material.shearStrengthMpa;
  const force =
    shear != null && shear > 0 && part.blank.perimeterMm != null
      ? kit.run(HYDRO_CALC.force, null, {})
      : null;
  const forceKn = force && 'run' in force ? force.sec : null;
  if (forceKn == null && !(shear != null && shear > 0))
    warnings.push(
      `The blanking press's force is not checked: ${material.name} has no shear strength on file.`,
    );
  const blankLong = Math.max(part.blank.lengthMm, part.blank.widthMm) + 2 * addendum.mm;
  const blankShort = Math.min(part.blank.lengthMm, part.blank.widthMm) + 2 * addendum.mm;
  const advance = stepRow(
    ref.table('pressMaterialAdvanceRate'),
    'Part Length (mm)',
    blankLong,
  );
  const blankStep = kit.step(
    'Offline Blank',
    (m: SandMachine): StepOutcome => {
      const forceCap = machineValue(m, 'press_force_kn');
      const maxLength = machineValue(m, 'max_part_length_mm');
      const maxWidth = machineValue(m, 'max_part_width_mm');
      const pitch = blankLong + (machineValue(m, 'pitch_margin_mm') ?? 0);
      const strip = blankShort + 2 * (machineValue(m, 'side_margin_mm') ?? 0);
      if (forceKn != null && forceCap != null && forceKn > forceCap)
        return fail(`${r2(forceKn)} kN of blanking and piercing over its ${forceCap} kN`);
      if (maxLength != null && maxLength > 0 && pitch > maxLength)
        return fail(`a ${r2(pitch)} mm pitch over its ${maxLength} mm`);
      if (maxWidth != null && maxWidth > 0 && strip > maxWidth)
        return fail(`a ${r2(strip)} mm strip over its ${maxWidth} mm`);
      return kit.timed('Offline Blank', m, {
        strokes_per_minute: kit.lookupSeed(
          'pressMaterialAdvanceRate',
          advance,
          'Strokes Per Minute',
          ['Part Length (mm)'],
        ),
        blank_mass_kg: withSeedRef(
          seed(blankKg, `${HYDRO_CALC.blankSize}: ${r2(blankKg)} kg`),
          runRef(HYDRO_CALC.blankSize, blankRun.run),
        ),
      });
    },
    [
      'Its press force takes the blanking and piercing',
      'The strip fits the press (pitch and width)',
    ],
  );

  const handling = (kg: number) =>
    stepRow(ref.table('tblMaterialHandling'), 'Weight (kg)', kg);
  const loadRow = handling(blankKg);
  const unloadRow = handling(partKg);
  const high = isHighStrength(ref, material.utsMpa);
  const cleanRow = stepRow(
    ref.table('tblCleanRate'),
    'Component Area (mm^2)',
    part.developedAreaMm2,
  );
  const clean = kit.run(HYDRO_CALC.clean, null, {
    clean_rate: kit.lookupSeed('tblCleanRate', cleanRow, 'Manual Clean Rate (mm^2 / s)', [
      'Component Area (mm^2)',
    ]),
  });
  const hand = kit.run(HYDRO_CALC.hand, null, {});
  const inspection = ref.number('defaultInspectionTime') ?? 0;
  const factor = ref.number('cycleTimeAdjustmentFactor') ?? 1;
  const requested =
    scenario.partsPerTray ?? ref.number('defaultNumPartPerFluidCellTray') ?? 1;
  const capping = cappingTools(ref, part);

  const routes = HYDROFORMING_ROUTES.map((def): HydroformingRoute => {
    const deep = def.key === 'deep-draw';
    const presses = (input.machinesByClass[HYDROFORMING_CLASS.press] ?? []).filter(
      (m) =>
        typeof m.specs.machine_forming_type === 'string' &&
        m.specs.machine_forming_type.toLowerCase() === def.formingType,
    );
    const opening = part.drawn?.openingWidthMm ?? part.minWidthMm;
    const blankDia = Math.sqrt((4 * blankAreaMm2) / Math.PI);
    const draws = deep
      ? drawCount(ref, blankDia, opening, input.thicknessMm, high)
      : { draws: 1, ratiosPct: [] };
    const drawRow = stepRow(
      ref.table('drawReductionPercentage'),
      'Material Thickness (mm)',
      input.thicknessMm,
    );
    const derate = ref.number('highStrengthMatlDeratePercent');
    const drawsRef: SourceRef =
      deep && draws
        ? calculationRef('Draws: the fewest that reach the opening', [
            inputStep(
              'Blank area',
              'mm²',
              blankAreaMm2,
              `${HYDRO_CALC.blankSize}: the blank with its addendum`,
              runRef(HYDRO_CALC.blankSize, blankRun.run),
            ),
            resultStep(
              'Blank diameter',
              'mm',
              blankDia,
              'sqrt(4 x {Blank area} / pi): the equal-area round blank',
            ),
            inputStep(
              'Opening',
              'mm',
              opening,
              part.drawn
                ? "CAD: the drawn form's opening width"
                : "CAD: the part's narrowest plan width",
            ),
            inputStep(
              'Sheet thickness',
              'mm',
              input.thicknessMm,
              'CAD: the sheet thickness',
            ),
            ...(drawRow
              ? [
                  'Draw Punch Ratio00',
                  'Draw Punch Ratio01',
                  'Draw Punch Ratio02',
                  'Draw Punch Ratio03',
                ]
                  .filter(
                    (c) => Number.isFinite(Number(drawRow[c])) && Number(drawRow[c]) > 0,
                  )
                  .map((c) =>
                    inputStep(
                      c,
                      '%',
                      Number(drawRow[c]),
                      `drawReductionPercentage at ${String(drawRow['Material Thickness (mm)'])} mm`,
                      {
                        kind: 'lookup',
                        domain: HYDROFORMING_DOMAIN,
                        table: 'drawReductionPercentage',
                        column: c,
                        row: {
                          'Material Thickness (mm)': drawRow[
                            'Material Thickness (mm)'
                          ] as number,
                        },
                      },
                    ),
                  )
              : []),
            ...(high && derate != null
              ? [
                  inputStep(
                    'High-strength derate',
                    '%',
                    derate,
                    'Hydroforming variable highStrengthMatlDeratePercent (a high-strength material)',
                    {
                      kind: 'variable',
                      domain: HYDROFORMING_DOMAIN,
                      name: 'highStrengthMatlDeratePercent',
                    },
                  ),
                ]
              : []),
            resultStep(
              'Draws',
              null,
              draws.draws,
              'the fewest draws n with {Blank diameter} x ratio1 x ... x ratio_n <= {Opening} (the last ratio repeating)',
            ),
          ])
        : calculationRef('Draws: one press cycle on a fluid cell press', [
            inputStep(
              'Route',
              null,
              def.label,
              'The route: a fluid cell press forms the part in one cycle',
            ),
            resultStep('Draws', null, 1, 'one draw on Fluid Cell'),
          ]);
    const pad = kit.run(HYDRO_CALC.throwPad, null, {
      throw_pad_used: deep
        ? {
            value: 0,
            source: 'Deep Draw has no throw pad',
            ref: calculationRef('Throw pad: none on a deep draw press', [
              inputStep(
                'Route',
                null,
                def.label,
                'The route: a deep draw press forms with a punch, not a rubber pad',
              ),
              resultStep('Throw Pad Used', null, 0, 'no throw pad on Deep Draw'),
            ]),
          }
        : {
            value: ref.flag('requiredThrowPadDefault') !== false ? 1 : 0,
            source: 'requiredThrowPadDefault',
            ref: {
              kind: 'variable',
              domain: HYDROFORMING_DOMAIN,
              name: 'requiredThrowPadDefault',
            },
          },
    });
    const timing = (m: SandMachine): PressTiming => {
      const none = (outcome: StepOutcome): PressTiming => ({
        outcome,
        ops: [],
        parts: 1,
        partsThatFit: null,
      });
      if (!draws)
        return none(
          fail(
            `drawReductionPercentage has no draw sequence from a ${r2(blankDia)} mm blank to the ${r2(opening)} mm opening at ${input.thicknessMm} mm`,
          ),
        );
      const maxDepth = machineValue(m, 'max_draw_depth_mm');
      if (maxDepth != null && maxDepth > 0 && part.depthMm > maxDepth)
        return none(
          fail(`the part is ${r2(part.depthMm)} mm deep, over its ${maxDepth} mm`),
        );
      let parts = 1;
      let partsThatFit: number | null = null;
      let trayRef: SourceRef | undefined;
      if (deep) {
        const dia = machineValue(m, 'forming_area_dia_mm');
        const tool = machineValue(m, 'max_tool_dia_mm');
        const blankSpan = part.blank.circumscribedDiameterMm + 2 * addendum.mm;
        if (dia == null || !(dia > 0))
          return none(fail('no forming area diameter on file'));
        if (blankSpan > dia)
          return none(
            fail(`the ${r2(blankSpan)} mm blank over its ${dia} mm forming area`),
          );
        if (tool != null && tool > 0 && opening > tool)
          return none(
            fail(`the ${r2(opening)} mm punch over its ${tool} mm tool diameter`),
          );
      } else {
        const len = machineValue(m, 'forming_area_length_mm');
        const wid = machineValue(m, 'forming_area_width_mm');
        const dia = machineValue(m, 'forming_area_dia_mm');
        const round = !(len != null && len > 0 && wid != null && wid > 0);
        const side = dia != null && dia > 0 ? dia / Math.SQRT2 : 0;
        const tray = kit.run(HYDRO_CALC.tray, m, {
          tray_length_mm: seed(
            round ? side : len,
            round
              ? `the inscribed square of its ${dia ?? 0} mm forming area`
              : `its forming area length ${len} mm`,
          ),
          tray_width_mm: seed(
            round ? side : wid,
            round
              ? `the inscribed square of its ${dia ?? 0} mm forming area`
              : `its forming area width ${wid} mm`,
          ),
          requested_parts:
            scenario.partsPerTray != null
              ? {
                  value: requested,
                  source: `${requested} (Cost Guide)`,
                  ref: calculationRef('Parts per tray: set in the Cost Guide', [
                    inputStep(
                      'Parts per tray (Cost Guide)',
                      null,
                      requested,
                      "The part's Cost Guide: the parts on a fluid cell tray, set by the engineer",
                    ),
                    ...(ref.number('defaultNumPartPerFluidCellTray') != null
                      ? [
                          inputStep(
                            'Parts per tray the data gives',
                            null,
                            ref.number('defaultNumPartPerFluidCellTray')!,
                            'Hydroforming variable defaultNumPartPerFluidCellTray',
                            {
                              kind: 'variable',
                              domain: HYDROFORMING_DOMAIN,
                              name: 'defaultNumPartPerFluidCellTray',
                            },
                          ),
                        ]
                      : []),
                    resultStep(
                      'Requested Parts',
                      null,
                      requested,
                      '{Parts per tray (Cost Guide)}',
                    ),
                  ]),
                }
              : {
                  value: requested,
                  source: `${requested} (defaultNumPartPerFluidCellTray)`,
                  ...(ref.number('defaultNumPartPerFluidCellTray') != null
                    ? {
                        ref: {
                          kind: 'variable' as const,
                          domain: HYDROFORMING_DOMAIN,
                          name: 'defaultNumPartPerFluidCellTray',
                        },
                      }
                    : {}),
                },
        });
        if (!('run' in tray)) return none(fail(...tray.reasons));
        partsThatFit = tray.run.outputs['Parts That Fit'] ?? null;
        if (!(tray.sec >= 1))
          return none(fail('the part in its holder does not fit its forming area'));
        parts = tray.sec;
        trayRef = runRef(HYDRO_CALC.tray, tray.run);
      }
      if (!('run' in clean)) return none(fail(...clean.reasons));
      if (!('run' in hand)) return none(fail(...hand.reasons));
      if (!('run' in pad)) return none(fail(...pad.reasons));
      const handSec = deep ? 0 : hand.sec;
      const outcome = kit.timed('Hydroform', m, {
        loading_time_s: kit.lookupSeed('tblMaterialHandling', loadRow, 'Load Time (s)', [
          'Weight (kg)',
        ]),
        unloading_time_s: kit.lookupSeed(
          'tblMaterialHandling',
          unloadRow,
          'Load Time (s)',
          ['Weight (kg)'],
        ),
        draws: {
          value: draws.draws,
          source: deep
            ? `drawReductionPercentage: ${draws.draws} draw(s) from the ${r2(blankDia)} mm blank to the ${r2(opening)} mm opening`
            : 'Fluid Cell forms in one press cycle',
          ref: drawsRef,
        },
        parts_per_cycle: deep
          ? {
              value: parts,
              source: 'Deep Draw forms one part a cycle',
              ref: calculationRef('Parts per Cycle: one on a deep draw press', [
                inputStep(
                  'Route',
                  null,
                  def.label,
                  'The route: a deep draw press draws one blank a stroke',
                ),
                resultStep(
                  'Parts per Cycle',
                  null,
                  parts,
                  'one part a cycle on Deep Draw',
                ),
              ]),
            }
          : withSeedRef(seed(parts, `${HYDRO_CALC.tray}: ${parts}`), trayRef),
        clean_tooling_time_s: withSeedRef(
          seed(clean.sec, `${HYDRO_CALC.clean}: ${r2(clean.sec)} s`),
          runRef(HYDRO_CALC.clean, clean.run),
        ),
        throw_pad_time_s: withSeedRef(
          seed(pad.sec, `${HYDRO_CALC.throwPad}: ${r2(pad.sec)} s`),
          runRef(HYDRO_CALC.throwPad, pad.run),
        ),
        hand_adjusting_time_s: deep
          ? {
              value: handSec,
              source: 'Deep Draw forms the drawn shape whole',
              ref: calculationRef('Hand Adjusting Time: none on a deep draw press', [
                inputStep(
                  'Route',
                  null,
                  def.label,
                  'The route: a deep draw press forms the drawn shape whole, with no flange left to hand-form',
                ),
                resultStep(
                  'Hand Adjusting Time',
                  's',
                  0,
                  'no hand adjusting on Deep Draw',
                ),
              ]),
            }
          : withSeedRef(
              seed(handSec, `${HYDRO_CALC.hand}: ${r2(hand.sec)} s`),
              runRef(HYDRO_CALC.hand, hand.run),
            ),
      });
      if (!outcome.ok) return none(outcome);
      const perCycle = draws.draws / parts;
      const load = Number(loadRow?.['Load Time (s)'] ?? 0);
      const unload = Number(unloadRow?.['Load Time (s)'] ?? 0);
      const fct = machineValue(m, 'machine_forming_cycle_time_s') ?? 0;
      const op = (
        name: string,
        sec: number,
        featureType: string,
        featureIds: string[] = everyFeature,
      ): FeatureOp => ({
        name,
        timeSec: r2(sec * factor),
        featureType,
        count: 1,
        ...(featureIds.length ? { featureIds } : {}),
      });
      const ops = [
        op('Loading', load * draws.draws, 'handling'),
        op(
          `${def.formingOp}${deep && draws.draws > 1 ? ` (${draws.draws} draws)` : ''}${!deep && parts > 1 ? ` (${parts} parts a cycle)` : ''}`,
          fct * perCycle,
          'Form',
          [...features.forms, ...features.bends],
        ),
        ...(deep
          ? []
          : [
              ...(handLength > 0
                ? [
                    op(
                      `Hand Adjusting (${r2(handLength)} mm)`,
                      handSec,
                      'StraightBend',
                      features.bends,
                    ),
                  ]
                : []),
              op('Throw pad', pad.sec * perCycle, 'handling'),
            ]),
        op('Clean Tooling', clean.sec * perCycle, 'cleaning'),
        op('Visual Inspection', inspection, 'inspection'),
        op('Unloading', unload * draws.draws, 'handling'),
      ];
      return { outcome, ops, parts, partsThatFit };
    };
    const criteria = deep
      ? [
          'The blank fits its forming area',
          'The punch is within its tool diameter',
          'The part is within its draw depth',
        ]
      : [
          'At least one part in its holder fits its forming area',
          'The part is within its draw depth',
        ];
    const step = kit.step('Hydroform', (m) => timing(m).outcome, criteria, {
      machines: presses,
      processRoute: def.label,
    });
    const chosen = step.machine ? timing(step.machine) : null;
    const catalogOps = hydroformingCatalogOperations(
      input.catalog ?? [],
      def.label,
      def.formingOp,
      features,
      !deep && handLength > 0,
    );
    const pressLine: ProcessLineCost =
      chosen && !isGap(step.line)
        ? {
            ...step.line,
            featureBreakdown: chosen.ops,
            ...(catalogOps.press.length ? { catalogOperations: catalogOps.press } : {}),
          }
        : step.line;
    const blankLine: ProcessLineCost = isGap(blankStep.line)
      ? blankStep.line
      : {
          ...blankStep.line,
          featureBreakdown: [
            {
              name: 'Blanking // Blank',
              timeSec: r2(blankStep.line.cycleTimeMin * 60),
              featureType: 'Blank',
              count: 1,
              ...(features.blank.length ? { featureIds: features.blank } : {}),
            },
            ...(part.holes.length
              ? [
                  {
                    name: `Piercing // ${part.holes.length} hole(s), in the same stroke`,
                    timeSec: 0,
                    featureType: 'SimpleHole',
                    count: part.holes.length,
                    ...(features.graphHoles.length
                      ? { featureIds: features.graphHoles }
                      : {}),
                  },
                ]
              : []),
          ],
          ...(catalogOps.blank.length ? { catalogOperations: catalogOps.blank } : {}),
        };
    const lines = [blankLine, pressLine];
    const complete = lines.every((l) => !isGap(l));
    const partsPerTray = chosen?.parts ?? 1;
    const { tools, warnings: toolWarnings } = hydroformTooling({
      kit,
      ref,
      routeKey: def.key,
      part,
      thicknessMm: input.thicknessMm,
      material: { materialType: material.materialType, utsMpa: material.utsMpa },
      draws: draws?.draws ?? 1,
      partsPerTray,
      toolShop: input.toolShop,
      intensifier: scenario.intensifier,
      amortizationParts: scenario.amortizationParts,
      blankAreaMm2,
    });
    const materialUsd = materialRun.sec;
    return {
      key: def.key,
      label: def.label,
      lines,
      material: {
        costUsd: materialUsd,
        grossKg: nest.grossKgPerPart,
        blankKg,
        partKg,
        blankAreaMm2,
        addendumMm: addendum.mm,
        run: materialRun.run,
        blankRun: blankRun.run,
      },
      blankingForceKn: forceKn,
      draws: draws?.draws ?? 0,
      drawRatiosPct: draws?.ratiosPct ?? [],
      partsPerTray,
      partsThatFit: deep ? null : (chosen?.partsThatFit ?? null),
      press: step.machine
        ? {
            name: step.machine.name,
            formingCycleTimeS:
              machineValue(step.machine, 'machine_forming_cycle_time_s') ?? 0,
          }
        : null,
      handAdjustingLengthMm: deep ? 0 : handLength,
      throwPadAreaMm2: !deep && 'run' in pad ? (pad.run.outputs['Pad Area'] ?? 0) : 0,
      cappingTools: capping,
      tooling: tools,
      totalUsd: complete
        ? r2(materialUsd + lines.reduce((s, l) => s + l.totalCost, 0))
        : null,
      complete,
      warnings: [...warnings, ...toolWarnings],
    };
  });
  return { routes, missing: [] };
}

export function chooseHydroformingRoute(
  routes: readonly HydroformingRoute[],
  rule: HydroformingRule,
  chosen: HydroformingRouteKey | null,
): { route: HydroformingRoute | null; note: string | null } {
  if (routes.length === 0) return { route: null, note: null };
  const money = (n: number) => `${n.toFixed(2)} USD`;
  const gapOf = (l: ProcessLineCost) =>
    l.physicsGap && 'reason' in l.physicsGap ? l.physicsGap.reason : l.process;
  const said = (r: HydroformingRoute) =>
    r.complete && r.totalUsd != null
      ? `${r.label} ${money(r.totalUsd)}`
      : `${r.label} incomplete (${r.lines.filter(isGap).map(gapOf).join('; ')})`;
  const ruleLabel = HYDROFORMING_ROUTE_LABEL[rule.route];
  const ruleText =
    `memory's rule: depth / width ${r2(rule.depthMm)} / ${r2(rule.widthMm)} = ${rule.ratio.toFixed(2)} (${rule.basis}), ` +
    `${rule.ratio >= rule.threshold ? 'at or above' : 'below'} fluidCellFormingRatioThreshold ${rule.threshold}, gives ${ruleLabel}`;
  const other = (pick: HydroformingRoute) =>
    routes
      .filter((r) => r !== pick)
      .map(said)
      .join('; ');
  const user = chosen ? routes.find((r) => r.key === chosen) : undefined;
  if (user)
    return {
      route: user,
      note: `Sheet Metal - Hydroforming: ${user.label} is set in the Cost Guide (${ruleText}). ${other(user)}.`,
    };
  const byRule = routes.find((r) => r.key === rule.route);
  if (byRule?.complete)
    return {
      route: byRule,
      note: `Sheet Metal - Hydroforming: ${byRule.label} is quoted, ${ruleText}. ${other(byRule)}.`,
    };
  const complete = routes.find((r) => r.complete);
  if (complete)
    return {
      route: complete,
      note: `Sheet Metal - Hydroforming: ${complete.label} is quoted: ${ruleText}, but that route is incomplete. ${other(complete)}.`,
    };
  const pick = [...routes].sort(
    (a, b) => a.lines.filter(isGap).length - b.lines.filter(isGap).length,
  )[0];
  return {
    route: pick,
    note: `Sheet Metal - Hydroforming: no route is complete (${ruleText}); ${pick.label} has the fewest gaps. ${other(pick)}.`,
  };
}
