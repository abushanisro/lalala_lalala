import type { ProcessLineCost } from '../../dto/cost-breakdown.dto';
import type { DomainCalculatorSpec } from '../shared/calculators/domain-calculator-spec';
import {
  runReferenceCalculator,
  type CalcSeed,
  type ReferenceCalcRun,
  type ReferenceCalculatorDef,
} from '../shared/calculators/reference-calculator';
import type { CostContext } from '../casting/casting-finishing';
import { machineValue, type SandMachine } from '../casting/sand/sand-machines';
import type { SandReference } from '../casting/sand/sand-reference';
import {
  seedsFor,
  type SeedProvider,
  type SeedProviders,
} from '../casting/sand/sand-seeds';
import {
  selectAndCost,
  type CostedStep,
  type StepOutcome,
} from '../casting/sand/sand-steps';
import type { CadEvidenceKey } from '../shared/cad-evidence';
import {
  batchSizeSeed,
  derivedSeed,
  inputStep,
  resultStep,
  runRef,
  seedStep,
  withSeedRef,
} from '../shared/calculators/seed-refs';
import { noCostFeatureLine } from '../shared/core/engine-kernel';
import { sawBundle } from '../stock/band-saw';
import {
  LASER_SPEED_SOURCE,
  extrusionDieUsd,
  laserChartOf,
  laserMaterialFactor,
  rotaryDrawDieSetUsd,
} from './bar-tube-research';

export const BAR_TUBE_DOMAIN = 'bar_tube';
export const BAR_TUBE_PROCESS_GROUP = 'Bar and Tube Fabrication';

export const barTubeClass = (process: string) =>
  `bar_tube_fab_${process
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '_')
    .replace(/^_|_$/g, '')}`;

const SAWS = ['Band Saw', 'Circular Saw', 'Reciprocating Saw'] as const;
type Saw = (typeof SAWS)[number];
const SAW_KERF: Record<Saw, string> = {
  'Band Saw': 'bandSawKerf',
  'Circular Saw': 'circSawKerf',
  'Reciprocating Saw': 'recipSawKerf',
};
const SAW_BUNDLE: Record<Saw, string> = {
  'Band Saw': 'maxPartsPerBundleBandSaw',
  'Circular Saw': 'maxPartsPerBundleCircSaw',
  'Reciprocating Saw': 'maxPartsPerBundleRecipSaw',
};
const FORM_PROCESS: Readonly<Record<string, string>> = {
  flare: 'Flaring',
  flange: 'Flanging',
  expansion: 'Expansion',
  reduction: 'Reduction',
  flattening: 'Flattening',
  knurl: 'Knurling',
};
const END_CUT_PROCESS: Readonly<Record<string, string>> = {
  notch: 'Notching',
  slot: 'Slotting',
};
const STOCK_BENDING = [
  'Rotary Draw Bending',
  'Compression Bending',
  '2 Roll Bending',
  '3 Roll Bending',
  '4 Roll Bending',
  'Bar Bend Brake',
] as const;
const PROFILE_BENDING = ['Profile CNC Bend', 'Profile 3 Roll Bend'] as const;
const PLATE_CUTTING = [
  { key: 'plate_laser', process: 'Sheet Laser Cut', machineType: 'Laser Cut' },
  { key: 'plate_plasma', process: 'Sheet Plasma Cut', machineType: 'Plasma Cut' },
  { key: 'plate_oxyfuel', process: 'Sheet OxyFuel Cut', machineType: 'OxyFuel Cut' },
] as const;
const BILLET_TEMP_C = 480;

export const BAR_TUBE_ROUTES = [
  { key: 'saw', label: 'Saw and punch' },
  { key: 'laser', label: 'Tube laser' },
  { key: 'extrusion', label: 'Extrusion' },
  { key: 'plate_laser', label: 'Plate laser' },
  { key: 'plate_plasma', label: 'Plate plasma' },
  { key: 'plate_oxyfuel', label: 'Plate oxyfuel' },
] as const;
export type BarTubeRouteKey = (typeof BAR_TUBE_ROUTES)[number]['key'];

export const STOCK_PRICE_FORM: Readonly<Record<string, string>> = {
  ROUND_TUBE: 'round_tube',
  SQUARE_TUBE: 'square_tube',
  RECTANGULAR_TUBE: 'rectangular_tube',
  ROUND_BAR: 'round_bar',
  SQUARE_BAR: 'square_bar',
  RECTANGULAR_BAR: 'rectangular_bar',
  HEX_BAR: 'hex_bar',
  ANGLE_BAR: 'angle_bar',
  CHANNEL_BAR: 'channel_bar',
  I_BEAM: 'i_beam',
  T_BEAM: 't_beam',
  PLATE: 'plate',
};
const TUBES = new Set(['ROUND_TUBE', 'SQUARE_TUBE', 'RECTANGULAR_TUBE']);
const ROUND = new Set(['ROUND_TUBE', 'ROUND_BAR']);
const FLAT_BARS = new Set(['RECTANGULAR_BAR', 'ANGLE_BAR']);

const CALC = (name: string) => `Bar and Tube - ${name}`;
export const BAR_TUBE_CALC = {
  stock: CALC('Stock per part'),
  plate: CALC('Plate per part'),
  billet: CALC('Extrusion billet'),
  saw: CALC('Saw cut'),
  shear: CALC('Shear'),
  tubeLaser: CALC('Tube laser'),
  punching: CALC('Punching'),
  endForming: CALC('End forming'),
  rotaryDraw: CALC('Rotary draw bending'),
  compression: CALC('Compression bending'),
  brake: CALC('Bar bend brake'),
  roll: CALC('Roll bending'),
  profileRoll: CALC('Profile 3 roll bend'),
  profileCnc: CALC('Profile CNC bend'),
  plateCut: CALC('Plate cutting'),
  extrusion: CALC('Extrusion'),
  billetPreheat: CALC('Billet preheat'),
  diePreheat: CALC('Die preheat'),
} as const;

const r2 = (n: number) => Math.round(n * 100) / 100;
const r3 = (n: number) => Math.round(n * 1000) / 1000;
const fail = (...reasons: string[]): StepOutcome => ({ ok: false, reasons });
const isGap = (l: ProcessLineCost) => l.physicsGap != null;
type Row = Readonly<Record<string, unknown>>;

export interface BarTubeSection {
  areaMm2: number;
  widthMm: number;
  heightMm: number;
  outerPerimeterMm: number;
  odMm: number | null;
  wallMm: number | null;
  circumscribingDiameterMm: number | null;
  hollows?: number | null;
}
export interface BarTubeBend {
  clrMm: number;
  angleDeg: number;
  clockAngleDeg?: number | null;
  arcLengthMm?: number | null;
}
export interface BarTubeHole {
  featureType: string;
  diameterMm: number;
  stationMm: number | null;
}
export interface BarTubeOpening {
  perimeterMm: number;
  stationMm: number | null;
}
export interface BarTubeEnd {
  end: 'start' | 'end';
  variant: string;
  cutAngleDeg: number | null;
  cutPerimeterMm: number | null;
}
export interface BarTubePlate {
  thicknessMm: number;
  cutLengthMm: number;
  pierces: number;
  blankLengthMm: number;
  blankWidthMm: number;
  faceAreaMm2: number;
}

export interface BarTubePart {
  stockForm: string;
  section: BarTubeSection;
  developedLengthMm: number;
  bends: readonly BarTubeBend[];
  holes: readonly BarTubeHole[];
  complexHoles: readonly BarTubeOpening[];
  cutouts: readonly BarTubeOpening[];
  ends: readonly BarTubeEnd[];
  forms: ReadonlyArray<{ end: 'start' | 'end'; variant: string }>;
  plate?: BarTubePlate | null;
  enclosing?: { reason: string; partVolumeMm3: number | null } | null;
}

export interface BarTubeMaterial {
  id: string;
  name: string;
  cutCodeFamily: string | null;
  cutCode: number | null;
  materialType?: string | null;
  densityKgM3: number | null;
  utsMpa?: number | null;
  yieldMpa?: number | null;
  costPerKgUsd?: number | null;
  specificHeatJKgK?: number | null;
  exitSpeedMaxMmS?: number | null;
  stockPricePerKgUsd: number | null;
  stockPriceSource: string | null;
}

export interface BarTubeScenario {
  batchSize: number;
  route: BarTubeRouteKey | null;
  amortizationParts?: number | null;
}

export interface BarTubeTool {
  key: string;
  description: string;
  detail: string;
  costUsd: number | null;
  perPartUsd: number | null;
}

export interface BarTubeRouteInput {
  ref: SandReference;
  spec: DomainCalculatorSpec;
  calculators: Readonly<Record<string, ReferenceCalculatorDef>>;
  material: BarTubeMaterial;
  part: BarTubePart;
  machinesByClass: Readonly<Record<string, readonly SandMachine[]>>;
  scenario: BarTubeScenario;
  costContext: CostContext;
}

export interface BarTubeBendPlan {
  index: number;
  clrMm: number;
  angleDeg: number;
  method: string | null;
  toolKey: string | null;
  mandrel: boolean;
  reason: string | null;
}

export interface BarTubeRoute {
  key: BarTubeRouteKey;
  label: string;
  lines: ProcessLineCost[];
  material: {
    costUsd: number | null;
    massKg: number;
    partKg: number;
    partsPerStock: number | null;
    run: ReferenceCalcRun | null;
    missing: string | null;
  };
  bendPlan: BarTubeBendPlan[];
  tooling: BarTubeTool[];
  totalUsd: number | null;
  complete: boolean;
  warnings: string[];
}
export interface BarTubeRouteGap {
  key: BarTubeRouteKey;
  label: string;
  reason: string;
}

export function rotaryDrawCapacityMm(name: string): number | null {
  const mm = /(\d+(?:\.\d+)?)\s*mm\s*Max Tube Diameter/i.exec(name);
  if (mm) return Number(mm[1]);
  const silfax = /Silfax SE\s*(\d+)/i.exec(name);
  if (silfax) return Number(silfax[1]);
  const pines =
    /Pines Model\s+(\d+)(?:\s+(\d+)\/(\d+))?$|Pines Model\s+(\d+)\/(\d+)$/i.exec(
      name.trim(),
    );
  if (pines) {
    const inches = pines[4]
      ? Number(pines[4]) / Number(pines[5])
      : Number(pines[1]) + (pines[2] ? Number(pines[2]) / Number(pines[3]) : 0);
    return r2(inches * 25.4);
  }
  return null;
}

export const BAR_TUBE_ROUTE_CLASSES: readonly string[] = [
  ...SAWS,
  'Shear',
  'Punching',
  'Tube Laser',
  ...Object.values(FORM_PROCESS),
  ...Object.values(END_CUT_PROCESS),
  ...STOCK_BENDING,
  ...PROFILE_BENDING,
  ...PLATE_CUTTING.map((p) => p.process),
  'Extrusion',
  'Billet Preheat',
  'Die Preheat',
].map(barTubeClass);

export function buildBarTubeRoutes(input: BarTubeRouteInput): {
  routes: BarTubeRoute[];
  gaps: BarTubeRouteGap[];
  missing: string[];
} {
  const { ref, part, scenario, material } = input;
  const none = (...missing: string[]) => ({ routes: [], gaps: [], missing });
  const num = (name: string) => ref.number(name);
  if (material.densityKgM3 == null || !(material.densityKgM3 > 0))
    return none(`${material.name}: its density`);
  const sec = part.section;
  const tube = TUBES.has(part.stockForm);
  const outsideSize = Math.max(sec.widthMm, sec.heightMm);
  const diagonal =
    sec.circumscribingDiameterMm ??
    (ROUND.has(part.stockForm) ? outsideSize : Math.hypot(sec.widthMm, sec.heightMm));
  const thickness = sec.wallMm ?? Math.min(sec.widthMm, sec.heightMm);

  const cadSeed = (
    value: number,
    source: string,
    evidence: CadEvidenceKey,
  ): CalcSeed => ({ value, source, ref: { kind: 'cad', evidence } });
  const cad: Record<string, CalcSeed | undefined> = {
    developed_length: cadSeed(
      part.developedLengthMm,
      'the centreline: straights and bend arcs, end to end (mm)',
      'developed_length',
    ),
    section_area: cadSeed(
      sec.areaMm2,
      'the cross-section cut normal to the centreline (mm²)',
      'section_area',
    ),
  };
  const named =
    (values: Readonly<Record<string, CalcSeed | undefined>>): SeedProvider =>
    (key) =>
      values[key.split(' (')[0]!.trim()] ?? values[key] ?? null;
  const variable: SeedProvider = (name) => {
    const value = num(name);
    return value == null
      ? null
      : {
          value,
          source: `Bar and tube variable ${name}${ref.unit(name) ? ` (${ref.unit(name)})` : ''}`,
          ref: { kind: 'variable', domain: BAR_TUBE_DOMAIN, name },
        };
  };
  const materialValues: Readonly<
    Record<string, { value: number | null | undefined; label: string }>
  > = {
    density_kg_m3: { value: material.densityKgM3, label: 'density (kg/m³)' },
    cost: { value: material.costPerKgUsd, label: 'price (USD/kg)' },
    specific_heat_rt_j_kg_k: {
      value: material.specificHeatJKgK,
      label: 'specific heat (J/kg·K)',
    },
    extrusion_exit_speed_max_mm_s: {
      value: material.exitSpeedMaxMmS,
      label: 'fastest extrusion exit speed (mm/s)',
    },
  };
  const materialProvider: SeedProvider = (column) => {
    const v = materialValues[column];
    return v?.value == null
      ? null
      : {
          value: v.value,
          source: `${material.name}: ${v.label}`,
          ref: {
            kind: 'material',
            materialId: material.id,
            materialName: material.name,
            column,
          },
        };
  };
  type Run = { run: ReferenceCalcRun } | { reasons: string[] };
  const run = (
    calculator: string,
    machine: SandMachine | null,
    engine: Record<string, CalcSeed | undefined>,
    lookups: Record<string, CalcSeed | undefined> = {},
  ): Run => {
    const calc = input.spec.calculators.find((c) => c.name === calculator);
    if (!calc) return { reasons: [`${calculator} is not in the calculator spec`] };
    const providers: SeedProviders = {
      variable,
      cad: named(cad),
      engine: named(engine),
      lookup: named(lookups),
      scenario: named({ batch_size: batchSizeSeed(scenario.batchSize) }),
      material: materialProvider,
      machine: (key) => {
        const value = machine ? machineValue(machine, key) : null;
        return value == null || !machine
          ? null
          : {
              value,
              source: `machine ${machine.name}: ${key}`,
              ref: {
                kind: 'machine',
                machineId: machine.id,
                machineName: machine.name,
                machineClass: machine.machineClass,
                location: machine.location,
                column: key,
              },
            };
      },
    };
    const { seeds, missing } = seedsFor(calc, providers);
    if (missing.length) return { reasons: missing.map((m) => `${calculator}: ${m}`) };
    const result = runReferenceCalculator(
      input.calculators,
      calculator,
      seeds,
      calc.output ?? 'Cycle Time',
    );
    return result.value == null ? { reasons: result.missing } : { run: result };
  };
  const seed = (value: number, source: string): CalcSeed => ({ value, source });
  const CAD_BT =
    'CAD: the part measured along its centreline (cad-engine bar and tube measurements)';
  const listSeed = (
    value: number,
    source: string,
    name: string,
    items: ReadonlyArray<readonly [string, string | number, (string | null)?]>,
    formula: string,
    unit: string | null = null,
  ): CalcSeed =>
    derivedSeed(value, source, name, [
      ...items.map(([l, v, u]) => inputStep(l, u ?? null, v, CAD_BT)),
      resultStep(name, unit, value, formula),
    ]);
  const bendItem = (b: BarTubeBend, i: number) =>
    [
      `Bend ${i + 1}`,
      `CLR ${r2(b.clrMm)} mm, ${r2(b.angleDeg)} degrees${b.clockAngleDeg ? `, its plane rotated ${r2(b.clockAngleDeg)} degrees` : ''}`,
    ] as const;
  const endItem = (e: { end: string; variant: string; cutAngleDeg?: number | null }) =>
    [
      `The ${e.end} end`,
      `${e.variant}${(e.cutAngleDeg ?? 0) > 0.5 ? `, cut at ${r2(e.cutAngleDeg!)} degrees` : ''}`,
    ] as const;
  const machineRef = (m: SandMachine, column: string) => ({
    kind: 'machine' as const,
    machineId: m.id,
    machineName: m.name,
    machineClass: m.machineClass,
    location: m.location,
    column,
  });
  const variableStep = (label: string, name: string) =>
    inputStep(
      label,
      ref.unit(name) ?? null,
      num(name) ?? 'not set',
      `Bar and tube variable ${name}`,
      { kind: 'variable', domain: BAR_TUBE_DOMAIN, name },
    );
  const lookupSeed = (
    table: string,
    row: Row | undefined,
    column: string,
    identity: readonly string[],
  ): CalcSeed | undefined => {
    if (!row || row[column] == null || !Number.isFinite(Number(row[column])))
      return undefined;
    const id = Object.fromEntries(identity.map((c) => [c, row[c] as string | number]));
    return {
      value: Number(row[column]),
      source: `${table} (${identity.map((c) => `${c} ${row[c]}`).join(', ')}): ${column}`,
      lookup: true,
      match: { table, row: id },
      ref: { kind: 'lookup', domain: BAR_TUBE_DOMAIN, table, column, row: id },
    };
  };
  const step = (
    process: string,
    evaluate: (m: SandMachine) => StepOutcome,
    criteria: string[],
  ): CostedStep =>
    selectAndCost({
      process,
      machineClass: barTubeClass(process),
      machines: input.machinesByClass[barTubeClass(process)] ?? [],
      evaluate,
      criteria,
      batchSize: scenario.batchSize,
      costContext: input.costContext,
      ref,
      partName: 'part',
      processGroup: BAR_TUBE_PROCESS_GROUP,
    });
  const timed = (
    calculator: string,
    m: SandMachine,
    engine: Record<string, CalcSeed | undefined>,
    lookups: Record<string, CalcSeed | undefined> = {},
    extra: Record<string, unknown> = {},
  ): StepOutcome => {
    const r = run(calculator, m, engine, lookups);
    return 'run' in r
      ? ({
          ok: true,
          sec: r.run.value!,
          run: r.run,
          energyCostUsd: 0,
          notes: [],
          ...extra,
        } as StepOutcome)
      : fail(...r.reasons);
  };
  const fitsStock = (m: SandMachine): string | null => {
    const maxD = machineValue(m, 'max_stock_diameter_mm');
    if (maxD != null && diagonal > maxD + 1e-6)
      return `takes stock up to ${maxD} mm across, the section is ${r2(diagonal)} mm`;
    const maxH = machineValue(m, 'max_stock_height_mm');
    const maxW = machineValue(m, 'max_stock_width_mm');
    if (maxH != null && Math.min(sec.widthMm, sec.heightMm) > maxH + 1e-6)
      return `takes stock up to ${maxH} mm high, the section is ${r2(Math.min(sec.widthMm, sec.heightMm))} mm`;
    if (maxW != null && outsideSize > maxW + 1e-6)
      return `takes stock up to ${maxW} mm wide, the section is ${r2(outsideSize)} mm`;
    const minD = machineValue(m, 'min_stock_dia_mm');
    if (minD != null && outsideSize < minD - 1e-6)
      return `takes stock from ${minD} mm across, the section is ${r2(outsideSize)} mm`;
    return null;
  };
  const partKg = part.plate
    ? (part.plate.faceAreaMm2 * part.plate.thicknessMm * material.densityKgM3) / 1e9
    : (part.developedLengthMm * sec.areaMm2 * material.densityKgM3) / 1e9;
  const netKg =
    part.enclosing?.partVolumeMm3 != null
      ? (part.enclosing.partVolumeMm3 * material.densityKgM3) / 1e9
      : partKg;
  const enclosedShape = part.enclosing
    ? [
        noCostFeatureLine({
          reason:
            `The part's shape within the ${r2(sec.widthMm)} x ${r2(sec.heightMm)} mm ${part.stockForm.toLowerCase().replace(/_/g, ' ')} it is sawn from: ` +
            `not a bar and tube operation (the part is not a length of bar, tube or profile: ${part.enclosing.reason})`,
          processGroup: BAR_TUBE_PROCESS_GROUP,
        }),
      ]
    : [];
  const handling = (process: string): Record<string, CalcSeed | undefined> => {
    const row = ref
      .table('material_handling')
      .filter((r) => r['Process Name'] === process)
      .sort((a, b) => Number(a['Weight (kg)']) - Number(b['Weight (kg)']))
      .find((r) => Number(r['Weight (kg)']) >= partKg - 1e-9);
    const id = ['Process Name', 'Weight (kg)'];
    return {
      'material_handling.Load Time (s)': lookupSeed(
        'material_handling',
        row,
        'Load Time (s)',
        id,
      ),
      'material_handling.Manipulation Time (s)': lookupSeed(
        'material_handling',
        row,
        'Manipulation Time (s)',
        id,
      ),
      'material_handling.Unload Time (s)': lookupSeed(
        'material_handling',
        row,
        'Unload Time (s)',
        id,
      ),
    };
  };

  const roundHoles = part.holes;
  const openings = roundHoles.length + part.complexHoles.length + part.cutouts.length;
  const stations = [...roundHoles, ...part.complexHoles, ...part.cutouts]
    .map((o) => o.stationMm)
    .filter((s): s is number => s != null);
  const indexMm = stations.length > 1 ? Math.max(...stations) - Math.min(...stations) : 0;
  const angled = part.ends.filter((e) => (e.cutAngleDeg ?? 0) > 0.5);
  const maxCutAngle = Math.max(0, ...angled.map((e) => e.cutAngleDeg ?? 0));
  const endCuts = part.ends.filter((e) => END_CUT_PROCESS[e.variant]);
  const forms = part.forms.filter((f) => FORM_PROCESS[f.variant]);
  const unknownForms = part.forms
    .filter((f) => !FORM_PROCESS[f.variant])
    .map((f) => f.variant);

  const stockPriceSeed = (): CalcSeed => {
    const price = material.stockPricePerKgUsd;
    return derivedSeed(
      price ?? 0,
      price != null
        ? `${material.stockPriceSource ?? 'material_stock_prices'} (USD/kg)`
        : 'no stock price on file',
      'Stock price',
      [
        inputStep(
          'Material',
          null,
          material.name,
          `${material.name}: its Raw Materials record`,
          {
            kind: 'material',
            materialId: material.id,
            materialName: material.name,
            column: 'name',
          },
        ),
        inputStep(
          'Stock form',
          null,
          part.stockForm.toLowerCase().replace(/_/g, ' '),
          'the form the part is cut from',
        ),
        inputStep(
          'Price',
          'USD/kg',
          price ?? 'none on file',
          material.stockPriceSource ??
            'material_stock_prices: no row for the form at the location',
        ),
        resultStep(
          'Price per kg',
          'USD/kg',
          price ?? 0,
          price != null ? "the location's price of the form" : 'not priced',
        ),
      ],
    );
  };
  const stockFor = (
    kerfMm: number,
    kerfSource: string,
    kerfVariable: string | null = null,
  ): { run: ReferenceCalcRun | null; reasons: string[] } => {
    const r = run(BAR_TUBE_CALC.stock, null, {
      price_per_kg: stockPriceSeed(),
      kerf_mm: kerfVariable
        ? {
            value: kerfMm,
            source: kerfSource,
            ref: { kind: 'variable', domain: BAR_TUBE_DOMAIN, name: kerfVariable },
          }
        : derivedSeed(kerfMm, kerfSource, 'Kerf', [
            inputStep('Cut', null, kerfSource, kerfSource),
            resultStep('Kerf', 'mm', kerfMm, 'no kerf'),
          ]),
    });
    return 'run' in r ? { run: r.run, reasons: [] } : { run: null, reasons: r.reasons };
  };

  const formSteps = (): CostedStep[] => {
    const byProcess = new Map<string, number>();
    for (const f of forms)
      byProcess.set(
        FORM_PROCESS[f.variant]!,
        (byProcess.get(FORM_PROCESS[f.variant]!) ?? 0) + 1,
      );
    return [...byProcess].map(([process, ends]) =>
      step(
        process,
        (m) => {
          const fit = fitsStock(m);
          if (fit) return fail(fit);
          return timed(BAR_TUBE_CALC.endForming, m, {
            ends: listSeed(
              ends,
              `${ends} end(s) ${process.toLowerCase()} (the cad-engine's end forms)`,
              'Ends',
              forms.filter((f) => FORM_PROCESS[f.variant] === process).map(endItem),
              `the ends whose form is ${process.toLowerCase()}`,
            ),
          });
        },
        ['The stock fits its diameter range'],
      ),
    );
  };

  const difficulty = ref.table('bending_difficulty_factor');
  const toolKeyOf = (b: BarTubeBend): { key: string | null; reason: string | null } => {
    if (!tube || sec.wallMm == null) return { key: null, reason: null };
    const wf = outsideSize / sec.wallMm;
    const dob = b.clrMm / outsideSize;
    const wfs = [...new Set(difficulty.map((r) => Number(r['Wall Factor'])))].sort(
      (a, c) => a - c,
    );
    const wfRow = wfs.find((w) => w >= wf - 1e-9);
    if (wfRow == null)
      return {
        key: null,
        reason: `a wall factor of ${r2(wf)} (OD / wall) is beyond bending_difficulty_factor (up to ${wfs[wfs.length - 1]})`,
      };
    const rows = difficulty
      .filter((r) => Number(r['Wall Factor']) === wfRow)
      .sort((a, c) => Number(a['D Of Bend']) - Number(c['D Of Bend']));
    const row = [...rows].reverse().find((r) => Number(r['D Of Bend']) <= dob + 1e-9);
    if (!row)
      return {
        key: null,
        reason: `a ${r2(dob)} D bend (CLR / OD) is tighter than bending_difficulty_factor lists at wall factor ${wfRow} (from ${rows[0]?.['D Of Bend']} D)`,
      };
    return { key: String(row['Tool Key']), reason: null };
  };
  const needsMandrel = (key: string | null) => key != null && key.slice(1) !== '0';
  const tableD = difficulty.map((r) => Number(r['D Of Bend'])).filter((d) => d > 0);
  const maxDrawD = tableD.length ? Math.max(...tableD) : null;
  const dOf = (b: BarTubeBend) => b.clrMm / outsideSize;
  const drawRange = (bends: readonly BarTubeBend[]): string | null => {
    const big = bends.find((b) => maxDrawD != null && dOf(b) > maxDrawD + 1e-9);
    return big
      ? `a ${r2(dOf(big))} D bend (CLR / outside size) is beyond draw bending (bending_difficulty_factor lists up to ${maxDrawD} D): it is rolled`
      : null;
  };
  const rollRange = (bends: readonly BarTubeBend[]): string | null => {
    const tight = bends.find((b) => maxDrawD != null && dOf(b) <= maxDrawD + 1e-9);
    return tight
      ? `a ${r2(dOf(tight))} D bend is within draw bending (up to ${maxDrawD} D, bending_difficulty_factor): a roll bender makes larger radii`
      : null;
  };
  const strengthPasses = (() => {
    const refUts = num('referenceTensileStrength');
    return material.utsMpa != null && refUts != null && material.utsMpa > refUts
      ? Math.ceil(material.utsMpa / refUts)
      : 1;
  })();
  const speedFactor =
    material.utsMpa != null &&
    material.yieldMpa != null &&
    material.yieldMpa >= 0.9 * material.utsMpa
      ? (num('rollingSpeedAdjustmentFactor') ?? 1)
      : 1;
  const arcOf = (b: BarTubeBend) =>
    b.arcLengthMm ?? (b.clrMm * b.angleDeg * Math.PI) / 180;
  const rotationsOf = (bends: readonly BarTubeBend[]) =>
    bends.filter((b, i) => i > 0 && Math.abs(b.clockAngleDeg ?? 0) > 0.5).length;
  const aluminium = /alumin/i.test(material.materialType ?? material.name);

  const bendStep = (process: string, bends: readonly BarTubeBend[]): CostedStep => {
    const n = bends.length;
    const keys = bends.map(toolKeyOf);
    const maxAngle = Math.max(...bends.map((b) => b.angleDeg));
    const arc = bends.reduce((s, b) => s + arcOf(b), 0);
    const bendsSeed = listSeed(
      n,
      `${n} bend(s)`,
      'Bends',
      bends.map(bendItem),
      'the bends counted',
    );
    const rotations = listSeed(
      rotationsOf(bends),
      'bends after a plane rotation (clock angle not 0)',
      'Rotations',
      bends.map(bendItem),
      'the bends after the first whose plane is rotated (clock angle not 0)',
    );
    const strengthSteps = () => [
      inputStep(
        'UTS',
        'MPa',
        material.utsMpa ?? 'not on file',
        `${material.name}: uts_mpa`,
        {
          kind: 'material',
          materialId: material.id,
          materialName: material.name,
          column: 'uts_mpa',
        },
      ),
      variableStep('Reference tensile strength', 'referenceTensileStrength'),
    ];
    const passesSeed = (
      passes: number,
      source: string,
      extra: ReturnType<typeof inputStep>[] = [],
      formula = 'ceil({UTS} / {Reference tensile strength}) when the UTS is above it, else 1',
    ) =>
      derivedSeed(passes, source, 'Passes', [
        ...strengthSteps(),
        ...extra,
        resultStep('Passes', null, passes, formula),
      ]);
    const angleOk = (m: SandMachine) => {
      const a = machineValue(m, 'max_bend_angle_deg');
      return a != null && maxAngle > a + 1e-6
        ? `bends up to ${a} degrees, a bend is ${r2(maxAngle)}`
        : null;
    };
    switch (process) {
      case 'Rotary Draw Bending':
        return step(
          process,
          (m) => {
            if (!(
              tube || ['ROUND_BAR', 'SQUARE_BAR', 'HEX_BAR'].includes(part.stockForm)
            ))
              return fail(
                `a rotary draw bender bends tube and round, square or hex bar, not ${part.stockForm.toLowerCase().replace(/_/g, ' ')}`,
              );
            const range = drawRange(bends);
            if (range) return fail(range);
            const cap = rotaryDrawCapacityMm(m.name);
            if (cap == null)
              return fail('no tube capacity on file (the machine name gives none)');
            if (diagonal > cap + 1e-6)
              return fail(
                `bends tube up to ${cap} mm (its name), the section is ${r2(diagonal)} mm`,
              );
            const why = angleOk(m) ?? keys.find((k) => k.reason)?.reason;
            if (why) return fail(why);
            const mandrels = keys.filter((k) => needsMandrel(k.key)).length;
            return timed(BAR_TUBE_CALC.rotaryDraw, m, {
              bends: bendsSeed,
              rotations,
              mandrel_bends: derivedSeed(
                mandrels,
                mandrels
                  ? `bends whose tool key (bending_difficulty_factor: ${[...new Set(keys.map((k) => k.key))].join(', ')}) needs a mandrel`
                  : 'no bend needs a mandrel',
                'Mandrel bends',
                [
                  ...keys.map((k, i) =>
                    inputStep(
                      `Bend ${i + 1} tool key`,
                      null,
                      k.key ?? 'none',
                      'bending_difficulty_factor: the row at the wall factor (OD / wall, rounded up) and D of bend (CLR / OD, rounded down)',
                      k.key
                        ? {
                            kind: 'lookup',
                            domain: BAR_TUBE_DOMAIN,
                            table: 'bending_difficulty_factor',
                            column: 'Tool Key',
                            row: { 'Tool Key': k.key },
                          }
                        : undefined,
                    ),
                  ),
                  resultStep(
                    'Mandrel Bends',
                    null,
                    mandrels,
                    'the bends whose tool key is not x0 (a mandrel is needed)',
                  ),
                ],
              ),
            });
          },
          [
            'Its tube capacity (machine name) takes the section',
            'Its max bend angle',
            'bending_difficulty_factor lists the wall factor and D of bend',
          ],
        );
      case 'Compression Bending':
        return step(
          process,
          (m) => {
            if (!tube || !ROUND.has(part.stockForm))
              return fail('compression bending is for round tube');
            const range = drawRange(bends);
            if (range) return fail(range);
            const lim = (k: string) => machineValue(m, k);
            if (
              lim('max_tube_diameter_mm') != null &&
              outsideSize > lim('max_tube_diameter_mm')! + 1e-6
            )
              return fail(
                `bends tube up to ${lim('max_tube_diameter_mm')} mm, the tube is ${r2(outsideSize)} mm`,
              );
            if (
              lim('min_tube_diameter_mm') != null &&
              outsideSize < lim('min_tube_diameter_mm')! - 1e-6
            )
              return fail(
                `bends tube from ${lim('min_tube_diameter_mm')} mm, the tube is ${r2(outsideSize)} mm`,
              );
            const clrs = bends.map((b) => b.clrMm);
            if (
              lim('max_center_line_radius_mm') != null &&
              Math.max(...clrs) > lim('max_center_line_radius_mm')! + 1e-6
            )
              return fail(
                `bends to a ${lim('max_center_line_radius_mm')} mm CLR at most, a bend is ${r2(Math.max(...clrs))} mm`,
              );
            if (
              lim('min_center_line_radius_mm') != null &&
              Math.min(...clrs) < lim('min_center_line_radius_mm')! - 1e-6
            )
              return fail(
                `bends to a ${lim('min_center_line_radius_mm')} mm CLR at least, a bend is ${r2(Math.min(...clrs))} mm`,
              );
            const why =
              angleOk(m) ??
              keys.find((k) => k.reason)?.reason ??
              (keys.some((k) => needsMandrel(k.key))
                ? 'a bend needs a mandrel (bending_difficulty_factor): a compression bender has none'
                : null);
            if (why) return fail(why);
            return timed(BAR_TUBE_CALC.compression, m, { bends: bendsSeed, rotations });
          },
          [
            'Its tube diameter and CLR range',
            'Its max bend angle',
            'No bend needs a mandrel',
          ],
        );
      case '2 Roll Bending':
      case '3 Roll Bending':
      case '4 Roll Bending':
        return step(
          process,
          (m) => {
            const range = rollRange(bends);
            if (range) return fail(range);
            const d = 2 * Math.min(...bends.map((b) => b.clrMm));
            const rollLen = machineValue(m, 'roll_working_length_mm');
            if (rollLen != null && outsideSize > rollLen + 1e-6)
              return fail(
                `rolls up to ${rollLen} mm wide, the section is ${r2(outsideSize)} mm`,
              );
            let passes = strengthPasses;
            if (process === '2 Roll Bending') {
              const top = machineValue(m, 'top_roll_diameter_mm');
              const ratio = num('min2RollBendingDiameterRatio');
              if (top != null && ratio != null && d < ratio * top - 1e-6)
                return fail(
                  `rolls to a ${r2(ratio * top)} mm diameter at least (min2RollBendingDiameterRatio ${ratio} x its ${top} mm top roll), a bend is ${r2(d)} mm`,
                );
              const t = machineValue(m, 'steel_thickness_mm');
              if (t != null && thickness > t + 1e-6)
                return fail(
                  `rolls up to ${t} mm thick, the section is ${r2(thickness)} mm`,
                );
            } else if (process === '3 Roll Bending') {
              const v = (k: string) => machineValue(m, k);
              const single =
                (v('min_single_pass_diameter_mm') == null ||
                  d >= v('min_single_pass_diameter_mm')! - 1e-6) &&
                (v('max_single_pass_thickness_mm') == null ||
                  thickness <= v('max_single_pass_thickness_mm')! + 1e-6);
              const multi =
                (v('min_multi_pass_diameter_mm') == null ||
                  d >= v('min_multi_pass_diameter_mm')! - 1e-6) &&
                (v('max_multi_pass_thickness_mm') == null ||
                  thickness <= v('max_multi_pass_thickness_mm')! + 1e-6);
              if (!single && !multi)
                return fail(
                  `rolls ${v('max_multi_pass_thickness_mm')} mm thick to ${v('min_multi_pass_diameter_mm')} mm at most and least, the bend is ${r2(d)} mm across, ${r2(thickness)} mm thick`,
                );
              if (!single) passes = Math.max(2, passes);
            }
            const multi = passes > strengthPasses;
            return timed(
              BAR_TUBE_CALC.roll,
              m,
              {
                arc_mm: listSeed(
                  r2(arc),
                  'the bends rolled, along the centreline (mm)',
                  'Arc',
                  bends.map((b, i) => [`Bend ${i + 1} arc`, r2(arcOf(b)), 'mm'] as const),
                  "the sum of the bends' arcs (CLR x angle)",
                  'mm',
                ),
                passes: passesSeed(
                  passes,
                  passes > 1
                    ? `${passes} passes (a multi-pass bend, or a UTS above referenceTensileStrength)`
                    : 'one pass',
                  multi
                    ? [
                        inputStep(
                          'Single pass',
                          null,
                          'no',
                          `machine ${m.name}: the bend (${r2(d)} mm across, ${r2(thickness)} mm thick) is outside its single-pass diameter and thickness`,
                          machineRef(m, 'min_single_pass_diameter_mm'),
                        ),
                      ]
                    : [],
                  multi
                    ? 'at least 2: the bend is outside the single-pass range'
                    : undefined,
                ),
                speed_factor: derivedSeed(
                  speedFactor,
                  speedFactor !== 1
                    ? 'rollingSpeedAdjustmentFactor: the yield is within 10 % of the UTS'
                    : 'full speed',
                  'Speed factor',
                  [
                    inputStep(
                      'UTS',
                      'MPa',
                      material.utsMpa ?? 'not on file',
                      `${material.name}: uts_mpa`,
                      {
                        kind: 'material',
                        materialId: material.id,
                        materialName: material.name,
                        column: 'uts_mpa',
                      },
                    ),
                    inputStep(
                      'Yield strength',
                      'MPa',
                      material.yieldMpa ?? 'not on file',
                      `${material.name}: yield_strength_mpa`,
                      {
                        kind: 'material',
                        materialId: material.id,
                        materialName: material.name,
                        column: 'yield_strength_mpa',
                      },
                    ),
                    variableStep(
                      'Rolling speed adjustment',
                      'rollingSpeedAdjustmentFactor',
                    ),
                    resultStep(
                      'Speed Factor',
                      null,
                      speedFactor,
                      '{Rolling speed adjustment} when the yield is within 10 % of the UTS, else 1',
                    ),
                  ],
                ),
              },
              handling(process),
            );
          },
          [
            'Its rolls take the section width and thickness',
            'The bend diameter within its single- or multi-pass range',
          ],
        );
      case 'Bar Bend Brake':
        return step(
          process,
          (m) => {
            if (!FLAT_BARS.has(part.stockForm))
              return fail(
                `a bend brake bends flat and angle bar, not ${part.stockForm.toLowerCase().replace(/_/g, ' ')}`,
              );
            const t = Math.min(sec.widthMm, sec.heightMm);
            const maxR = num('maxBendBrakeRadius');
            const clr = Math.max(...bends.map((b) => b.clrMm));
            if (maxR != null && clr > maxR + 1e-6)
              return fail(
                `bends to ${maxR} mm at most (maxBendBrakeRadius), a bend is ${r2(clr)} mm`,
              );
            const ratioMin = machineValue(m, 'min_radius_to_thickness_ratio_mm');
            const ratioMax = machineValue(m, 'max_radius_to_thickness_ratio_mm');
            const ratio = Math.min(...bends.map((b) => b.clrMm)) / t;
            if (ratioMin != null && ratio < ratioMin - 1e-6)
              return fail(
                `bends to ${ratioMin} x thickness at least, a bend is ${r2(ratio)} x`,
              );
            if (ratioMax != null && clr / t > ratioMax + 1e-6)
              return fail(
                `bends to ${ratioMax} x thickness at most, a bend is ${r2(clr / t)} x`,
              );
            const maxT = machineValue(
              m,
              aluminium ? 'max_thickness_aluminum_mm' : 'max_thickness_steel_mm',
            );
            if (maxT != null && t > maxT + 1e-6)
              return fail(
                `bends ${aluminium ? 'aluminium' : 'steel'} up to ${maxT} mm thick, the bar is ${r2(t)} mm`,
              );
            const w = machineValue(m, 'max_stock_width_mm');
            if (w != null && outsideSize > w + 1e-6)
              return fail(
                `bends bar up to ${w} mm wide, the bar is ${r2(outsideSize)} mm`,
              );
            return timed(BAR_TUBE_CALC.brake, m, { bends: bendsSeed }, handling(process));
          },
          [
            'Flat or angle bar',
            'The bend within maxBendBrakeRadius and its radius-to-thickness range',
            'Its thickness and width for the material',
          ],
        );
      case 'Profile CNC Bend':
        return step(
          process,
          (m) => {
            const cap = machineValue(m, 'max_part_diameter_mm');
            if (cap != null && diagonal > cap + 1e-6)
              return fail(
                `bends profiles up to ${cap} mm across, the section is ${r2(diagonal)} mm`,
              );
            return timed(BAR_TUBE_CALC.profileCnc, m, {}, handling(process));
          },
          ['Its part diameter takes the section'],
        );
      default:
        return step(
          process,
          (m) => {
            const h = machineValue(m, 'roller_max_height_separation_mm');
            if (h != null && Math.min(sec.widthMm, sec.heightMm) > h + 1e-6)
              return fail(
                `its rollers open to ${h} mm, the section is ${r2(Math.min(sec.widthMm, sec.heightMm))} mm`,
              );
            return timed(
              BAR_TUBE_CALC.profileRoll,
              m,
              {
                arc_mm: listSeed(
                  r2(arc),
                  'the bends rolled (mm)',
                  'Arc',
                  bends.map((b, i) => [`Bend ${i + 1} arc`, r2(arcOf(b)), 'mm'] as const),
                  "the sum of the bends' arcs (CLR x angle)",
                  'mm',
                ),
                passes: passesSeed(
                  strengthPasses,
                  strengthPasses > 1
                    ? `${strengthPasses} passes: the UTS is above referenceTensileStrength`
                    : 'one pass',
                ),
              },
              handling(process),
            );
          },
          ['Its rollers open to the section'],
        );
    }
  };
  const bendingSteps = (
    methods: readonly string[],
  ): { steps: CostedStep[]; plan: BarTubeBendPlan[] } => {
    const plan: BarTubeBendPlan[] = part.bends.map((b, index) => {
      const tk = toolKeyOf(b);
      const trials = methods.map((method) => ({ method, s: bendStep(method, [b]) }));
      const best = trials
        .filter((t) => !isGap(t.s.line))
        .sort((a, c) => a.s.line.totalCost - c.s.line.totalCost)[0];
      const why = trials
        .map(
          (t) =>
            `${t.method}: ${(t.s.line.physicsGap as { reason?: string } | undefined)?.reason ?? 'not costed'}`,
        )
        .join('; ');
      return {
        index,
        clrMm: b.clrMm,
        angleDeg: b.angleDeg,
        method: best?.method ?? null,
        toolKey: tk.key,
        mandrel: needsMandrel(tk.key),
        reason: best ? null : why,
      };
    });
    const steps: CostedStep[] = [];
    for (const method of methods) {
      const mine = plan
        .filter((p) => p.method === method)
        .map((p) => part.bends[p.index]!);
      if (mine.length) steps.push(bendStep(method, mine));
    }
    return { steps, plan };
  };

  const sawRouting = ref
    .table('saw_routing_evaluation')
    .find((r) => r['Stock Form'] === part.stockForm);
  const allowedSaws = SAWS.filter(
    (s) => String(sawRouting?.[s] ?? '').toLowerCase() === 'true',
  );
  const sawRates = ref.table('saw_cut_rate');
  const cutArea = sec.areaMm2 / Math.cos((maxCutAngle * Math.PI) / 180);
  const cutsPerPart =
    part.ends.length >= 2 && part.ends.every((e) => (e.cutAngleDeg ?? 0) > 0.5) ? 2 : 1;
  const sawStep = (saw: Saw, partsPerStock: number | null): CostedStep =>
    step(
      saw,
      (m) => {
        const fit = fitsStock(m);
        if (fit) return fail(fit);
        const sawable = num('maxSawableCutoutAngle');
        if (sawable != null && maxCutAngle > sawable + 1e-6)
          return fail(
            `an end is cut at ${r2(maxCutAngle)} degrees, beyond the reference's maxSawableCutoutAngle of ${sawable}`,
          );
        const maxAngle = machineValue(m, 'max_cut_angle_deg');
        if (maxCutAngle > 0.5 && maxAngle != null && maxCutAngle > maxAngle + 1e-6)
          return fail(
            `cuts up to ${maxAngle} degrees, an end is cut at ${r2(maxCutAngle)}`,
          );
        if (!material.cutCodeFamily)
          return fail(
            `saw_cut_rate lists no cut-code family for ${material.name} (cut code ${material.cutCode ?? 'none'})`,
          );
        const rows = sawRates
          .filter(
            (r) =>
              r['Process Name'] === saw &&
              String(r['Material Cut Code Family']) === material.cutCodeFamily,
          )
          .sort(
            (a, b) => Number(a['Material Width (mm)']) - Number(b['Material Width (mm)']),
          );
        if (!rows.some((r) => Number(r['Material Width (mm)']) >= outsideSize - 1e-6)) {
          return fail(
            `saw_cut_rate has no ${saw} rate for cut-code family ${material.cutCodeFamily} at ${r2(outsideSize)} mm wide`,
          );
        }
        const bundle = sawBundle(
          {
            widthMm: outsideSize,
            heightMm: Math.min(sec.widthMm, sec.heightMm),
            diameterMm: null,
            plate: false,
          },
          {
            maxWidthMm: machineValue(m, 'max_stock_width_mm'),
            maxHeightMm: machineValue(m, 'max_stock_height_mm'),
            maxDiameterMm: null,
          },
          num(SAW_BUNDLE[saw]) ?? 1,
          scenario.batchSize,
          partsPerStock ?? 1,
        );
        const row =
          rows.find((r) => Number(r['Material Width (mm)']) >= bundle.widthMm - 1e-6) ??
          rows[rows.length - 1]!;
        return timed(
          BAR_TUBE_CALC.saw,
          m,
          {
            cut_area_mm2:
              maxCutAngle > 0.5
                ? derivedSeed(
                    r2(cutArea),
                    `the section's metal area over cos ${r2(maxCutAngle)} degrees (mm²)`,
                    'Cut area: the section cut at an angle',
                    [
                      seedStep('Section area', 'mm²', cad.section_area!),
                      ...angled.map((e) =>
                        inputStep(
                          `The ${e.end} end's cut angle`,
                          'deg',
                          e.cutAngleDeg!,
                          CAD_BT,
                        ),
                      ),
                      resultStep(
                        'Cut Area',
                        'mm²',
                        r2(cutArea),
                        '{Section area} / cos(the steepest cut angle)',
                      ),
                    ],
                  )
                : {
                    ...cad.section_area!,
                    value: r2(cutArea),
                    source: "the section's metal area (mm²)",
                  },
            parts_per_bundle: derivedSeed(
              bundle.bars,
              `${bundle.bars} per bundle, ${r2(bundle.widthMm)} mm wide in the cut: the saw's stock width and height hold ${bundle.fits}, ${SAW_BUNDLE[saw]} ${num(SAW_BUNDLE[saw]) ?? 'unset'}, the batch needs ${bundle.barsForBatch}`,
              'Parts per bundle',
              [
                inputStep(
                  'Section width',
                  'mm',
                  r2(outsideSize),
                  CAD_BT,
                  cad.section_area!.ref,
                ),
                inputStep(
                  'Section height',
                  'mm',
                  r2(Math.min(sec.widthMm, sec.heightMm)),
                  CAD_BT,
                  cad.section_area!.ref,
                ),
                inputStep(
                  "Saw's stock width",
                  'mm',
                  machineValue(m, 'max_stock_width_mm') ?? 'not listed',
                  `machine ${m.name}: max_stock_width_mm`,
                  machineRef(m, 'max_stock_width_mm'),
                ),
                inputStep(
                  "Saw's stock height",
                  'mm',
                  machineValue(m, 'max_stock_height_mm') ?? 'not listed',
                  `machine ${m.name}: max_stock_height_mm`,
                  machineRef(m, 'max_stock_height_mm'),
                ),
                resultStep(
                  'Held in the saw',
                  null,
                  bundle.fits,
                  "floor({Saw's stock width} / {Section width}) * floor({Saw's stock height} / {Section height})",
                ),
                variableStep('Bundle limit', SAW_BUNDLE[saw]),
                seedStep('Batch', null, batchSizeSeed(scenario.batchSize)),
                inputStep(
                  'Parts per stock length',
                  null,
                  partsPerStock ?? 1,
                  "Bar and Tube - Stock per part at the saw's kerf",
                ),
                resultStep(
                  'Lengths the batch needs',
                  null,
                  bundle.barsForBatch,
                  'ceil({Batch} / {Parts per stock length})',
                ),
                resultStep(
                  'Parts per Bundle',
                  null,
                  bundle.bars,
                  'min({Held in the saw}, {Bundle limit}, {Lengths the batch needs})',
                ),
              ],
            ),
            cuts_per_part: listSeed(
              cutsPerPart,
              cutsPerPart === 2 ? 'both ends cut at an angle' : 'one cut per part',
              'Cuts per part',
              part.ends.map(endItem),
              'two when both ends are cut at an angle (each its own cut), else one: a square cut parts two lengths',
            ),
          },
          {
            'saw_cut_rate.Cutting Rate (mm^2 / min)': lookupSeed(
              'saw_cut_rate',
              row,
              'Cutting Rate (mm^2 / min)',
              ['Process Name', 'Material Cut Code Family', 'Material Width (mm)'],
            ),
          },
        );
      },
      [
        'The stock fits its height, width and diameter',
        'Its max cut angle takes the end cuts',
        'saw_cut_rate lists the material at the section width',
      ],
    );
  const partsPerLength = (saw: Saw): number | null =>
    stockFor(
      num(SAW_KERF[saw]) ?? 0,
      `${SAW_KERF[saw]}: the ${saw.toLowerCase()}'s kerf (mm)`,
      SAW_KERF[saw],
    ).run?.outputs['Parts per Stock'] ?? null;
  const shearStep = (): CostedStep =>
    step(
      'Shear',
      (m) => {
        if (maxCutAngle > 0.5)
          return fail('a shear cuts square: an end is cut at an angle');
        const cap = (key: string) => machineValue(m, key);
        const limit: Record<string, [number | null, number, string]> = {
          ANGLE_BAR: [cap('angle_bar_max_leg_mm'), outsideSize, 'leg'],
          CHANNEL_BAR: [cap('channel_bar_max_width_mm'), outsideSize, 'width'],
          RECTANGULAR_BAR: [
            cap('rec_bar_max_height_mm'),
            Math.min(sec.widthMm, sec.heightMm),
            'height',
          ],
          SQUARE_BAR: [cap('square_bar_max_height_mm'), outsideSize, 'height'],
          SQUARE_TUBE: [cap('square_tube_max_height_mm'), outsideSize, 'height'],
        };
        const l = limit[part.stockForm];
        if (!l)
          return fail(
            `a shear does not cut ${part.stockForm.toLowerCase().replace(/_/g, ' ')}`,
          );
        if (l[0] == null || l[1] > l[0] + 1e-6)
          return fail(
            `shears ${part.stockForm.toLowerCase().replace(/_/g, ' ')} up to ${l[0] ?? 0} mm ${l[2]}, the section is ${r2(l[1])} mm`,
          );
        const thick =
          part.stockForm === 'ANGLE_BAR'
            ? cap('angle_bar_max_thickness_mm')
            : part.stockForm === 'CHANNEL_BAR'
              ? cap('channel_bar_max_thickness_mm')
              : null;
        if (thick != null && thickness > thick + 1e-6)
          return fail(
            `shears up to ${thick} mm thick, the section is ${r2(thickness)} mm`,
          );
        return timed(BAR_TUBE_CALC.shear, m, {});
      },
      ['A square cut', 'Its capacity for the stock form holds the section'],
    );

  const punchStep = (): CostedStep =>
    step(
      'Punching',
      (m) => {
        const fit = fitsStock(m);
        if (fit) return fail(fit);
        const maxT = machineValue(m, 'max_stock_thickness_mm');
        if (maxT != null && thickness > maxT + 1e-6)
          return fail(`punches up to ${maxT} mm thick, the wall is ${r2(thickness)} mm`);
        const maxHole = machineValue(m, 'max_hole_diameter_mm');
        const big = roundHoles.find(
          (h) => maxHole != null && h.diameterMm > maxHole + 1e-6,
        );
        if (big)
          return fail(
            `punches holes up to ${maxHole} mm, one is ${r2(big.diameterMm)} mm`,
          );
        const ratio = machineValue(m, 'min_hole_dia_to_thickness_ratio');
        const small = roundHoles.find(
          (h) => ratio != null && h.diameterMm < ratio * thickness - 1e-6,
        );
        if (small)
          return fail(
            `a punched hole is at least ${ratio} x the wall (${r2(ratio! * thickness)} mm), one is ${r2(small.diameterMm)} mm`,
          );
        const punchKey = tube ? 'mandrel_punch_time_s' : 'non_mandrel_punch_time_s';
        const punch = machineValue(m, punchKey);
        if (punch == null) return fail(`machine ${m.name}: ${punchKey}`);
        return timed(BAR_TUBE_CALC.punching, m, {
          hits: listSeed(
            openings,
            `${roundHoles.length} hole(s), ${part.complexHoles.length} complex hole(s), ${part.cutouts.length} cutout(s): one hit each`,
            'Hits',
            openingItems(),
            'one hit an opening',
          ),
          punch_time_s: {
            value: punch,
            source: `machine ${m.name}: ${punchKey}${tube ? ' (a tube is punched over a mandrel)' : ''}`,
            ref: machineRef(m, punchKey),
          },
          index_mm: listSeed(
            r2(indexMm),
            'from the first opening to the last along the length (mm)',
            'Index length',
            openingItems(),
            "the last opening's station less the first's",
            'mm',
          ),
        });
      },
      [
        'The stock fits it',
        'The wall within its thickness',
        'The holes within its diameter and dia-to-thickness ratio',
      ],
    );
  function openingItems() {
    const at = (s: number | null) => (s != null ? ` at ${r2(s)} mm` : '');
    return [
      ...roundHoles.map(
        (h, i) => [`Hole ${i + 1}`, `Ø${r2(h.diameterMm)} mm${at(h.stationMm)}`] as const,
      ),
      ...part.complexHoles.map(
        (o, i) =>
          [
            `Complex hole ${i + 1}`,
            `${r2(o.perimeterMm)} mm round${at(o.stationMm)}`,
          ] as const,
      ),
      ...part.cutouts.map(
        (o, i) =>
          [`Cutout ${i + 1}`, `${r2(o.perimeterMm)} mm round${at(o.stationMm)}`] as const,
      ),
    ];
  }
  const endCutSteps = (): CostedStep[] => {
    const byProcess = new Map<string, number>();
    for (const e of endCuts)
      byProcess.set(
        END_CUT_PROCESS[e.variant]!,
        (byProcess.get(END_CUT_PROCESS[e.variant]!) ?? 0) + 1,
      );
    return [...byProcess].map(([process, ends]) =>
      step(
        process,
        (m) => {
          const fit = fitsStock(m);
          if (fit) return fail(fit);
          return timed(BAR_TUBE_CALC.endForming, m, {
            ends: listSeed(
              ends,
              `${ends} end(s) ${process === 'Notching' ? 'notched' : 'slotted'}`,
              'Ends',
              endCuts.filter((e) => END_CUT_PROCESS[e.variant] === process).map(endItem),
              `the ends ${process === 'Notching' ? 'notched' : 'slotted'}`,
            ),
          });
        },
        ['The stock fits its diameter range'],
      ),
    );
  };

  const cutRates = ref.table('process_cut_rate');
  const derivedLaser = (
    machineType: string,
    t: number,
    watts: number | null,
  ): { row: Row } | { reason: string } | null => {
    const baseFamily =
      machineType === 'Tube Laser' ? '9' : machineType === 'Laser Cut' ? '1' : null;
    if (!baseFamily) return null;
    const chart = laserChartOf(material.cutCode, material.materialType ?? null);
    if (!chart)
      return {
        reason: `no published fiber laser chart for ${material.materialType ?? material.name} at these powers (copper is cut from about 6 kW)`,
      };
    const base = cutRates
      .filter(
        (r) =>
          r['Machine Type'] === machineType &&
          String(r['Material Cut Code Family']) === baseFamily &&
          (watts == null || Number(r['Power (Watts)']) === watts),
      )
      .sort((a, b) => Number(a['Thickness (mm)']) - Number(b['Thickness (mm)']));
    const row = base.find((r) => Number(r['Thickness (mm)']) >= t - 1e-6);
    if (!row)
      return {
        reason: `process_cut_rate's ${machineType} steel feeds stop at ${base.at(-1)?.['Thickness (mm)'] ?? 0} mm${watts != null ? ` at ${watts} W` : ''}, the material is ${r2(t)} mm`,
      };
    const f = laserMaterialFactor(chart.chart, t, Number(row['Power (Watts)']));
    if ('reason' in f) return { reason: f.reason };
    const scale = (k: string) =>
      row[k] == null || row[k] === '' ? row[k] : r2(Number(row[k]) * f.factor);
    return {
      row: {
        ...row,
        'Material Cut Code Family': material.cutCodeFamily,
        'Feed Rate Large Features (mm / min)': scale(
          'Feed Rate Large Features (mm / min)',
        ),
        'Feed Rate Small Features (mm / min)': scale(
          'Feed Rate Small Features (mm / min)',
        ),
        Basis: `${machineType} steel feed (family ${baseFamily}) x ${r3(f.factor)}: ${chart.chart.replace('_', ' ')} over carbon steel at ${r2(t)} mm, ${f.chartWatts} W (${LASER_SPEED_SOURCE})${chart.note ? `; ${chart.note}` : ''}; pierce time as steel's`,
      },
    };
  };
  const cutRate = (
    machineType: string,
    t: number,
    watts: number | null,
  ): { row: Row } | { reason: string } => {
    const all = cutRates.filter((r) => r['Machine Type'] === machineType);
    if (!material.cutCodeFamily)
      return { reason: `process_cut_rate lists no cut-code family for ${material.name}` };
    if (
      machineType === 'OxyFuel Cut' &&
      laserChartOf(material.cutCode, material.materialType ?? null)?.chart !==
        'carbon_steel'
    ) {
      return {
        reason: `oxyfuel cuts carbon and low-alloy steel only: ${material.materialType ?? material.name} forms an oxide that melts above the metal and stops the cut`,
      };
    }
    const rows = all
      .filter(
        (r) =>
          String(r['Material Cut Code Family']) === material.cutCodeFamily &&
          (watts == null || Number(r['Power (Watts)']) === watts),
      )
      .sort((a, b) => Number(a['Thickness (mm)']) - Number(b['Thickness (mm)']));
    if (rows.length === 0) {
      const derived = derivedLaser(machineType, t, watts);
      if (derived) return derived;
      const families = [
        ...new Set(all.map((r) => String(r['Material Cut Code Family']))),
      ].join(', ');
      return {
        reason: `process_cut_rate has no ${machineType} feed for cut-code family ${material.cutCodeFamily}${watts != null ? ` at ${watts} W` : ''} (it lists famil${families.includes(',') ? 'ies' : 'y'} ${families})`,
      };
    }
    const row = rows.find((r) => Number(r['Thickness (mm)']) >= t - 1e-6);
    return row
      ? { row }
      : {
          reason: `process_cut_rate's ${machineType} feeds stop at ${rows[rows.length - 1]!['Thickness (mm)']} mm, the material is ${r2(t)} mm`,
        };
  };
  const cutIdOf = (row: Row) => [
    'Material Cut Code Family',
    'Machine Type',
    'Power (Watts)',
    'Thickness (mm)',
    ...(row['Basis'] ? ['Basis'] : []),
  ];
  const endPerimeters = part.ends.map((e) => e.cutPerimeterMm ?? sec.outerPerimeterMm);
  const largeCut =
    endPerimeters.reduce((s, p) => s + p, 0) / 2 +
    endCuts.length * sec.outerPerimeterMm +
    part.complexHoles.reduce((s, o) => s + o.perimeterMm, 0) +
    part.cutouts.reduce((s, o) => s + o.perimeterMm, 0);
  const smallCut = roundHoles.reduce((s, h) => s + Math.PI * h.diameterMm, 0);
  const pierces = openings + 1 + endCuts.length;
  const laserStep = (
    partsPerStock: number,
    stockRun: ReferenceCalcRun | null,
  ): CostedStep =>
    step(
      'Tube Laser',
      (m) => {
        const fit = fitsStock(m);
        if (fit) return fail(fit);
        const maxLen = machineValue(m, 'max_stock_length_mm');
        if (maxLen != null && part.developedLengthMm > maxLen + 1e-6)
          return fail(
            `takes stock up to ${maxLen} mm long, the part is ${r2(part.developedLengthMm)} mm`,
          );
        const rate = cutRate('Tube Laser', thickness, machineValue(m, 'power_watts'));
        if ('reason' in rate) return fail(rate.reason);
        return timed(
          BAR_TUBE_CALC.tubeLaser,
          m,
          {
            large_cut_mm: listSeed(
              r2(largeCut),
              'end cuts (half of each end, a cut parts two lengths), notches, slots, complex holes and cutouts (mm)',
              'Large feature length',
              [
                ...part.ends.map(
                  (e, i) =>
                    [`The ${e.end} end's cut`, r2(endPerimeters[i]!), 'mm'] as const,
                ),
                ...endCuts.map(
                  (e) =>
                    [
                      `The ${e.end} end's ${e.variant}`,
                      r2(sec.outerPerimeterMm),
                      'mm',
                    ] as const,
                ),
                ...part.complexHoles.map(
                  (o, i) => [`Complex hole ${i + 1}`, r2(o.perimeterMm), 'mm'] as const,
                ),
                ...part.cutouts.map(
                  (o, i) => [`Cutout ${i + 1}`, r2(o.perimeterMm), 'mm'] as const,
                ),
              ],
              "half the end cuts (a cut parts two lengths) + each notch or slot's section outline + the complex holes and cutouts",
              'mm',
            ),
            small_cut_mm: listSeed(
              r2(smallCut),
              `${roundHoles.length} round hole(s), π × diameter each (mm)`,
              'Small feature length',
              roundHoles.map(
                (h, i) => [`Hole ${i + 1} diameter`, r2(h.diameterMm), 'mm'] as const,
              ),
              "π x each hole's diameter, summed",
              'mm',
            ),
            pierces: listSeed(
              pierces,
              'one per contour',
              'Pierces',
              [['The cut-off', 1], ...openingItems(), ...endCuts.map(endItem)],
              'one pierce a contour: the cut-off, each opening, each notch or slot',
            ),
            parts_per_stock: withSeedRef(
              seed(
                partsPerStock,
                `${partsPerStock} parts per stock length (Bar and Tube - Stock per part)`,
              ),
              runRef(BAR_TUBE_CALC.stock, stockRun),
            ),
          },
          {
            'process_cut_rate.Feed Rate Large Features (mm / min)': lookupSeed(
              'process_cut_rate',
              rate.row,
              'Feed Rate Large Features (mm / min)',
              cutIdOf(rate.row),
            ),
            'process_cut_rate.Feed Rate Small Features (mm / min)': lookupSeed(
              'process_cut_rate',
              rate.row,
              'Feed Rate Small Features (mm / min)',
              cutIdOf(rate.row),
            ),
            'process_cut_rate.Pierce Time (s)': lookupSeed(
              'process_cut_rate',
              rate.row,
              'Pierce Time (s)',
              cutIdOf(rate.row),
            ),
          },
        );
      },
      [
        'The stock fits its diameter and length',
        'process_cut_rate has a feed for the material at the wall thickness and its power',
      ],
    );

  const notYet = (process: string, reason: string): ProcessLineCost => ({
    process,
    processGroup: BAR_TUBE_PROCESS_GROUP,
    processRoute: process,
    operation: process,
    setupCost: 0,
    runCost: 0,
    totalCost: 0,
    cycleTimeMin: 0,
    hourlyRate: 0,
    rateSource: 'no_db_rate',
    machineClass: barTubeClass(process),
    machineName: null,
    commodityCode: null,
    labourRate: null,
    physicsGap: {
      gapType: 'unsupported_operation',
      process,
      machineClass: barTubeClass(process),
      reason,
    },
  });
  const cheapest = (steps: CostedStep[]): CostedStep => {
    const costed = steps
      .filter((s) => !isGap(s.line))
      .sort((a, b) => a.line.totalCost - b.line.totalCost);
    return costed[0] ?? steps[0]!;
  };
  const bendLines = (
    methods: readonly string[],
  ): { steps: CostedStep[]; plan: BarTubeBendPlan[]; gaps: ProcessLineCost[] } => {
    if (!part.bends.length) return { steps: [], plan: [], gaps: [] };
    const { steps, plan } = bendingSteps(methods);
    const gaps = plan
      .filter((p) => !p.method)
      .map((p) =>
        notYet(
          'Bending',
          `bend ${p.index + 1} (${r2(p.clrMm)} mm CLR, ${r2(p.angleDeg)} degrees): no method can make it (${p.reason})`,
        ),
      );
    return { steps, plan, gaps };
  };
  const formLines = unknownForms.map((v) =>
    notYet('End Forming', `an end form the reference has no process for (${v})`),
  );
  const elongationWarnings = (() => {
    const lim = ref
      .table('elongation_limits')
      .find(
        (r) =>
          material.cutCode != null &&
          Number(r['Material Cut Code Name']) === material.cutCode,
      );
    const allowable = lim ? Number(lim['Allowable Percent Elongation']) : null;
    return part.bends.flatMap((b, i) => {
      const e = (outsideSize / (2 * b.clrMm)) * 100;
      return allowable != null && e > allowable + 1e-6
        ? [
            `Bend ${i + 1}: its outer fibre stretches ${r2(e)} % (OD / 2 CLR), beyond the ${allowable} % ${material.name} allows (elongation_limits): it may crack.`,
          ]
        : [];
    });
  })();

  const routes: BarTubeRoute[] = [];
  const gaps: BarTubeRouteGap[] = [];
  const parts =
    scenario.amortizationParts != null && scenario.amortizationParts >= 1
      ? scenario.amortizationParts
      : null;
  const tool = (
    key: string,
    description: string,
    detail: string,
    costUsd: number | null,
  ): BarTubeTool => ({
    key,
    description,
    detail,
    costUsd,
    perPartUsd:
      costUsd != null && parts ? Math.round((costUsd / parts) * 10000) / 10000 : null,
  });
  const bendTooling = (plan: readonly BarTubeBendPlan[]): BarTubeTool[] => {
    const drawn = plan.filter(
      (p) => p.method === 'Rotary Draw Bending' || p.method === 'Compression Bending',
    );
    const clrs = [...new Set(drawn.map((p) => r2(p.clrMm)))];
    const round = ROUND.has(part.stockForm);
    const set = rotaryDrawDieSetUsd(outsideSize, round);
    const out = clrs.map((clr) =>
      tool(
        `bend-die-${clr}`,
        `Bend die set (${r2(outsideSize)} mm, ${clr} mm CLR)`,
        `Bend, clamp and pressure die for one tube size and radius: ${set.basis}.`,
        set.usd,
      ),
    );
    const mandrel = drawn.filter((p) => p.mandrel);
    if (mandrel.length) {
      out.push(
        tool(
          'mandrel-wiper',
          `Mandrel and wiper (${[...new Set(mandrel.map((p) => p.toolKey))].join(', ')})`,
          "The bends' tool keys (bending_difficulty_factor) need a ball mandrel and a wiper die: no published price for them, so they are not in the tooling cost.",
          null,
        ),
      );
    }
    return out;
  };
  const finish = (
    key: BarTubeRouteKey,
    steps: CostedStep[],
    stock: { run: ReferenceCalcRun | null; reasons: string[] },
    extra: {
      lines?: ProcessLineCost[];
      plan?: BarTubeBendPlan[];
      warnings?: string[];
      priceMissing?: string | null;
      tooling?: BarTubeTool[];
    } = {},
  ) => {
    const lines = [
      ...steps.map((s, i) => (i === 0 ? { ...s.line, formsPartFeatures: true } : s.line)),
      ...(extra.lines ?? []),
      ...formLines,
      ...enclosedShape,
    ];
    const priceMissing =
      extra.priceMissing !== undefined
        ? extra.priceMissing
        : material.stockPricePerKgUsd == null
          ? `no ${STOCK_PRICE_FORM[part.stockForm] ?? part.stockForm} price for ${material.name} (material_stock_prices)`
          : null;
    const materialMissing = stock.reasons[0] ?? priceMissing;
    const materialCost = stock.run && !priceMissing ? stock.run.value! : null;
    const complete = !lines.some(isGap) && materialCost != null;
    const partsKey =
      stock.run?.outputs['Parts per Stock'] ??
      stock.run?.outputs['Parts per Sheet'] ??
      stock.run?.outputs['Parts per Billet'] ??
      null;
    routes.push({
      key,
      label: BAR_TUBE_ROUTES.find((r) => r.key === key)!.label,
      lines,
      material: {
        costUsd: materialCost,
        massKg: r3(stock.run?.outputs['Mass per Part'] ?? partKg),
        partKg: r3(netKg),
        partsPerStock: partsKey,
        run: stock.run,
        missing: materialMissing,
      },
      bendPlan: extra.plan ?? [],
      tooling: [...(extra.tooling ?? []), ...bendTooling(extra.plan ?? [])],
      totalUsd: complete
        ? r2(materialCost! + lines.reduce((s, l) => s + l.totalCost, 0))
        : null,
      complete,
      warnings: [
        ...steps.flatMap((s) => s.warnings),
        ...(extra.warnings ?? []),
        ...elongationWarnings,
        ...(materialMissing ? [`The stock is not costed: ${materialMissing}.`] : []),
      ],
    });
  };

  if (part.stockForm === 'PLATE') {
    const p = part.plate;
    if (!p)
      return none(
        'the plate measurements: the next analysis measures it, and it starts by itself',
      );
    const plateSeed = (
      value: number,
      source: string,
      label: string,
      unit: string,
    ): CalcSeed =>
      derivedSeed(value, source, label, [
        inputStep(label, unit, value, `CAD: ${source} (cad-engine plate measurements)`),
        resultStep(label, unit, value, 'as measured'),
      ]);
    const plateRun = run(BAR_TUBE_CALC.plate, null, {
      blank_length_mm: plateSeed(
        p.blankLengthMm,
        "the flat part's smallest rectangle, long side (mm)",
        'Blank Length',
        'mm',
      ),
      blank_width_mm: plateSeed(
        p.blankWidthMm,
        "the flat part's smallest rectangle, short side (mm)",
        'Blank Width',
        'mm',
      ),
      thickness_mm: plateSeed(p.thicknessMm, 'the plate (mm)', 'Thickness', 'mm'),
      face_area_mm2: plateSeed(
        p.faceAreaMm2,
        "the flat part's face (mm²)",
        'Face Area',
        'mm²',
      ),
      price_per_kg: stockPriceSeed(),
    });
    const plateStock =
      'run' in plateRun
        ? { run: plateRun.run, reasons: [] }
        : { run: null, reasons: plateRun.reasons };
    const perSheet = plateStock.run?.outputs['Parts per Sheet'] ?? 1;
    for (const c of PLATE_CUTTING) {
      const s = step(
        c.process,
        (m) => {
          const bedL = machineValue(m, 'bed_length_mm');
          const bedW = machineValue(m, 'bed_width_mm');
          if (
            bedL != null &&
            bedW != null &&
            (Math.max(p.blankLengthMm, p.blankWidthMm) > Math.max(bedL, bedW) + 1e-6 ||
              Math.min(p.blankLengthMm, p.blankWidthMm) > Math.min(bedL, bedW) + 1e-6)
          ) {
            return fail(
              `its ${bedL} x ${bedW} mm bed is smaller than the ${r2(p.blankLengthMm)} x ${r2(p.blankWidthMm)} mm blank`,
            );
          }
          const rate = cutRate(
            c.machineType,
            p.thicknessMm,
            machineValue(m, 'power_watts'),
          );
          if ('reason' in rate) return fail(rate.reason);
          return timed(
            BAR_TUBE_CALC.plateCut,
            m,
            {
              cut_mm: derivedSeed(
                p.cutLengthMm,
                "the flat part's outline and openings (mm)",
                'Cut length',
                [
                  inputStep(
                    'Outline and openings',
                    'mm',
                    p.cutLengthMm,
                    'CAD: the flat part measured (cad-engine plate measurements)',
                  ),
                  resultStep(
                    'Cut Length',
                    'mm',
                    p.cutLengthMm,
                    'the outline and every opening',
                  ),
                ],
              ),
              pierces: derivedSeed(p.pierces, 'one per contour', 'Pierces', [
                inputStep(
                  'Contours',
                  null,
                  p.pierces,
                  "CAD: the flat part's outline and openings (cad-engine plate measurements)",
                ),
                resultStep('Pierces', null, p.pierces, 'one pierce a contour'),
              ]),
              parts_per_sheet: withSeedRef(
                seed(
                  perSheet,
                  `${perSheet} parts per ${num('standardSheetLength')} x ${num('standardSheetWidth')} mm sheet (Bar and Tube - Plate per part)`,
                ),
                runRef(BAR_TUBE_CALC.plate, plateStock.run),
              ),
            },
            {
              'process_cut_rate.Feed Rate Large Features (mm / min)': lookupSeed(
                'process_cut_rate',
                rate.row,
                'Feed Rate Large Features (mm / min)',
                cutIdOf(rate.row),
              ),
              'process_cut_rate.Pierce Time (s)': lookupSeed(
                'process_cut_rate',
                rate.row,
                'Pierce Time (s)',
                cutIdOf(rate.row),
              ),
            },
          );
        },
        [
          'Its bed takes the blank',
          'process_cut_rate has a feed for the material at the plate thickness and its power',
        ],
      );
      finish(c.key, [s], plateStock);
    }
    for (const r of BAR_TUBE_ROUTES.filter(
      (x) => !PLATE_CUTTING.some((c) => c.key === x.key),
    ))
      gaps.push({
        key: r.key,
        label: r.label,
        reason: 'a part cut from plate is not a length of stock',
      });
    return { routes, gaps, missing: [] };
  }
  for (const c of PLATE_CUTTING)
    gaps.push({
      key: c.key,
      label: BAR_TUBE_ROUTES.find((r) => r.key === c.key)!.label,
      reason: 'a length of bar, tube or profile is not cut from plate',
    });

  if (part.stockForm === 'GENERIC_EXTRUSION') {
    for (const r of ['saw', 'laser'] as const)
      gaps.push({
        key: r,
        label: BAR_TUBE_ROUTES.find((x) => x.key === r)!.label,
        reason: 'a generic profile is extruded, not bought as stock',
      });
    if (material.exitSpeedMaxMmS == null) {
      gaps.push({
        key: 'extrusion',
        label: 'Extrusion',
        reason: `${material.name} has no extrusion exit speed (memory materials.csv lists one for the extrusion alloys)`,
      });
      return { routes, gaps, missing: [] };
    }
    let billet: ReferenceCalcRun | null = null;
    let press: SandMachine | null = null;
    const extrude = step(
      'Extrusion',
      (m) => {
        const bd = machineValue(m, 'billet_diameter_mm');
        if (bd != null && diagonal > bd + 1e-6)
          return fail(
            `its ${bd} mm billet is smaller than the ${r2(diagonal)} mm profile`,
          );
        const b = run(BAR_TUBE_CALC.billet, m, {});
        if ('reasons' in b) return fail(...b.reasons);
        return timed(
          BAR_TUBE_CALC.extrusion,
          m,
          {
            extruded_mm: withSeedRef(
              seed(
                r2(b.run.outputs['Extruded Length']!),
                'the length one billet extrudes (Bar and Tube - Extrusion billet, mm)',
              ),
              runRef(`${BAR_TUBE_CALC.billet} on ${m.name}`, b.run),
            ),
            parts_per_billet: withSeedRef(
              seed(
                b.run.outputs['Parts per Billet']!,
                'parts per billet (Bar and Tube - Extrusion billet)',
              ),
              runRef(`${BAR_TUBE_CALC.billet} on ${m.name}`, b.run),
            ),
            extrusion_ratio: withSeedRef(
              seed(
                r2(b.run.outputs['Extrusion Ratio']!),
                'billet area over section area (Bar and Tube - Extrusion billet)',
              ),
              runRef(`${BAR_TUBE_CALC.billet} on ${m.name}`, b.run),
            ),
          },
          {},
          { billet: b.run },
        );
      },
      ['Its billet takes the profile', 'The alloy extrudes (an exit speed)'],
    );
    const out = extrude.outcome as
      (Extract<StepOutcome, { ok: true }> & { billet?: ReferenceCalcRun }) | null;
    billet = out?.billet ?? null;
    press = extrude.machine;
    const billetKg = billet?.outputs['Billet Mass'] ?? null;
    const perBillet = billet?.outputs['Parts per Billet'] ?? 1;
    const preheat = step(
      'Billet Preheat',
      (m) => {
        if (billetKg == null)
          return fail('no billet: the extrusion press has no machine');
        const d = machineValue(m, 'diameter_mm');
        const bd = press ? machineValue(press, 'billet_diameter_mm') : null;
        if (d != null && bd != null && bd > d + 1e-6)
          return fail(`heats billets up to ${d} mm, the press takes ${bd} mm`);
        return timed(BAR_TUBE_CALC.billetPreheat, m, {
          billet_kg: withSeedRef(
            seed(
              r3(billetKg),
              `the billet (Bar and Tube - Extrusion billet on ${press?.name ?? 'the press'}, kg)`,
            ),
            runRef(BAR_TUBE_CALC.billet, billet),
          ),
          billet_temp_c: derivedSeed(
            BILLET_TEMP_C,
            'aluminium is extruded at 480 °C',
            'Billet temperature',
            [
              inputStep(
                'Alloy',
                null,
                material.name,
                'the profile is extruded from an aluminium alloy (an exit speed on file)',
                {
                  kind: 'material',
                  materialId: material.id,
                  materialName: material.name,
                  column: 'extrusion_exit_speed_max_mm_s',
                },
              ),
              resultStep(
                'Billet Temperature',
                '°C',
                BILLET_TEMP_C,
                "aluminium is extruded at 480 °C (the Billet preheat calculator's billet_temp_c)",
              ),
            ],
          ),
          parts_per_billet: withSeedRef(
            seed(perBillet, 'parts per billet'),
            runRef(BAR_TUBE_CALC.billet, billet),
          ),
        });
      },
      ["It heats the press's billet diameter"],
    );
    const die = step('Die Preheat', (m) => timed(BAR_TUBE_CALC.diePreheat, m, {}), [
      'Any die oven: heated before the run, charged as its setup',
    ]);
    const cut = cheapest(allowedSaws.map((saw) => sawStep(saw, perBillet)));
    const bends = bendLines([...PROFILE_BENDING]);
    const steps = [
      extrude,
      preheat,
      die,
      ...(allowedSaws.length ? [cut] : []),
      ...(openings > 0 ? [punchStep()] : []),
      ...bends.steps,
    ];
    const billetStock = billet
      ? { run: billet, reasons: [] }
      : { run: null, reasons: ['no billet: the extrusion press has no machine'] };
    const pressBillet = press ? machineValue(press, 'billet_diameter_mm') : null;
    const dieCost =
      pressBillet != null ? extrusionDieUsd(pressBillet, sec.hollows ?? 0) : null;
    finish('extrusion', steps, billetStock, {
      lines: bends.gaps,
      plan: bends.plan,
      priceMissing:
        material.costPerKgUsd == null
          ? `${material.name}: its price per kg (cost_usa)`
          : null,
      tooling: [
        tool(
          'extrusion-die',
          `Extrusion die (${(sec.hollows ?? 0) > 0 ? 'hollow' : 'solid'})`,
          dieCost ? `${dieCost.basis}.` : 'no press takes the profile, so no die size',
          dieCost?.usd ?? null,
        ),
      ],
    });
    return { routes, gaps, missing: [] };
  }
  gaps.push({
    key: 'extrusion',
    label: 'Extrusion',
    reason: `a ${part.stockForm.toLowerCase().replace(/_/g, ' ')} is bought as stock, not extruded`,
  });

  const bends = bendLines([...STOCK_BENDING]);
  const cut = cheapest([
    ...allowedSaws.map((saw) => sawStep(saw, partsPerLength(saw))),
    shearStep(),
  ]);
  const sawKerf = SAWS.includes(cut.line.process as Saw)
    ? (num(SAW_KERF[cut.line.process as Saw]) ?? 0)
    : 0;
  const sawStock = stockFor(
    sawKerf,
    SAWS.includes(cut.line.process as Saw)
      ? `${SAW_KERF[cut.line.process as Saw]}: the ${cut.line.process.toLowerCase()}'s kerf (mm)`
      : 'a shear leaves no kerf',
    SAWS.includes(cut.line.process as Saw) ? SAW_KERF[cut.line.process as Saw] : null,
  );
  finish(
    'saw',
    [
      cut,
      ...(openings > 0 ? [punchStep()] : []),
      ...endCutSteps(),
      ...formSteps(),
      ...bends.steps,
    ],
    sawStock,
    {
      lines: bends.gaps,
      plan: bends.plan,
      warnings:
        allowedSaws.length === 0
          ? [
              `saw_routing_evaluation allows no saw for ${part.stockForm}: only a shear can cut it.`,
            ]
          : [],
    },
  );

  if (
    part.stockForm.endsWith('_BAR') &&
    !['ANGLE_BAR', 'CHANNEL_BAR'].includes(part.stockForm)
  ) {
    gaps.push({
      key: 'laser',
      label: 'Tube laser',
      reason: `a tube laser cuts tubes and open profiles, not ${part.stockForm.toLowerCase().replace(/_/g, ' ')}`,
    });
  } else {
    const laserStock = stockFor(0, 'a laser leaves no kerf to speak of');
    const perStock = laserStock.run?.outputs['Parts per Stock'] ?? 1;
    finish(
      'laser',
      [laserStep(perStock, laserStock.run), ...formSteps(), ...bends.steps],
      laserStock,
      { lines: bends.gaps, plan: bends.plan },
    );
  }
  return { routes, gaps, missing: [] };
}

export function relevantBarTubeGaps(gaps: readonly BarTubeRouteGap[]): BarTubeRouteGap[] {
  return gaps.filter(
    (g) =>
      !/not cut from plate|is bought as stock, not extruded|not a length of stock|is extruded, not bought/.test(
        g.reason,
      ),
  );
}

export function chooseBarTubeRoute(
  routes: readonly BarTubeRoute[],
  gaps: readonly BarTubeRouteGap[],
  chosen: BarTubeRouteKey | null,
): { route: BarTubeRoute | null; note: string | null } {
  if (routes.length === 0) return { route: null, note: null };
  const money = (n: number) => `${n.toFixed(2)} USD`;
  const said = (r: BarTubeRoute) =>
    r.complete
      ? `${r.label} ${money(r.totalUsd!)}`
      : `${r.label} incomplete (${[...r.lines.filter(isGap).map((l) => l.process), ...(r.material.missing ? ['stock'] : [])].join(', ')})`;
  const relevant = relevantBarTubeGaps(gaps);
  const others = (pick: BarTubeRoute) =>
    [
      ...routes.filter((r) => r !== pick).map(said),
      ...relevant.map((g) => `${g.label} not a route for this part (${g.reason})`),
    ].join('; ');
  const user = chosen ? routes.find((r) => r.key === chosen) : undefined;
  if (user)
    return {
      route: user,
      note: `Bar and tube: ${user.label} is set in the Cost Guide. ${others(user)}.`,
    };
  const complete = routes
    .filter((r) => r.complete)
    .sort((a, b) => a.totalUsd! - b.totalUsd!);
  const gapsOf = (r: BarTubeRoute) =>
    r.lines.filter(isGap).length + (r.material.missing ? 1 : 0);
  const pick = complete[0] ?? [...routes].sort((a, b) => gapsOf(a) - gapsOf(b))[0]!;
  const why = complete[0]
    ? 'the cheapest complete route (stock and process per part)'
    : 'no route is complete: the one with the fewest gaps';
  const own = pick.complete ? ` (${money(pick.totalUsd!)} per part)` : '';
  return {
    route: pick,
    note: `Bar and tube: ${pick.label} is quoted${own}, ${why}.${others(pick) ? ` ${others(pick)}.` : ''}`,
  };
}
