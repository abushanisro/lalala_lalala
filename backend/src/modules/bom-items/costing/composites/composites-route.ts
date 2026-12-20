import type { FeatureOp, ProcessLineCost } from '../../dto/cost-breakdown.dto';
import type { DomainCalculatorSpec } from '../shared/calculators/domain-calculator-spec';
import {
  runReferenceCalculator,
  type CalcSeed,
  type ReferenceCalcRun,
  type ReferenceCalculatorDef,
} from '../shared/calculators/reference-calculator';
import {
  batchSizeSeed,
  derivedSeed,
  inputStep,
  resultStep,
  runRef,
  seedStep,
  withSeedRef,
} from '../shared/calculators/seed-refs';
import type { CostContext } from '../casting/casting-finishing';
import {
  firstOrderSeconds,
  plyAngles,
  plyCourses,
  QUASI_ISOTROPIC,
  type PlyCourses,
} from './composites-deposition';
import { machineValue, type SandMachine } from '../casting/sand/sand-machines';
import type { SandReference } from '../casting/sand/sand-reference';
import {
  seedsFor,
  valuesProvider,
  type SeedProvider,
  type SeedProviders,
} from '../casting/sand/sand-seeds';
import {
  selectAndCost,
  type CostedStep,
  type SandMaterial,
  type StepOutcome,
} from '../casting/sand/sand-steps';

export const COMPOSITES_DOMAIN = 'composites';
export const COMPOSITES_PROCESS_GROUP = 'Composites';

export const COMPOSITES_CLASS = {
  toolClean: 'tool_clean',
  moldPrep: 'mold_preparation',
  cut: 'composite_ultrasonic_cut',
  handLayup: 'hand_layup',
  tapeLayup: 'automated_tape_layup',
  fiberPlacement: 'automated_fiber_placement',
  autoclave: 'autoclave_cure',
  bench: 'composite_bench_operation',
  router: '3_axis_router',
  oven: 'surface_oven_cure',
} as const;
export const COMPOSITES_ROUTE_CLASSES: readonly string[] =
  Object.values(COMPOSITES_CLASS);

export const COMPOSITES_ROUTES = [
  {
    key: 'hand_layup',
    label: 'Hand layup · autoclave cure',
    process: 'Hand Layup',
    machineClass: COMPOSITES_CLASS.handLayup,
    weights: 'HLU',
  },
  {
    key: 'tape_layup',
    label: 'Automated tape layup · autoclave cure',
    process: 'Automated Tape Layup',
    machineClass: COMPOSITES_CLASS.tapeLayup,
    weights: 'ATL',
  },
  {
    key: 'fiber_placement',
    label: 'Automated fiber placement · autoclave cure',
    process: 'Automated Fiber Placement',
    machineClass: COMPOSITES_CLASS.fiberPlacement,
    weights: 'AFP',
  },
  {
    key: 'wet_layup',
    label: 'Wet layup · oven cure',
    process: 'Wet Layup',
    machineClass: COMPOSITES_CLASS.handLayup,
    weights: 'WET',
  },
  {
    key: 'resin_infusion',
    label: 'Resin infusion · oven cure',
    process: 'Resin Infusion',
    machineClass: COMPOSITES_CLASS.handLayup,
    weights: 'LRI',
  },
] as const;
export type CompositesRouteKey = (typeof COMPOSITES_ROUTES)[number]['key'];

const CALC = (name: string) => `Composites - ${name}`;
export const COMPOSITES_CALC = {
  complexity: CALC('Ply complexity'),
  handPly: CALC('Hand ply placement'),
  autoPly: CALC('Automated ply placement'),
  plyCut: CALC('Ply cutting'),
  core: CALC('Core placement'),
  plyMaterial: CALC('Ply material'),
  coreMaterial: CALC('Core material'),
  autoclaveLoad: CALC('Autoclave load'),
  toolClean: CALC('Tool clean'),
  moldPrep: CALC('Mold preparation'),
  cut: CALC('Ultrasonic cut'),
  handLayup: CALC('Hand layup'),
  autoLayup: CALC('Automated layup'),
  bag: CALC('Vacuum bag'),
  cure: CALC('Autoclave cure'),
  bench: CALC('Bench operation'),
} as const;

const r2 = (n: number) => Math.round(n * 100) / 100;
const r3 = (n: number) => Math.round(n * 1000) / 1000;
const r4 = (n: number) => Math.round(n * 10000) / 10000;
const fail = (...reasons: string[]): StepOutcome => ({ ok: false, reasons });
const isGap = (l: ProcessLineCost) => l.physicsGap != null;

export const BAG_CONSUMABLES = [
  'Peel Ply',
  'Release Film',
  'Breather',
  'Bag Film',
  'Sealant Tape',
] as const;
export type BagConsumable = (typeof BAG_CONSUMABLES)[number];

export interface BagConsumablePrices {
  usd: Readonly<Record<BagConsumable, number>>;
  extra: Readonly<Partial<Record<'Flow Medium' | 'Spiral Tube', number>>>;
  source: string;
}

export function bagConsumablePrices(
  rows: readonly Readonly<Record<string, unknown>>[],
  location: string,
  toUsd: (value: number, currency: string) => number | null,
): { prices: BagConsumablePrices | null; warnings: string[] } {
  const usd: Partial<Record<BagConsumable, number>> = {};
  const used: string[] = [];
  const warnings: string[] = [];
  for (const item of BAG_CONSUMABLES) {
    const row =
      rows.find((r) => r.Item === item && r.Location === location) ??
      rows.find((r) => r.Item === item && r.Location === 'USA');
    const price = Number(row?.Price);
    const value = row && price > 0 ? toUsd(price, String(row.Currency)) : null;
    if (row == null || value == null) {
      warnings.push(`${item}: no price in tblBagConsumablePrices that converts to USD`);
      continue;
    }
    usd[item] = value;
    used.push(
      `${item} ${String(row.Price)} ${String(row.Currency)}/${String(row.Unit)} (${String(row.Seller)}, ${String(row.Accessed)})`,
    );
  }
  const extra: Partial<Record<'Flow Medium' | 'Spiral Tube', number>> = {};
  for (const item of ['Flow Medium', 'Spiral Tube'] as const) {
    const row =
      rows.find((r) => r.Item === item && r.Location === location) ??
      rows.find((r) => r.Item === item && r.Location === 'USA');
    const price = Number(row?.Price);
    const value = row && price > 0 ? toUsd(price, String(row.Currency)) : null;
    if (row == null || value == null) continue;
    extra[item] = value;
    used.push(
      `${item} ${String(row.Price)} ${String(row.Currency)}/${String(row.Unit)} (${String(row.Seller)}, ${String(row.Accessed)})`,
    );
  }
  const complete = BAG_CONSUMABLES.every((i) => usd[i] != null);
  return {
    prices: complete
      ? {
          usd: usd as Record<BagConsumable, number>,
          extra,
          source: `tblBagConsumablePrices: ${used.join('; ')}`,
        }
      : null,
    warnings,
  };
}

export function bagConsumablesUsd(
  prices: BagConsumablePrices,
  toolAreaMm2: number,
  sealantLengthMm: number,
): { usd: number; basis: string } {
  const m2 = toolAreaMm2 / 1e6;
  const films =
    prices.usd['Peel Ply'] +
    prices.usd['Release Film'] +
    prices.usd.Breather +
    prices.usd['Bag Film'];
  const sealant = (sealantLengthMm / 1000) * prices.usd['Sealant Tape'];
  return {
    usd: m2 * films + sealant,
    basis: `peel ply, release film, breather and bag film over ${r2(m2)} m² of tool area, sealant over ${r2(sealantLengthMm / 1000)} m of bag perimeter (${prices.source})`,
  };
}

export function autoclaveCycleKwh(
  rows: readonly Readonly<Record<string, unknown>>[],
  holdC: number,
  vesselM3: number,
): { kwh: number; basis: string } | null {
  const points = rows
    .map((r) => ({
      t: Number(r.HoldTemperatureC),
      kwh: Number(r.EnergyKwh),
      m3: Number(r.VesselM3),
    }))
    .filter((p) => p.t > 0 && p.kwh > 0 && p.m3 > 0)
    .sort((a, b) => a.t - b.t);
  const first = points.at(0);
  const last = points.at(-1);
  if (!first || !last || !(vesselM3 > 0)) return null;
  const upper = points.find((p) => p.t >= holdC) ?? last;
  const lower = [...points].reverse().find((p) => p.t <= holdC) ?? first;
  const at =
    upper.t === lower.t
      ? upper.kwh / upper.m3
      : lower.kwh / lower.m3 +
        ((holdC - lower.t) / (upper.t - lower.t)) *
          (upper.kwh / upper.m3 - lower.kwh / lower.m3);
  const kwh = at * vesselM3;
  return {
    kwh,
    basis: `${r2(at * first.m3)} kWh per ${first.m3} m³ cycle at ${holdC} °C (tblAutoclaveCycleEnergy, measured and modelled, Ogugua et al. 2023) x ${r2(vesselM3)} m³ vessel = ${r2(kwh)} kWh per load`,
  };
}

const HEAD_UP_DOWN =
  'head up 1 s + head down 1 s per course: NASA CR-4737 (1996) Table 4-1 p. 4-36, ATCAS baseline AFP, https://www.abbottaerospace.com/downloads/nasa-cr-4737-cost-optimization-software-for-transport-aircraft-design-evaluation-costade/';
export const DEPOSITION = {
  ATL: {
    accelMmPerS2: 500,
    courseEndS: 2,
    minCourseMm: 100,
    source: `acceleration 0.5 m/s²: Chícharo, MSc thesis, IST Lisbon 2020, p. 24, citing Lukaszewicz et al. 2012, https://fenix.tecnico.ulisboa.pt/downloadFile/1126295043837561/Thesis.pdf; minimum course 100 mm: Electroimpact ATL head ("minimum piece < 4 in"), https://electroimpact.com/Products/composites-manufacturing/technology; ${HEAD_UP_DOWN} (no ATL value is published, the AFP head's is used); accessed 2026-12-19`,
  },
  AFP: {
    accelMmPerS2: 1000,
    courseEndS: 2,
    minCourseMm: 114,
    source: `acceleration 1 m/s²: Veldenz et al., Feature-Based Design for Manufacturing Guidelines for Dry Fibre AFP (Coriolis, 2018), p. 5, https://research-information.bris.ac.uk/ws/files/176239722/Feature_based_Design_for_Manufacture_Di_Francesco_et_al.pdf; minimum course 114 mm: Electroimpact AFP head ("minimum piece 4.5-5.4 in"), https://electroimpact.com/Products/composites-manufacturing/technology; ${HEAD_UP_DOWN}; accessed 2026-12-19`,
  },
} as const;

export const HAND_LAYUP = {
  woven: { v0: 37.1, tauH: 0.0856, unit: 'm²' },
  tapes: [
    { widthMm: 76.2, v0: 278, tauH: 0.0191, unit: 'm' },
    { widthMm: 304.8, v0: 48.2, tauH: 0.0111, unit: 'm' },
  ],
  source: 'NASA CR-4737 (COSTADE Design Cost Methods, 1996), Table 3-1 p. 3-21, first-order fits to ACCEM, https://www.abbottaerospace.com/downloads/nasa-cr-4737-cost-optimization-software-for-transport-aircraft-design-evaluation-costade/ (accessed 2026-12-19)',
} as const;

export interface CompositesTool {
  key: string;
  description: string;
  detail: string;
  costUsd: number;
  perPartUsd: number;
  amortizationParts: number;
}

export interface LayupToolMaterial {
  material: string;
  usdPerM3: number;
  plateMm: number;
  lifeCycles: number;
  source: string;
}

export function layupToolMaterialOf(
  rows: readonly Readonly<Record<string, unknown>>[],
  wanted: string | null,
): LayupToolMaterial | null {
  const pick =
    rows.find((r) => String(r.Material).toLowerCase() === wanted?.toLowerCase()) ??
    rows.find((r) => r.Default === true || r.Default === 'true');
  if (!pick) return null;
  const [usdPerM3, plateMm, lifeCycles] = [
    pick.PricePerM3Usd,
    pick.PlateThicknessMm,
    pick.LifeCycles,
  ].map(Number);
  return usdPerM3 > 0 && plateMm > 0 && lifeCycles > 0
    ? {
        material: String(pick.Material),
        usdPerM3,
        plateMm,
        lifeCycles,
        source: String(pick.Source),
      }
    : null;
}

export function layupToolPerPart(
  tool: LayupToolMaterial,
  toolAreaMm2: number,
  lifetimeParts: number | null,
): { toolUsd: number; tools: number; parts: number; perPartUsd: number; basis: string } {
  const toolUsd = (toolAreaMm2 / 1e6) * (tool.plateMm / 1000) * tool.usdPerM3;
  const parts =
    lifetimeParts != null && lifetimeParts > 0 ? lifetimeParts : tool.lifeCycles;
  const tools = Math.max(1, Math.ceil(parts / tool.lifeCycles));
  return {
    toolUsd,
    tools,
    parts,
    perPartUsd: (toolUsd * tools) / parts,
    basis: `${tool.material} tool: ${r2(toolAreaMm2 / 1e6)} m² face x ${tool.plateMm} mm plate at ${tool.usdPerM3} USD/m³ = ${r2(toolUsd)} USD; ${tools} tool(s) of ${tool.lifeCycles} cycles over ${parts} parts (${tool.source})`,
  };
}

export interface PlyRollNest {
  utilizationPct: number;
  acrossRoll: number;
  rollLengthMm: number;
  turned: boolean;
  basis: string;
}

export function plyRollNest(input: {
  blankLengthMm: number;
  blankWidthMm: number;
  blankAreaMm2: number;
  rollWidthMm: number;
  rollAllowanceMm: number;
  quantity: number;
}): PlyRollNest | null {
  const usable = input.rollWidthMm - input.rollAllowanceMm;
  const quantity = Math.max(1, Math.round(input.quantity));
  if (!(
    usable > 0 &&
    input.blankLengthMm > 0 &&
    input.blankWidthMm > 0 &&
    input.blankAreaMm2 > 0
  ))
    return null;
  const lay = (across: number, along: number, turned: boolean) => {
    const perRow = Math.floor(usable / across);
    if (perRow < 1) return null;
    const rows = Math.ceil(quantity / perRow);
    return { perRow, rollLengthMm: rows * along, turned };
  };
  const options = [
    lay(input.blankWidthMm, input.blankLengthMm, false),
    lay(input.blankLengthMm, input.blankWidthMm, true),
  ].flatMap((o) => (o ? [o] : []));
  const best = options.sort((a, b) => a.rollLengthMm - b.rollLengthMm).at(0);
  if (!best) return null;
  const used = input.rollWidthMm * best.rollLengthMm;
  const utilizationPct = Math.min(100, ((quantity * input.blankAreaMm2) / used) * 100);
  return {
    utilizationPct,
    acrossRoll: best.perRow,
    rollLengthMm: best.rollLengthMm,
    turned: best.turned,
    basis: `nested on the roll: ${quantity} blanks of ${r2(input.blankLengthMm)} x ${r2(input.blankWidthMm)} mm, ${best.perRow} across ${r2(usable)} mm usable of the ${r2(input.rollWidthMm)} mm roll${best.turned ? ' (turned)' : ''}, ${r2(best.rollLengthMm)} mm of roll: ${r2(utilizationPct)}% used`,
  };
}

export const COMPOSITE_TRIMMING = 'Composite Trimming';
export const COMPOSITE_DRILLING = 'Composite Drilling';

export const TRIM_CUTTER = {
  diameterMm: 6,
  flutes: 4,
  vcMPerMin: 128.4,
  fzMm: 0.072,
  source:
    'cut code 60.0 of tblMilling (128.4 m/min); feed per tooth 0.072 mm for a 6 mm 4-flute carbide router, Harvey Tool speeds and feeds for carbon and glass fibre composites, series 9692xx (accessed 2026-12-18)',
} as const;

export function trimSeconds(trimLengthMm: number): { sec: number; feedMmPerMin: number } {
  const rpm = (TRIM_CUTTER.vcMPerMin * 1000) / (Math.PI * TRIM_CUTTER.diameterMm);
  const feedMmPerMin = rpm * TRIM_CUTTER.flutes * TRIM_CUTTER.fzMm;
  return { sec: (trimLengthMm / feedMmPerMin) * 60, feedMmPerMin };
}

export interface CompositeHole {
  diameterMm: number;
  depthMm: number;
  faceIds: readonly number[];
}

export interface CompositeOpening {
  areaMm2: number;
  perimeterMm: number;
  faceIds: readonly number[];
}

export interface CompositeDrillRow {
  minMm: number;
  maxMm: number;
  vcMPerMin: number;
  feedMmPerRev: number;
}

export interface CompositeDrillData {
  rows: readonly CompositeDrillRow[];
  source: string;
}

export interface DrilledFeature {
  name: string;
  diameterMm: number;
  depthMm: number;
  faceIds: readonly number[];
  row: CompositeDrillRow;
  from: 'hole' | 'opening';
}

export interface RoutedFeature {
  name: string;
  perimeterMm: number;
  faceIds: readonly number[];
  why: string;
}

export const ROUND_OPENING_MIN = 0.97;

export const openingRoundness = (o: Pick<CompositeOpening, 'areaMm2' | 'perimeterMm'>) =>
  o.perimeterMm > 0 ? (4 * Math.PI * o.areaMm2) / o.perimeterMm ** 2 : 0;

export const openingDiameterMm = (o: Pick<CompositeOpening, 'areaMm2'>) =>
  2 * Math.sqrt(o.areaMm2 / Math.PI);

export const cutFeatureRef = (
  f: { name: string; faceIds: readonly number[] },
  fallback: 'hole_diameters' | 'trim_length',
): NonNullable<ProcessLineCost['calculationTrace']>[number]['ref'] =>
  f.faceIds.length
    ? { kind: 'faces', label: f.name, faceIds: [...f.faceIds] }
    : { kind: 'cad', evidence: fallback };

const drillRowFor = (drill: CompositeDrillData | null, d: number) =>
  d <= Math.max(0, ...(drill?.rows ?? []).map((r) => r.maxMm))
    ? ([...(drill?.rows ?? [])].reverse().find((r) => d >= r.minMm) ?? null)
    : null;

export function compositeCutFeatures(
  part: Pick<CompositePart, 'holes' | 'openings' | 'levels'>,
  drill: CompositeDrillData | null,
): { drilled: DrilledFeature[]; routed: RoutedFeature[] } {
  const through = Math.max(0, ...part.levels.map((l) => l.thicknessMm));
  const drilled: DrilledFeature[] = [];
  const routed: RoutedFeature[] = [];
  const largest = Math.max(0, ...(drill?.rows ?? []).map((r) => r.maxMm));
  const unmatched = [...part.holes];
  part.holes.forEach((h, i) => {
    const d = r2(h.diameterMm);
    const row = drillRowFor(drill, h.diameterMm);
    if (row)
      drilled.push({
        name: `Hole ${i + 1}: Ø${d} mm x ${r2(h.depthMm)} mm`,
        diameterMm: h.diameterMm,
        depthMm: h.depthMm,
        faceIds: h.faceIds,
        row,
        from: 'hole',
      });
    else
      routed.push({
        name: `Hole ${i + 1}: Ø${d} mm`,
        perimeterMm: Math.PI * h.diameterMm,
        faceIds: h.faceIds,
        why: drill
          ? `larger than the largest drill on file (${r2(largest)} mm): the router cuts its ${r2(Math.PI * h.diameterMm)} mm round`
          : 'no drilling data on file: the router cuts it round',
      });
  });
  part.openings.forEach((o, i) => {
    const round = openingRoundness(o) >= ROUND_OPENING_MIN;
    const d = openingDiameterMm(o);
    const same = round
      ? unmatched.findIndex(
          (h) => Math.abs(h.diameterMm - d) <= Math.max(0.5, 0.05 * h.diameterMm),
        )
      : -1;
    if (same >= 0) {
      unmatched.splice(same, 1);
      return;
    }
    const row = round ? drillRowFor(drill, d) : null;
    if (row && through > 0)
      drilled.push({
        name: `Bore ${i + 1}: Ø${r2(d)} mm x ${r2(through)} mm`,
        diameterMm: d,
        depthMm: through,
        faceIds: o.faceIds,
        row,
        from: 'opening',
      });
    else
      routed.push({
        name: round
          ? `Bore ${i + 1}: Ø${r2(d)} mm`
          : `Cut-out ${i + 1}: ${r2(o.areaMm2)} mm²`,
        perimeterMm: o.perimeterMm,
        faceIds: o.faceIds,
        why: round
          ? drill
            ? `larger than the largest drill on file (${r2(largest)} mm)`
            : 'no drilling data on file'
          : 'not round: the router cuts its edge',
      });
  });
  return { drilled, routed };
}

export function drillSeconds(
  f: Pick<DrilledFeature, 'diameterMm' | 'depthMm' | 'row'>,
  spindleRpm: number | null,
): { sec: number; rpm: number; feedMmPerMin: number; limited: boolean } {
  const wanted = (f.row.vcMPerMin * 1000) / (Math.PI * f.diameterMm);
  const limited = spindleRpm != null && spindleRpm > 0 && wanted > spindleRpm;
  const rpm = limited ? spindleRpm : wanted;
  const feedMmPerMin = rpm * f.row.feedMmPerRev;
  return { sec: (f.depthMm / feedMmPerMin) * 60, rpm, feedMmPerMin, limited };
}

type Row = Readonly<Record<string, unknown>>;

export interface LaminateLevel {
  thicknessMm: number;
  regionAreaMm2: number;
  regionPerimeterMm: number;
  faceIds: readonly number[];
}

export const COMPOSITES_EXTRACTION_VERSION = 'composites-3';

export interface CompositePart {
  toolAreaMm2: number;
  bagAreaMm2: number;
  levels: readonly LaminateLevel[];
  outerAreaMm2: number;
  trimLengthMm: number;
  openingsAreaMm2: number;
  footprintMm: readonly [number, number];
  heightMm: number;
  curvaturePerM: number;
  holes: readonly CompositeHole[];
  openings: readonly CompositeOpening[];
}

export interface CompositeMaterial extends SandMaterial {
  form: 'Ply' | 'Core' | 'Fabric' | 'Resin' | null;
  can: { hlu: boolean; atl: boolean; afp: boolean };
  resinUse?: string | null;
}

export interface CompositeOverrides {
  plyCount?: number | null;
  core?: 'auto' | 'none' | null;
}

export interface CompositesScenario {
  batchSize: number;
  route: CompositesRouteKey | null;
  overrides?: CompositeOverrides;
}

export interface CompositesRouteInput {
  ref: SandReference;
  spec: DomainCalculatorSpec;
  calculators: Readonly<Record<string, ReferenceCalculatorDef>>;
  material: CompositeMaterial;
  materials?: readonly CompositeMaterial[];
  coreMaterial: CompositeMaterial | null;
  part: CompositePart;
  machinesByClass: Readonly<Record<string, readonly SandMachine[]>>;
  scenario: CompositesScenario;
  costContext: CostContext;
  drilling?: CompositeDrillData | null;
  energy?: { usdPerKwh: number; source: string } | null;
  autoclaveEnergy?: readonly Readonly<Record<string, unknown>>[];
  consumables?: BagConsumablePrices | null;
  resins?: readonly CompositeMaterial[];
  wetInfusion?: Readonly<Record<string, number | undefined>>;
  wetInfusionSources?: Readonly<Record<string, string>>;
  fabricRoute?: CompositesRouteKey | null;
  layupTool?: { tool: LayupToolMaterial; lifetimeParts: number | null } | null;
}

export interface CompositePly {
  index: number;
  areaMm2: number;
  perimeterMm: number;
  lengthMm: number;
  widthMm: number;
  cutoutAreaMm2: number;
  outerAreaMm2: number;
  level: number;
  angleDeg: number;
}

export interface CompositeCore {
  areaMm2: number;
  perimeterMm: number;
  depthMm: number;
  level: number;
}

export interface CompositeStack {
  plies: CompositePly[];
  core: CompositeCore | null;
  laminateMm: number;
  plyThicknessMm: number;
  plySource: 'geometry' | 'scenario';
  notes: string[];
}

export const MAX_PLIES = 500;

function plyList(indices: readonly number[]): string {
  const runs: [number, number][] = [];
  for (const i of indices) {
    const last = runs.at(-1);
    if (last && i === last[1] + 1) last[1] = i;
    else runs.push([i, i]);
  }
  return runs.map(([a, b]) => (a === b ? `${a}` : `${a}-${b}`)).join(', ');
}

function angleCounts(plies: readonly { angleDeg: number }[]): string {
  const n = new Map<number, number>();
  for (const p of plies) n.set(p.angleDeg, (n.get(p.angleDeg) ?? 0) + 1);
  return [...n].map(([a, c]) => `${c} at ${a}°`).join(', ');
}

export function plyStack(
  part: CompositePart,
  plyThicknessMm: number,
  coreStockMm: number | null,
  overrides: CompositeOverrides = {},
): CompositeStack | { missing: string } {
  const levels = [...part.levels].sort((a, b) => a.thicknessMm - b.thicknessMm);
  if (levels.length === 0)
    return {
      missing:
        'the laminate thickness (no bag-side face was measured): the part is measured as a laminate by its analysis, which starts by itself',
    };
  if (!(plyThicknessMm > 0))
    return { missing: "the material's cured ply thickness (cured_thickness)" };
  const notes: string[] = [];
  let core: CompositeCore | null = null;
  if (overrides.core !== 'none' && coreStockMm != null && coreStockMm > 0) {
    for (let j = 1; j < levels.length; j++) {
      const rise = levels[j]!.thicknessMm - levels[j - 1]!.thicknessMm;
      if (rise >= coreStockMm) {
        core = {
          areaMm2: levels[j]!.regionAreaMm2,
          perimeterMm: levels[j]!.regionPerimeterMm,
          depthMm: rise,
          level: j,
        };
        break;
      }
    }
  }
  const laminate = levels.map(
    (l, j) => l.thicknessMm - (core && j >= core.level ? core.depthMm : 0),
  );
  const thickest = Math.max(...laminate);
  const geometric = Math.max(1, Math.round(thickest / plyThicknessMm));
  const count =
    overrides.plyCount != null && overrides.plyCount >= 1
      ? Math.round(overrides.plyCount)
      : geometric;
  if (!(count <= MAX_PLIES))
    return {
      missing: `a ply count of at most ${MAX_PLIES} (${Number.isFinite(count) ? count : 'an unbounded number of'} plies were asked for: check the ply count set in the Cost Guide and the material's cured ply thickness)`,
    };
  if (overrides.plyCount != null)
    notes.push(
      `${count} plies, set in the Cost Guide (the laminate's ${r3(thickest)} mm over a ${plyThicknessMm} mm cured ply gives ${geometric}).`,
    );
  const [length, width] = part.footprintMm;
  const angles = plyAngles(count);
  const plies: CompositePly[] = [];
  for (let k = 1; k <= count; k++) {
    const needs = ((k - 0.5) / count) * thickest;
    const j = Math.max(
      0,
      laminate.findIndex((t) => t >= needs - 1e-6),
    );
    const l = levels[j]!;
    const whole = j === 0;
    const side = Math.sqrt(l.regionAreaMm2);
    plies.push({
      index: k,
      areaMm2: l.regionAreaMm2,
      perimeterMm: l.regionPerimeterMm,
      level: j,
      angleDeg: angles[k - 1] ?? 0,
      lengthMm: whole ? length : side,
      widthMm: whole ? width : side,
      cutoutAreaMm2: whole ? part.openingsAreaMm2 : 0,
      outerAreaMm2: whole
        ? Math.max(part.outerAreaMm2, l.regionAreaMm2)
        : l.regionAreaMm2,
    });
  }
  const drops = new Set(plies.map((p) => p.level)).size - 1;
  notes.push(
    `${count} plies: the laminate is ${r3(thickest)} mm at its thickest, a ${plyThicknessMm} mm cured ply each${drops > 0 ? `; ${drops} ply drop-off level(s) where it is thinner` : ''}.`,
    `Ply angles: the model carries no ply book, so the stack is laid as a balanced, symmetric quasi-isotropic laminate [${QUASI_ISOTROPIC.join('/')}] repeated and mirrored about its mid-plane (${angleCounts(plies)}), 0° along the part's long side.`,
  );
  if (core)
    notes.push(
      `A honeycomb core: the laminate rises ${r3(core.depthMm)} mm (at least the core stock's ${coreStockMm} mm) over ${r2(core.areaMm2)} mm².`,
    );
  return {
    plies,
    core,
    laminateMm: thickest,
    plyThicknessMm,
    plySource: overrides.plyCount != null ? 'scenario' : 'geometry',
    notes,
  };
}

export interface CompositesRoute {
  key: CompositesRouteKey;
  label: string;
  layupMaterial: string;
  stack: CompositeStack;
  lines: ProcessLineCost[];
  material: {
    plyCostUsd: number;
    coreCostUsd: number;
    costUsd: number;
    boughtAreaM2: number;
    plyMassKg: number;
    costPerKgUsd: number | null;
    runs: Record<string, ReferenceCalcRun>;
  };
  partsPerLoad: number | null;
  totalUsd: number | null;
  complete: boolean;
  warnings: string[];
  tooling: CompositesTool[];
}

export interface CompositesRouteGap {
  key: CompositesRouteKey;
  label: string;
  reason: string;
}

function bandRow(rows: readonly Row[], column: string, value: number): Row | undefined {
  const sorted = [...rows].sort((a, b) => Number(a[column]) - Number(b[column]));
  return sorted.find((r) => Number(r[column]) >= value) ?? sorted[sorted.length - 1];
}

export type CompositeFibre = 'carbon' | 'glass';

export function fibreOf(name: string): CompositeFibre | null {
  if (/\bcarbon\b|\bcfrp\b/i.test(name)) return 'carbon';
  if (/\bglass\b|\bgfrp\b/i.test(name)) return 'glass';
  return null;
}

type RouteDef = (typeof COMPOSITES_ROUTES)[number];

const routeDef = (key: CompositesRouteKey): RouteDef => {
  const r = COMPOSITES_ROUTES.find((x) => x.key === key);
  if (!r) throw new Error(`no composites route ${key}`);
  return r;
};

export interface ResinData {
  name: string;
  perKg: number;
  density: number;
  hold: number;
  dwell: number;
  up: number;
  down: number;
  viscosity: number | null;
}

export function resinDataOf(m: CompositeMaterial | undefined): ResinData | null {
  if (!m) return null;
  const c = m.columns;
  const [perKg, density, hold, dwell, up, down] = [
    c.cost_per_kg,
    c.density_kg_m3,
    c.cure_hold_temperature,
    c.cure_dwell_time,
    c.cure_temperature_ramp_up_rate,
    c.cure_temperature_ramp_down_rate,
  ];
  if (
    perKg == null ||
    density == null ||
    hold == null ||
    dwell == null ||
    up == null ||
    down == null
  )
    return null;
  return {
    name: m.name,
    perKg,
    density,
    hold,
    dwell,
    up,
    down,
    viscosity: c.viscosity_mpas ?? null,
  };
}

export const isFabricRoute = (r: { weights: string }): boolean =>
  r.weights === 'WET' || r.weights === 'LRI';

const lays = (r: RouteDef, m: CompositeMaterial): boolean =>
  isFabricRoute(r)
    ? m.form === 'Fabric'
    : m.form === 'Ply' &&
      (r.weights === 'HLU' ? m.can.hlu : r.weights === 'ATL' ? m.can.atl : m.can.afp);

export function routeMaterial(
  r: RouteDef,
  material: CompositeMaterial,
  materials: readonly CompositeMaterial[],
): { material: CompositeMaterial; standIn: boolean } | { reason: string } {
  if (lays(r, material)) return { material, standIn: false };
  const fibre = fibreOf(material.name);
  if (!fibre)
    return {
      reason: `${material.name} cannot be laid by ${r.process} (Can ${r.weights} false), and its name states no fibre (carbon or glass) to lay a tape or tow of`,
    };
  const width = (m: CompositeMaterial) => m.columns.material_width ?? Infinity;
  const standIn = materials
    .filter((m) => m.id !== material.id && lays(r, m) && fibreOf(m.name) === fibre)
    .sort((a, b) => width(a) - width(b) || a.name.localeCompare(b.name))
    .at(0);
  return standIn
    ? { material: standIn, standIn: true }
    : {
        reason: `${material.name} cannot be laid by ${r.process} (Can ${r.weights} false), and Raw Materials has no ${fibre} material it can lay`,
      };
}

export function buildCompositesRoutes(input: CompositesRouteInput): {
  routes: CompositesRoute[];
  gaps: CompositesRouteGap[];
  missing: string[];
} {
  const groups = new Map<
    string,
    {
      material: CompositeMaterial;
      keys: Set<CompositesRouteKey>;
      fabricRoute: CompositesRouteKey | null;
    }
  >();
  const gaps: CompositesRouteGap[] = [];
  for (const r of COMPOSITES_ROUTES) {
    const chosen = routeMaterial(r, input.material, input.materials ?? []);
    if ('reason' in chosen) {
      gaps.push({ key: r.key, label: r.label, reason: chosen.reason });
      continue;
    }
    const fabricRoute = isFabricRoute(r) ? r.key : null;
    const groupKey = `${chosen.material.id}:${fabricRoute ?? ''}`;
    const group = groups.get(groupKey) ?? {
      material: chosen.material,
      keys: new Set<CompositesRouteKey>(),
      fabricRoute,
    };
    group.keys.add(r.key);
    groups.set(groupKey, group);
  }
  const routes: CompositesRoute[] = [];
  let missing: string[] = [];
  for (const { material, keys, fabricRoute } of groups.values()) {
    const own = material.id === input.material.id;
    const built = routesOfMaterial({ ...input, material, fabricRoute }, keys);
    if (built.missing.length) {
      if (own) missing = built.missing;
      else
        for (const key of keys) {
          const r = routeDef(key);
          gaps.push({
            key,
            label: r.label,
            reason: `${material.name}: ${built.missing.join('; ')}`,
          });
        }
      continue;
    }
    gaps.push(...built.gaps);
    routes.push(
      ...built.routes.map((route) =>
        own
          ? route
          : {
              ...route,
              label: `${route.label} · ${material.name}`,
              warnings: [
                `Laid with ${material.name}, the ${fibreOf(material.name) ?? 'same fibre'} ${route.key === 'fiber_placement' ? 'tow' : route.key === 'tape_layup' ? 'tape' : 'dry fabric'} this route lays: ${input.material.name} cannot be laid by ${routeDef(route.key).process}.`,
                ...route.warnings,
              ],
            },
      ),
    );
  }
  if (missing.length) return { routes: [], gaps: [], missing };
  const order = (k: CompositesRouteKey) =>
    COMPOSITES_ROUTES.findIndex((r) => r.key === k);
  routes.sort((a, b) => order(a.key) - order(b.key));
  gaps.sort((a, b) => order(a.key) - order(b.key));
  return { routes, gaps, missing: [] };
}

function routesOfMaterial(
  input: CompositesRouteInput,
  keys: ReadonlySet<CompositesRouteKey>,
): {
  routes: CompositesRoute[];
  gaps: CompositesRouteGap[];
  missing: string[];
} {
  const { ref, part, scenario, material } = input;
  const none = (...missing: string[]) => ({ routes: [], gaps: [], missing });
  const num = (name: string) => ref.number(name);
  if (material.form !== 'Ply' && material.form !== 'Fabric')
    return none(
      `"${material.name}" is not a ply material (Material Form ${material.form ?? 'not set'}): choose a prepreg in Material Grade`,
    );
  const wi = input.wetInfusion ?? {};
  const fabricVf =
    material.form === 'Fabric'
      ? ((input.fabricRoute === 'wet_layup'
          ? wi['Wet Layup Fibre Volume Fraction']
          : wi['Infusion Fibre Volume Fraction']) ?? null)
      : null;
  const fibreDensity = material.columns.fibre_density;
  const areal = material.columns.areal_weight;
  const plyT =
    material.form === 'Fabric'
      ? fabricVf != null && fibreDensity != null && areal != null
        ? areal / (fibreDensity * 1000 * fabricVf)
        : null
      : material.columns['cured_thickness'];
  if (plyT == null)
    return none(
      material.form === 'Fabric'
        ? `${material.name}: areal_weight, fibre_density and the route's fibre volume fraction (tblWetLayupInfusion, migration 1275)`
        : `${material.name}: cured_thickness`,
    );
  const coreStock = input.coreMaterial?.columns['cured_thickness'] ?? null;
  const stack = plyStack(part, plyT, coreStock, scenario.overrides);
  if ('missing' in stack) return none(stack.missing);

  const variable: SeedProvider = (name) => {
    const value = num(name);
    return value == null
      ? null
      : {
          value,
          source: `Composites variable ${name}${ref.unit(name) ? ` (${ref.unit(name)})` : ''}`,
          ref: { kind: 'variable', domain: COMPOSITES_DOMAIN, name },
        };
  };
  const [length, width] = part.footprintMm;
  const cad: Record<string, CalcSeed | undefined> = {
    tool_area_mm2: {
      value: part.toolAreaMm2,
      source: 'tool side of the laminate (mm²)',
      ref: { kind: 'cad', evidence: 'tool_area' },
    },
    trim_length_mm: {
      value: part.trimLengthMm,
      source: 'trimmed edge: the outline along the layup direction (mm)',
      ref: { kind: 'cad', evidence: 'trim_length' },
    },
    footprint_length_mm: {
      value: length,
      source: "the outline's long extent (mm)",
      ref: { kind: 'cad', evidence: 'footprint_length' },
    },
    footprint_width_mm: {
      value: width,
      source: "the outline's short extent (mm)",
      ref: { kind: 'cad', evidence: 'footprint_width' },
    },
    height_mm: {
      value: part.heightMm,
      source: "the part's height along the layup direction (mm)",
      ref: { kind: 'cad', evidence: 'layup_height' },
    },
    skin_area_mm2: {
      value: part.toolAreaMm2 + part.bagAreaMm2,
      source: 'both skins of the laminate (mm²)',
      ref: { kind: 'cad', evidence: 'skin_area' },
    },
  };
  const materialProvider =
    (m: CompositeMaterial): SeedProvider =>
    (key) => {
      const value = m.columns[key];
      return value == null
        ? null
        : {
            value,
            source: `${m.name}: ${key}`,
            ref: {
              kind: 'material',
              materialId: m.id,
              materialName: m.name,
              column: key,
            },
          };
    };
  type Run = { run: ReferenceCalcRun } | { reasons: string[] };
  const run = (
    calculator: string,
    machine: SandMachine | null,
    engine: Record<string, CalcSeed | undefined>,
    opts: {
      output?: string;
      lookups?: Record<string, CalcSeed | undefined>;
      material?: CompositeMaterial;
      materialSeeds?: Record<string, CalcSeed | undefined>;
    } = {},
  ): Run => {
    const calc = input.spec.calculators.find((c) => c.name === calculator);
    if (!calc) return { reasons: [`${calculator} is not in the calculator spec`] };
    const providers: SeedProviders = {
      variable,
      cad: valuesProvider(cad),
      engine: valuesProvider(engine),
      lookup: valuesProvider(opts.lookups ?? {}),
      scenario: valuesProvider({}),
      material: (key) =>
        opts.materialSeeds?.[key] ?? materialProvider(opts.material ?? material)(key),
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
      opts.output ?? calc.output ?? 'Cycle Time',
    );
    return result.value == null ? { reasons: result.missing } : { run: result };
  };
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
      ref: { kind: 'lookup', domain: COMPOSITES_DOMAIN, table, column, row: id },
    };
  };
  const seed = (value: number, source: string): CalcSeed => ({ value, source });
  const uncrewed = new Set<string>();
  const crewed = (ms: readonly SandMachine[]): SandMachine[] =>
    ms.map((m) => {
      if (m.operators != null || !((m.labourRatePerHr ?? 0) > 0)) return m;
      uncrewed.add(m.machineClass);
      return { ...m, operators: 1 };
    });
  const step = (
    process: string,
    machineClass: string,
    evaluate: (m: SandMachine) => StepOutcome,
    criteria: string[],
  ): CostedStep =>
    selectAndCost({
      process,
      machineClass,
      machines: crewed(input.machinesByClass[machineClass] ?? []),
      evaluate,
      criteria,
      batchSize: scenario.batchSize,
      costContext: input.costContext,
      ref,
      partName: 'part',
      processGroup: COMPOSITES_PROCESS_GROUP,
      namedFirst: true,
    });
  const timed = (
    calculator: string,
    m: SandMachine,
    engine: Record<string, CalcSeed | undefined>,
    lookups: Record<string, CalcSeed | undefined> = {},
  ): StepOutcome => {
    const r = run(calculator, m, engine, { lookups });
    return 'run' in r
      ? { ok: true, sec: r.run.value!, run: r.run, energyCostUsd: 0, notes: [] }
      : fail(...r.reasons);
  };

  const allowance = num('toolPerimeterAllowance') ?? 0;
  const tool = [length + 2 * allowance, width + 2 * allowance] as const;
  const fits = (m: SandMachine, lengthKey: string, widthKey: string): string | null => {
    const [l, w] = [machineValue(m, lengthKey), machineValue(m, widthKey)];
    if (l == null || w == null) return null;
    const ok = (tool[0] <= l && tool[1] <= w) || (tool[0] <= w && tool[1] <= l);
    return ok
      ? null
      : `its ${l} x ${w} mm does not take the ${r2(tool[0])} x ${r2(tool[1])} mm tool (the part with toolPerimeterAllowance ${allowance} mm all round)`;
  };
  const fitsArea = (m: SandMachine) => fits(m, 'useable_length_mm', 'useable_width_mm');
  const fitsTable = (m: SandMachine) => fits(m, 'table_length_mm', 'table_width_mm');

  const warnings = [...stack.notes];
  const zone = (p: CompositePly) => ({
    kind: 'features' as const,
    label: `ply ${p.index}: laminate zone ${p.level}`,
    features: [{ featureId: 'laminate-zones', occurrenceIndex: p.level }],
  });
  const plySeeds = (p: CompositePly) => ({
    ply_area_mm2: withSeedRef(
      seed(
        p.areaMm2,
        `ply ${p.index}: the region at least its place in the stack thick (mm²)`,
      ),
      zone(p),
    ),
    ply_perimeter_mm: withSeedRef(
      seed(p.perimeterMm, `ply ${p.index}: the region's outline (mm)`),
      zone(p),
    ),
    ply_length_mm: withSeedRef(
      seed(p.lengthMm, `ply ${p.index}: its long extent (mm)`),
      zone(p),
    ),
    ply_width_mm: withSeedRef(
      seed(p.widthMm, `ply ${p.index}: its short extent (mm)`),
      zone(p),
    ),
    ply_cutout_area_mm2: withSeedRef(
      seed(p.cutoutAreaMm2, `ply ${p.index}: openings in its outline (mm²)`),
      zone(p),
    ),
    ply_outer_area_mm2: withSeedRef(
      seed(p.outerAreaMm2, `ply ${p.index}: its outline, openings filled (mm²)`),
      zone(p),
    ),
    ply_curvature_per_m: withSeedRef(
      seed(part.curvaturePerM, 'tool side curvature, area-weighted average (1/m)'),
      { kind: 'cad', evidence: 'tool_area' },
    ),
  });
  const plyCountSeed = derivedSeed(
    stack.plies.length,
    'plies in the stack',
    'Plies in the stack',
    [
      inputStep(
        'Laminate at its thickest',
        'mm',
        stack.laminateMm,
        'CAD: the laminate zones, any core taken out',
        {
          kind: 'features',
          label: 'laminate zones',
          features: part.levels.map((_, i) => ({
            featureId: 'laminate-zones',
            occurrenceIndex: i,
          })),
        },
      ),
      inputStep(
        'Cured ply thickness',
        'mm',
        stack.plyThicknessMm,
        `${material.name}: cured_thickness`,
        {
          kind: 'material',
          materialId: material.id,
          materialName: material.name,
          column: 'cured_thickness',
        },
      ),
      ...(stack.plySource === 'scenario'
        ? [
            inputStep(
              'Plies set',
              null,
              stack.plies.length,
              'the ply count set in the Cost Guide',
            ),
          ]
        : []),
      resultStep(
        'Plies',
        null,
        stack.plies.length,
        stack.plySource === 'scenario'
          ? '{Plies set}'
          : 'max(1, round({Laminate at its thickest} / {Cured ply thickness}))',
      ),
    ],
  );
  const perPlySeed = (
    sum: number,
    source: string,
    calculator: string,
    per: ReadonlyArray<{ ply: CompositePly; run: ReferenceCalcRun }>,
    label: string,
  ): CalcSeed =>
    derivedSeed(sum, source, `${label}: ${per.length} plies`, [
      ...per.map(({ ply, run: pr }) =>
        inputStep(
          `Ply ${ply.index}`,
          's',
          pr.value!,
          `${calculator}: ply ${ply.index}`,
          runRef(`${calculator}: ply ${ply.index}`, pr),
        ),
      ),
      resultStep(label, 's', sum, 'the sum over the plies'),
    ]);
  const trimWidth = num('defaultTrimWidth') ?? 0;
  const trimFactor = num('defaultTrimAreaFactor') ?? 1;
  const nestOf = (p: CompositePly) => {
    const rollWidth = material.columns.material_width;
    return rollWidth == null
      ? null
      : plyRollNest({
          blankLengthMm: p.lengthMm + 2 * trimWidth,
          blankWidthMm: p.widthMm + 2 * trimWidth,
          blankAreaMm2: p.areaMm2 + p.perimeterMm * trimWidth * trimFactor,
          rollWidthMm: rollWidth,
          rollAllowanceMm: num('materialRollWidthAllowance') ?? 0,
          quantity: scenario.batchSize,
        });
  };
  const plyNests = stack.plies.map(nestOf);
  const plyMaterialRuns = stack.plies.map((p, i) => {
    const nest = plyNests[i];
    return run(COMPOSITES_CALC.plyMaterial, null, plySeeds(p), {
      ...(nest
        ? {
            materialSeeds: {
              material_utilization: withSeedRef(
                seed(r3(nest.utilizationPct), `ply ${p.index}: ${nest.basis}`),
                {
                  kind: 'calculation',
                  name: `Ply ${p.index} nested on the roll`,
                  evidence: null,
                  steps: [
                    {
                      fieldName: 'Blanks',
                      displayLabel: 'Blanks in the batch',
                      kind: 'input',
                      value: scenario.batchSize,
                    },
                    {
                      fieldName: 'Across',
                      displayLabel: 'Blanks across the roll',
                      kind: 'calculated',
                      value: nest.acrossRoll,
                    },
                    {
                      fieldName: 'Roll Length',
                      displayLabel: 'Roll length used',
                      kind: 'calculated',
                      value: r2(nest.rollLengthMm),
                      unit: 'mm',
                    },
                    {
                      fieldName: 'Utilization',
                      displayLabel: 'Roll used by blanks',
                      kind: 'calculated',
                      value: r3(nest.utilizationPct),
                      unit: '%',
                      formula: 'Blanks x Blank Area / (Roll Width x Roll Length)',
                    },
                  ],
                },
              ),
            },
          }
        : {}),
    });
  });
  if (plyNests.some((n) => n == null))
    warnings.push(
      `Some plies are not nested on the roll (no material_width, or the blank is wider than the roll): they use ${material.name}'s material_utilization.`,
    );
  const badMaterial = plyMaterialRuns.find((r) => 'reasons' in r);
  if (badMaterial && 'reasons' in badMaterial) return none(...badMaterial.reasons);
  const plyRuns = plyMaterialRuns.map((r) => (r as { run: ReferenceCalcRun }).run);
  const plyCost = plyRuns.reduce((s, r) => s + r.value!, 0);
  const plyMass = plyRuns.reduce((s, r) => s + (r.outputs['Ply Mass'] ?? 0), 0);
  const boughtArea = plyRuns.reduce((s, r) => s + (r.outputs['Bought Area'] ?? 0), 0);
  let coreCost = 0;
  const materialRuns: Record<string, ReferenceCalcRun> = {
    ...(plyRuns[0] ? { ply: plyRuns[0] } : {}),
  };
  const core = stack.core;
  const coreZone = core
    ? {
        kind: 'features' as const,
        label: `core: laminate zone ${core.level}`,
        features: [{ featureId: 'laminate-zones', occurrenceIndex: core.level }],
      }
    : undefined;
  const coreSeeds = core
    ? {
        core_area_mm2: withSeedRef(
          seed(core.areaMm2, 'core: the region it rises over (mm²)'),
          coreZone,
        ),
        core_perimeter_mm: withSeedRef(
          seed(core.perimeterMm, "core: that region's outline (mm)"),
          coreZone,
        ),
        core_depth_mm: withSeedRef(
          seed(core.depthMm, 'core: how far the laminate rises over it (mm)'),
          coreZone,
        ),
      }
    : {};
  if (core) {
    if (!input.coreMaterial)
      warnings.push(
        `The core is not costed as material: Raw Materials has no core material "${ref.text('defaultCoreMaterial') ?? 'defaultCoreMaterial'}" (group Composites).`,
      );
    else {
      const c = run(COMPOSITES_CALC.coreMaterial, null, coreSeeds, {
        material: input.coreMaterial,
      });
      if ('reasons' in c)
        warnings.push(`The core material is not costed: ${c.reasons.join('; ')}`);
      else {
        coreCost = c.run.value!;
        materialRuns.core = c.run;
      }
    }
  }

  const toolArea = part.toolAreaMm2 + part.trimLengthMm * allowance + 4 * allowance ** 2;
  const manualRates = ref.table('tblManualToolCleanRates');
  const toolClean = step(
    'Tool Clean',
    COMPOSITES_CLASS.toolClean,
    (m) => {
      const misfit = fitsArea(m);
      if (misfit) return fail(misfit);
      const own = machineValue(m, 'clean_rate_mm2_per_s');
      const method = String(m.specs['cleaning_method'] ?? '');
      const manual = bandRow(manualRates, 'Component Area (mm^2)', toolArea);
      const rate: CalcSeed | undefined =
        own != null && own > 0
          ? {
              value: own,
              source: `machine ${m.name}: clean_rate_mm2_per_s (${method || 'machine'} cleaning)`,
              ref: {
                kind: 'machine',
                machineId: m.id,
                machineName: m.name,
                machineClass: m.machineClass,
                location: m.location,
                column: 'clean_rate_mm2_per_s',
              },
            }
          : lookupSeed(
              'tblManualToolCleanRates',
              manual,
              'Manual Clean Rate (mm^2 / s)',
              ['Component Area (mm^2)'],
            );
      if (!rate)
        return fail(
          'no clean rate: the machine has none and tblManualToolCleanRates is not staged',
        );
      return timed(COMPOSITES_CALC.toolClean, m, { clean_rate_mm2_s: rate });
    },
    [
      'The cell takes the tool',
      "A clean rate: the cell's own, or tblManualToolCleanRates for the tool's area",
    ],
  );
  const moldPrep = step(
    'Mold Preparation',
    COMPOSITES_CLASS.moldPrep,
    (m) => (fitsArea(m) ? fail(fitsArea(m)!) : timed(COMPOSITES_CALC.moldPrep, m, {})),
    ['The area takes the tool'],
  );
  warnings.push(
    'Mold Preparation: memory/Composites gives no cure time for the mold release, so its curing is not timed.',
  );

  const longest = Math.max(...stack.plies.map((p) => p.lengthMm));
  const cut = step(
    'Ultrasonic Cut',
    COMPOSITES_CLASS.cut,
    (m) => {
      const table = machineValue(m, 'table_length_mm');
      if (table != null && table < longest)
        return fail(
          `its ${table} mm table is shorter than the longest ply (${r2(longest)} mm)`,
        );
      const per: Array<{ ply: CompositePly; sec: number; run: ReferenceCalcRun }> = [];
      for (const p of stack.plies) {
        const r = run(COMPOSITES_CALC.plyCut, m, plySeeds(p));
        if ('reasons' in r) return fail(...r.reasons);
        per.push({ ply: p, sec: r.run.value!, run: r.run });
      }
      const sum = per.reduce((s, x) => s + x.sec, 0);
      const outcome = timed(COMPOSITES_CALC.cut, m, {
        ply_cut_s: perPlySeed(
          sum,
          `the plies cut, each by Composites - Ply cutting (${per.length} plies)`,
          COMPOSITES_CALC.plyCut,
          per,
          'Ply Cutting Time',
        ),
        material_rolls: derivedSeed(
          1,
          `one roll of ${material.name}`,
          'Rolls: one ply material',
          [
            inputStep(
              'Ply material',
              null,
              material.name,
              'every ply of the stack is of the one ply material',
              {
                kind: 'material',
                materialId: material.id,
                materialName: material.name,
                column: 'name',
              },
            ),
            resultStep('Rolls', null, 1, 'one roll of the one ply material'),
          ],
        ),
        batch_size: batchSizeSeed(scenario.batchSize),
      });
      return outcome.ok
        ? ({ ...outcome, notes: [], perPly: per } as StepOutcome)
        : outcome;
    },
    ['Its table takes the longest ply'],
  );

  const bag = step(
    'Final Vacuum Bag',
    COMPOSITES_CLASS.handLayup,
    (m) => {
      if (fitsArea(m)) return fail(fitsArea(m)!);
      const outcome = timed(COMPOSITES_CALC.bag, m, {});
      if (!outcome.ok) return outcome;
      const prices = input.consumables;
      if (!prices)
        return {
          ...outcome,
          notes: [
            ...outcome.notes,
            'The bag consumables are not priced: tblBagConsumablePrices (migration 1274) is not staged.',
          ],
        };
      const area = outcome.run.outputs['Tool Area'] ?? 0;
      const sealant =
        (outcome.run.outputs['Bag Perimeter'] ?? 0) *
        (outcome.run.inputs?.['Sealant Multiplier'] ?? 1);
      const used = bagConsumablesUsd(prices, area, sealant);
      return { ...outcome, materialCostUsd: used.usd, energyBasis: used.basis };
    },
    ['The layup cell takes the tool (the part is bagged on it there)'],
  );

  let partsPerLoad: number | null = null;
  const cure = step(
    'Autoclave Cure',
    COMPOSITES_CLASS.autoclave,
    (m) => {
      const shared = ref.text('autoclavesIsShared') === 'true' ? 1 : 0;
      const load = run(COMPOSITES_CALC.autoclaveLoad, m, {
        autoclave_shared: seed(
          shared,
          `autoclavesIsShared ${shared === 1 ? 'true' : 'false'}`,
        ),
      });
      if ('reasons' in load) return fail(...load.reasons);
      const n = load.run.value!;
      if (!(n > 0))
        return fail(
          `the tool (${r2(tool[0])} x ${r2(tool[1])} mm, ${r2(part.heightMm + (num('toolHeightAllowance') ?? 0))} mm high) does not fit within its usable ${machineValue(m, 'useable_diameter_mm')} mm diameter and ${machineValue(m, 'useable_length_mm')} mm length (autoclaveSizeCapacitySafetyFactor)`,
        );
      const outcome = timed(
        COMPOSITES_CALC.cure,
        m,
        {
          parts_per_load: withSeedRef(
            seed(
              n,
              `${r2(n)} parts per load (Composites - Autoclave load${shared ? ', shared autoclave' : ''})`,
            ),
            runRef(`${COMPOSITES_CALC.autoclaveLoad} on ${m.name}`, load.run),
          ),
        },
        {},
      );
      if (!outcome.ok) return outcome;
      const loaded = { ...outcome, loadParts: n };
      const diameter = machineValue(m, 'useable_diameter_mm');
      const length = machineValue(m, 'useable_length_mm');
      const hold = material.columns.cure_hold_temperature;
      const cycle =
        diameter != null && length != null && hold != null
          ? autoclaveCycleKwh(
              input.autoclaveEnergy ?? [],
              hold,
              (Math.PI * (diameter / 2) ** 2 * length) / 1e9,
            )
          : null;
      const energy = input.energy;
      if (cycle && energy)
        return {
          ...loaded,
          energyCostUsd: (cycle.kwh / n) * energy.usdPerKwh,
          energyBasis: `${cycle.basis} / ${r2(n)} parts at ${energy.usdPerKwh} USD/kWh (${energy.source})`,
        };
      return {
        ...loaded,
        notes: [
          ...outcome.notes,
          !cycle
            ? `The autoclave energy is not charged: ${m.name}'s usable size, the cure hold temperature or tblAutoclaveCycleEnergy (migration 1274) is missing.`
            : 'The autoclave energy is not charged: the location has no electricity price.',
        ],
      };
    },
    ['The tool fits its usable diameter and length within the safety factor'],
  );
  partsPerLoad = (cure.outcome as { loadParts?: number } | null)?.loadParts ?? null;

  const handlingRows = ref.table('tblHandlingTimes');
  const box = handlingRows
    .filter(
      (r) =>
        Number(r['Box Length (mm)']) >= length && Number(r['Box Width (mm)']) >= width,
    )
    .sort(
      (a, b) =>
        Number(a['Box Length (mm)']) * Number(a['Box Width (mm)']) -
        Number(b['Box Length (mm)']) * Number(b['Box Width (mm)']),
    )[0];
  const bench = step(
    'Bench Operation',
    COMPOSITES_CLASS.bench,
    (m) =>
      fitsArea(m)
        ? fail(fitsArea(m)!)
        : timed(
            COMPOSITES_CALC.bench,
            m,
            {},
            {
              'tblHandlingTimes.Tool Handling Time (s)': lookupSeed(
                'tblHandlingTimes',
                box,
                'Tool Handling Time (s)',
                ['Box Length (mm)', 'Box Width (mm)'],
              ),
              'tblHandlingTimes.Part Handling Time (s)': lookupSeed(
                'tblHandlingTimes',
                box,
                'Part Handling Time (s)',
                ['Box Length (mm)', 'Box Width (mm)'],
              ),
            },
          ),
    ['The bench takes the tool'],
  );
  const layupTool = ((): CompositesTool | null => {
    const t = input.layupTool;
    if (!t) return null;
    const amortized = layupToolPerPart(t.tool, toolArea, t.lifetimeParts);
    return {
      key: 'layup-tool',
      description: `Layup tool (${t.tool.material}, ${t.tool.plateMm} mm plate)`,
      detail: amortized.basis,
      costUsd: r2(amortized.toolUsd * amortized.tools),
      perPartUsd: r4(amortized.perPartUsd),
      amortizationParts: amortized.parts,
    };
  })();
  const cuts = compositeCutFeatures(part, input.drilling ?? null);
  const trimming = (() => {
    const lengthMm =
      part.trimLengthMm + cuts.routed.reduce((t, f) => t + f.perimeterMm, 0);
    if (!(lengthMm > 0)) return null;
    const { sec, feedMmPerMin } = trimSeconds(lengthMm);
    const run: ReferenceCalcRun = {
      sec,
      value: sec,
      outputs: {},
      trace: [
        {
          fieldName: 'Outline Length',
          displayLabel: 'Outline',
          kind: 'input',
          value: r2(part.trimLengthMm),
          unit: 'mm',
          source: 'the laminate outline measured from the CAD',
          evidence: 'trim_length',
          ref: { kind: 'cad', evidence: 'trim_length' },
        },
        ...cuts.routed.map((f) => ({
          fieldName: f.name,
          displayLabel: f.name,
          kind: 'input' as const,
          value: r2(f.perimeterMm),
          unit: 'mm',
          source: `its edge measured from the CAD: ${f.why}`,
          ref: cutFeatureRef(f, 'trim_length'),
        })),
        {
          fieldName: 'Trim Length',
          displayLabel: 'Trim length',
          kind: 'calculated',
          value: r2(lengthMm),
          unit: 'mm',
          formula: cuts.routed.length ? 'Outline + the edges of the cut-outs' : 'Outline',
        },
        {
          fieldName: 'Feed Rate',
          displayLabel: 'Router feed',
          kind: 'calculated',
          value: r2(feedMmPerMin),
          unit: 'mm/min',
          formula: 'vc x 1000 / (pi x D) x flutes x fz',
          source: TRIM_CUTTER.source,
        },
        {
          fieldName: 'Cycle Time',
          displayLabel: 'Trim time',
          kind: 'calculated',
          value: r2(sec),
          unit: 's',
          formula: 'Trim Length / Feed Rate x 60',
        },
      ],
      missing: [],
      calculatorId: null,
      calculatorVersion: null,
      lookups: {},
    };
    const costed = step(
      COMPOSITE_TRIMMING,
      COMPOSITES_CLASS.router,
      () => ({ ok: true, sec, run, energyCostUsd: 0, notes: [] }),
      [
        `A ${TRIM_CUTTER.diameterMm} mm router cuts the ${r2(part.trimLengthMm)} mm outline${cuts.routed.length ? ` and ${cuts.routed.length} cut-out${cuts.routed.length === 1 ? '' : 's'}` : ''} from the CAD`,
      ],
    );
    const secPerMm = sec / lengthMm;
    const breakdown: FeatureOp[] = [
      {
        name: `Outline: ${r2(part.trimLengthMm)} mm`,
        featureType: 'Trim edge',
        timeSec: r2(part.trimLengthMm * secPerMm),
        count: 1,
      },
      ...cuts.routed.map((f) => ({
        name: `${f.name}: ${r2(f.perimeterMm)} mm edge`,
        featureType: 'Cut-out',
        timeSec: r2(f.perimeterMm * secPerMm),
        count: 1,
        ...(f.faceIds.length ? { faceIds: [...f.faceIds] } : {}),
      })),
    ].filter((b) => b.timeSec > 0);
    return { ...costed.line, featureBreakdown: breakdown, actsOnWholePart: true };
  })();
  const drilling = (() => {
    if (cuts.drilled.length === 0) return null;
    const costed = step(
      COMPOSITE_DRILLING,
      COMPOSITES_CLASS.router,
      (router) => {
        const spindle = machineValue(router, 'spindle_speed_rpm');
        const each = cuts.drilled.map((f) => ({ f, ...drillSeconds(f, spindle) }));
        const sec = each.reduce((t, e) => t + e.sec, 0);
        return {
          ok: true,
          sec,
          energyCostUsd: 0,
          notes: [],
          perHole: each.map((e) => e.sec),
          run: {
            sec,
            value: sec,
            outputs: {},
            trace: [
              ...each.flatMap((e) => [
                {
                  fieldName: `${e.f.name}: size`,
                  displayLabel: e.f.name,
                  kind: 'input' as const,
                  value: r2(e.f.diameterMm),
                  unit: 'mm',
                  source: `${e.f.from === 'hole' ? 'the hole' : 'the round opening'} measured from the CAD: Ø${r2(e.f.diameterMm)} mm, ${r2(e.f.depthMm)} mm deep${e.f.from === 'opening' ? ' (through the laminate)' : ''}`,
                  ref: cutFeatureRef(e.f, 'hole_diameters'),
                },
                {
                  fieldName: `${e.f.name}: time`,
                  displayLabel: `${e.f.name}: drilling time`,
                  kind: 'calculated' as const,
                  value: r2(e.sec),
                  unit: 's',
                  formula: `${r2(e.f.depthMm)} mm / (${Math.round(e.rpm)} rpm x ${e.f.row.feedMmPerRev} mm/rev) x 60`,
                  source: `${e.f.row.vcMPerMin} m/min and ${e.f.row.feedMmPerRev} mm/rev for Ø${e.f.row.minMm} to ${e.f.row.maxMm} mm (${input.drilling?.source ?? 'tblDrillReamData'})${e.limited ? `, spindle held at the machine's ${Math.round(e.rpm)} rpm` : ''}`,
                },
              ]),
              {
                fieldName: 'Cycle Time',
                displayLabel: 'Drilling time',
                kind: 'calculated' as const,
                value: r2(sec),
                unit: 's',
                formula:
                  'sum of Hole Depth / (Spindle Speed x Feed) x 60, Spindle Speed = vc x 1000 / (pi x D)',
              },
            ],
            missing: [],
            calculatorId: null,
            calculatorVersion: null,
            lookups: {},
          },
        };
      },
      [
        `The router drills ${cuts.drilled.length} hole${cuts.drilled.length === 1 ? '' : 's'} measured from the CAD, timed from each one's diameter and depth`,
      ],
    );
    const perHole = (costed.outcome as { perHole?: number[] } | null)?.perHole ?? [];
    return {
      ...costed.line,
      featureBreakdown: cuts.drilled.map((f, i) => ({
        name: f.name,
        featureType: 'Drilled hole',
        timeSec: r2(perHole[i] ?? 0),
        count: 1,
        ...(f.faceIds.length ? { faceIds: [...f.faceIds] } : {}),
      })),
      actsOnWholePart: cuts.drilled.every((f) => f.faceIds.length === 0),
    };
  })();

  const handPlyOf = (
    p: CompositePly,
    complexity: number,
    row: Row | undefined,
    guide: number,
    laser: boolean,
    machineName: string,
  ): { run: ReferenceCalcRun } | { reason: string } => {
    const lo = Number(row?.['Ply Layup Time Min (min)']);
    const hi = Number(row?.['Ply Layup Time Max (min)']);
    if (!(lo > 0) || !(hi >= lo))
      return { reason: 'tblPlyHandLayupTimes has no band for the ply area' };
    const width = material.columns['material_width'];
    const tape =
      width != null &&
      width > 0 &&
      width <= Math.max(...HAND_LAYUP.tapes.map((t) => t.widthMm)) + 1
        ? [...HAND_LAYUP.tapes].sort(
            (a, b) => Math.abs(a.widthMm - width) - Math.abs(b.widthMm - width),
          )[0]
        : undefined;
    const scale = Math.sqrt(p.areaMm2 / Math.max(1, p.lengthMm * p.widthMm));
    const strips =
      tape && width != null
        ? plyCourses(p.lengthMm * scale, p.widthMm * scale, p.angleDeg, {
            bandMm: width,
            unitMm: width,
            laydownMmPerS: 1,
            accelMmPerS2: 0,
            courseEndS: 0,
            turnaroundS: 0,
            minCourseMm: 0,
          }).courseLengthsMm
        : null;
    const base =
      tape && strips
        ? strips.reduce((t, len) => t + firstOrderSeconds(len / 1000, tape.v0, tape.tauH), 0)
        : firstOrderSeconds(p.areaMm2 / 1e6, HAND_LAYUP.woven.v0, HAND_LAYUP.woven.tauH);
    const spread = 1 + complexity * (hi / lo - 1);
    const sec = base * spread * guide;
    const calc = (
      fieldName: string,
      value: number,
      unit: string | undefined,
      extra: { formula?: string; source?: string } = {},
    ) => ({
      fieldName,
      displayLabel: fieldName,
      kind: 'calculated' as const,
      value: r3(value),
      ...(unit ? { unit } : {}),
      ...extra,
    });
    return {
      run: {
        sec,
        value: sec,
        outputs: {},
        trace: [
          calc('Ply Angle', p.angleDeg, 'deg', {
            source: 'the quasi-isotropic stack (no ply book in the model)',
          }),
          calc('Ply Area', p.areaMm2, 'mm²', { source: 'CAD laminate zone' }),
          ...(tape && strips
            ? [
                calc('Strips', strips.length, undefined, {
                  formula: `ceil(ply span across ${p.angleDeg}° / ${width} mm tape)`,
                }),
                calc('Placement Time', base, 's', {
                  formula: `each strip of length L: sqrt((L / ${tape.v0} m/h)² + 2 x ${tape.tauH} h x L / ${tape.v0} m/h), ${tape.widthMm} mm tape row`,
                  source: HAND_LAYUP.source,
                }),
              ]
            : [
                calc('Placement Time', base, 's', {
                  formula: `sqrt((A / ${HAND_LAYUP.woven.v0} m²/h)² + 2 x ${HAND_LAYUP.woven.tauH} h x A / ${HAND_LAYUP.woven.v0} m²/h), hand layup of woven prepreg`,
                  source: HAND_LAYUP.source,
                }),
              ]),
          calc('Complexity Spread', spread, undefined, {
            formula: `1 + complexity ${r3(complexity)} x (Ply Layup Time Max ${hi} / Min ${lo} - 1)`,
            source: 'tblPlyHandLayupTimes band for the ply area; Composites - Ply complexity',
          }),
          calc('Guide Multiplier', guide, undefined, {
            source: laser
              ? `${machineName} has laser projection: no layup guides`
              : 'Composites variable manualLayupGuideMultiplier (no laser projection)',
          }),
          calc('Ply Time', sec, 's', {
            formula: 'Placement Time x Complexity Spread x Guide Multiplier',
          }),
        ],
        missing: [],
        calculatorId: null,
        calculatorVersion: null,
        lookups: {},
      },
    };
  };
  const depositionOf = (
    weights: 'ATL' | 'AFP',
    m: SandMachine,
    p: CompositePly,
    complexity: number,
  ): { run: ReferenceCalcRun; blank: PlyCourses } | { reason: string } => {
    const data = DEPOSITION[weights];
    const width = material.columns['material_width'];
    const widest = machineValue(m, 'max_material_width_mm');
    const speed = machineValue(m, 'max_deposition_rate_mm_per_s');
    if (width == null || !(width > 0))
      return { reason: `${material.name}: material_width (the ${weights === 'AFP' ? 'tow' : 'tape'} width)` };
    if (widest != null && width > widest)
      return {
        reason: `it lays ${weights === 'AFP' ? 'tows' : 'tape'} up to ${widest} mm wide, ${material.name} is ${width} mm`,
      };
    if (speed == null || !(speed > 0))
      return { reason: `machine ${m.name}: max_deposition_rate_mm_per_s` };
    const spools = machineValue(m, 'total_number_of_spools');
    const headBand = machineValue(m, 'max_bandwidth_mm');
    const band =
      weights === 'ATL'
        ? width
        : Math.min(headBand ?? Infinity, spools != null && spools > 0 ? spools * width : Infinity);
    if (!Number.isFinite(band) || !(band > 0))
      return { reason: `machine ${m.name}: max_bandwidth_mm or total_number_of_spools` };
    const minFactor = num(`minLayupRateFactor${weights}`) ?? 1;
    const laydown = speed * (1 - complexity * (1 - minFactor));
    const turnaround = num(`average${weights}RapidTraverseTime`) ?? 0;
    const scale = Math.sqrt(p.areaMm2 / Math.max(1, p.lengthMm * p.widthMm));
    const [bl, bw] = [p.lengthMm * scale + 2 * trimWidth, p.widthMm * scale + 2 * trimWidth];
    const plan = plyCourses(bl, bw, p.angleDeg, {
      bandMm: band,
      unitMm: width,
      laydownMmPerS: laydown,
      accelMmPerS2: data.accelMmPerS2,
      courseEndS: data.courseEndS,
      turnaroundS: turnaround,
      minCourseMm: data.minCourseMm,
    });
    const step = (
      fieldName: string,
      value: number,
      unit: string | undefined,
      extra: { formula?: string; source?: string } = {},
    ) => ({
      fieldName,
      displayLabel: fieldName,
      kind: 'calculated' as const,
      value: r2(value),
      ...(unit ? { unit } : {}),
      ...extra,
    });
    const run: ReferenceCalcRun = {
      sec: plan.sec,
      value: plan.sec,
      outputs: { Courses: plan.courses, 'Laid Area': plan.laidAreaMm2 },
      trace: [
        step('Ply Angle', p.angleDeg, 'deg', {
          source: 'the quasi-isotropic stack (no ply book in the model)',
        }),
        step('Ply Length', bl, 'mm', {
          formula: `the ply's ${Math.round(p.areaMm2)} mm² in the outline's proportions + ${trimWidth} mm trim each side`,
          source: 'CAD laminate zone + defaultTrimWidth',
        }),
        step('Ply Width', bw, 'mm', { formula: 'as Ply Length' }),
        step('Band Width', band, 'mm', {
          formula:
            weights === 'ATL'
              ? `${material.name} tape width`
              : `min(head max_bandwidth_mm ${headBand ?? '-'}, ${spools ?? '-'} spools x ${width} mm tow)`,
          source: `machine ${m.name} + ${material.name}`,
        }),
        step('Laydown Speed', laydown, 'mm/s', {
          formula: `max_deposition_rate_mm_per_s ${speed} x (1 - complexity ${r3(complexity)} x (1 - minLayupRateFactor${weights} ${minFactor}))`,
          source: `machine ${m.name}; Composites variable minLayupRateFactor${weights}`,
        }),
        step('Courses', plan.courses, undefined, {
          formula: 'ceil(ply span across the fibre direction / Band Width)',
        }),
        step('Course Length', plan.courseMm, 'mm', {
          formula: `the head's travel along each course at ${p.angleDeg}°, from where its first ${weights === 'AFP' ? 'tow' : 'tape edge'} starts on the ply to where its last one ends, each at least ${data.minCourseMm} mm (minimum course length)`,
          source: data.source,
        }),
        step('Laying Time', plan.layingS, 's', {
          formula: `each course: length / speed + speed / acceleration (${data.accelMmPerS2} mm/s²), or 2 sqrt(length / acceleration) when too short to reach speed`,
          source: data.source,
        }),
        step('Course End Time', plan.courseEndS, 's', {
          formula: `Courses x ${data.courseEndS} s cut and restart`,
          source: data.source,
        }),
        step('Turnaround Time', plan.turnaroundS, 's', {
          formula: `(Courses - 1) x average${weights}RapidTraverseTime ${turnaround} s`,
          source: `Composites variable average${weights}RapidTraverseTime`,
        }),
        step('Laid Area', plan.laidAreaMm2, 'mm²', {
          formula:
            weights === 'ATL'
              ? 'each course lays the full tape width, cut at the ply edges by the head knife; where the last course is wider than what is left of the ply, its tape overhangs the edge'
              : 'each tow is cut square at the ply edge, over its own longest chord; tows off the ply are not laid',
        }),
        step('Ply Time', plan.sec, 's', {
          formula: 'Laying Time + Course End Time + Turnaround Time',
        }),
      ],
      missing: [],
      calculatorId: null,
      calculatorVersion: null,
      lookups: {},
    };
    return { run, blank: plan };
  };
  const laidMaterial = (
    plans: readonly PlyCourses[] | null,
  ):
    | { cost: number; mass: number; bought: number; run: ReferenceCalcRun | null; note: string }
    | { reasons: string[] }
    | null => {
    if (plans?.length !== stack.plies.length) return null;
    const own = material.columns.material_utilization;
    if (own == null || !(own > 0)) return { reasons: [`${material.name}: material_utilization`] };
    let cost = 0;
    let mass = 0;
    let bought = 0;
    let laidTotal = 0;
    let first: ReferenceCalcRun | null = null;
    for (const [i, p] of stack.plies.entries()) {
      const blank = p.areaMm2 + p.perimeterMm * trimWidth * trimFactor;
      const laidArea = Math.max(blank, plans[i]?.laidAreaMm2 ?? blank);
      laidTotal += laidArea;
      const util = (own * blank) / laidArea;
      const pr = run(COMPOSITES_CALC.plyMaterial, null, plySeeds(p), {
        materialSeeds: {
          material_utilization: seed(
            r3(util),
            `ply ${p.index}: ${material.name} material_utilization ${own}% x blank ${Math.round(blank)} mm² / ${Math.round(laidArea)} mm² the head lays at ${p.angleDeg}°`,
          ),
        },
      });
      if ('reasons' in pr) return { reasons: pr.reasons };
      first ??= pr.run;
      cost += pr.run.value ?? 0;
      mass += pr.run.outputs['Ply Mass'] ?? 0;
      bought += pr.run.outputs['Bought Area'] ?? 0;
    }
    return {
      cost,
      mass,
      bought,
      run: first,
      note: `Material laid by the head: ${r3(laidTotal / 1e6)} m² over the ${stack.plies.length} plies (${r2((100 * stack.plies.reduce((t, p) => t + p.areaMm2, 0)) / laidTotal)}% of it stays in the part), bought at ${material.name}'s ${own}% utilization.`,
    };
  };

  const routes: CompositesRoute[] = [];
  const gaps: CompositesRouteGap[] = [];
  const layupTimes = ref.table('tblPlyHandLayupTimes');
  const withPlies = (s: CostedStep, kind: 'cut' | 'layup'): ProcessLineCost => {
    const per = (
      s.outcome as {
        perPly?: Array<{ ply: CompositePly; sec: number }>;
        coreSec?: number;
      } | null
    )?.perPly;
    if (!per) return s.line;
    const groups = new Map<string, { ply: CompositePly; plies: number[]; sec: number }>();
    for (const { ply, sec } of per) {
      const key = `${ply.level}:${ply.angleDeg}`;
      const g = groups.get(key) ?? { ply, plies: [], sec: 0 };
      g.plies.push(ply.index);
      g.sec += sec;
      groups.set(key, g);
    }
    const breakdown: FeatureOp[] = [...groups.values()].map(({ ply, plies, sec }) => ({
      name: `${ply.angleDeg}° plies ×${plies.length}${ply.level > 0 ? ` (drop-off level ${ply.level})` : ''}: ${Math.round(ply.areaMm2)} mm² each, plies ${plyList(plies)}`,
      featureType: 'Ply',
      timeSec: r2(sec),
      count: plies.length,
      featureIds: ['laminate-zones'],
      occurrenceRefs: [{ featureId: 'laminate-zones', occurrenceIndex: ply.level }],
    }));
    const coreSec = (s.outcome as { coreSec?: number }).coreSec ?? 0;
    if (kind === 'layup' && core && coreSec > 0)
      breakdown.push({
        name: 'Core',
        featureType: 'Core',
        timeSec: r2(coreSec),
        count: 1,
        featureIds: ['laminate-zones'],
        occurrenceRefs: [{ featureId: 'laminate-zones', occurrenceIndex: core.level }],
      });
    return {
      ...s.line,
      featureBreakdown: breakdown,
      formsPartFeatures: kind === 'layup',
    };
  };
  for (const r of COMPOSITES_ROUTES) {
    if (!keys.has(r.key)) continue;
    if (core && r.weights !== 'HLU') {
      gaps.push({
        key: r.key,
        label: r.label,
        reason:
          'a honeycomb core is placed by hand: memory/Composites has core operations under Hand Layup only',
      });
      continue;
    }
    if (isFabricRoute(r)) {
      const wet = r.weights === 'WET';
      const resin = resinDataOf(
        (input.resins ?? []).find(
          (m) => m.resinUse === (wet ? 'laminating' : 'infusion'),
        ),
      );
      const rate = (k: string): number | null => {
        const v = wi[k];
        return v != null && v > 0 ? v : null;
      };
      const needed = wet
        ? ['Wet Layup Rate']
        : [
            'Dry Fabric Layup Rate',
            'Peel Ply Rate',
            'Flow Medium Rate',
            'Flow Medium Coverage',
            'Feed Line Rate',
            'Vacuum Line Rate',
            'Tack Tape Rate',
            'Vacuum Bag Rate',
            'Pull Vacuum Rate',
            'Leak Check Rate',
            'Debag Rate',
            'Flow Medium Permeability',
            'Infusion Pressure',
          ];
      const absent = needed.filter((k) => rate(k) == null);
      const viscosity = resin?.viscosity ?? null;
      if (
        !resin ||
        (!wet && viscosity == null) ||
        absent.length ||
        fabricVf == null ||
        fibreDensity == null
      ) {
        gaps.push({
          key: r.key,
          label: r.label,
          reason: !resin
            ? `Raw Materials has no priced ${wet ? 'laminating' : 'infusion'} epoxy with its density and cure (migration 1275)`
            : !wet && viscosity == null
              ? `${resin.name}: viscosity_mpas`
              : `tblWetLayupInfusion (migration 1275) has no ${absent.join(', ')}`,
        });
        continue;
      }
      const R = (k: string): number => rate(k) ?? Number.NaN;
      const src = (k: string) => input.wetInfusionSources?.[k] ?? 'tblWetLayupInfusion';
      const plyM2 = stack.plies.reduce((t, p) => t + p.areaMm2, 0) / 1e6;
      const toolM2 = toolArea / 1e6;
      const perimeterM = (part.trimLengthMm + 8 * allowance) / 1000;
      const lineM = (length + 2 * allowance) / 1000;
      const flowM = (width + 2 * allowance) / 1000;
      const per = (quantity: number, key: string) => (quantity / R(key)) * 3600;
      const fillSec = wet
        ? 0
        : (((viscosity ?? 0) / 1000) * (1 - fabricVf) * flowM ** 2) /
          (2 * R('Flow Medium Permeability') * R('Infusion Pressure'));
      const parts: { label: string; sec: number; formula: string; key: string }[] = wet
        ? [
            {
              label: 'Wet layup',
              sec: per(plyM2, 'Wet Layup Rate'),
              formula: `${r2(plyM2)} m² of fabric / Wet Layup Rate`,
              key: 'Wet Layup Rate',
            },
          ]
        : [
            {
              label: 'Dry fabric layup',
              sec: per(plyM2, 'Dry Fabric Layup Rate'),
              formula: `${r2(plyM2)} m² / Dry Fabric Layup Rate`,
              key: 'Dry Fabric Layup Rate',
            },
            {
              label: 'Peel ply',
              sec: per(toolM2, 'Peel Ply Rate'),
              formula: `${r2(toolM2)} m² / Peel Ply Rate`,
              key: 'Peel Ply Rate',
            },
            {
              label: 'Flow medium',
              sec: per(toolM2 * R('Flow Medium Coverage'), 'Flow Medium Rate'),
              formula: `${r2(toolM2)} m² x Flow Medium Coverage / Flow Medium Rate`,
              key: 'Flow Medium Rate',
            },
            {
              label: 'Feed line',
              sec: per(lineM, 'Feed Line Rate'),
              formula: `${r2(lineM)} m / Feed Line Rate`,
              key: 'Feed Line Rate',
            },
            {
              label: 'Vacuum line',
              sec: per(lineM, 'Vacuum Line Rate'),
              formula: `${r2(lineM)} m / Vacuum Line Rate`,
              key: 'Vacuum Line Rate',
            },
            {
              label: 'Tack tape',
              sec: per(perimeterM, 'Tack Tape Rate'),
              formula: `${r2(perimeterM)} m / Tack Tape Rate`,
              key: 'Tack Tape Rate',
            },
            {
              label: 'Vacuum bag',
              sec: per(toolM2, 'Vacuum Bag Rate'),
              formula: `${r2(toolM2)} m² / Vacuum Bag Rate`,
              key: 'Vacuum Bag Rate',
            },
            {
              label: 'Pull vacuum',
              sec: per(toolM2, 'Pull Vacuum Rate'),
              formula: `${r2(toolM2)} m² / Pull Vacuum Rate`,
              key: 'Pull Vacuum Rate',
            },
            {
              label: 'Leak check',
              sec: per(perimeterM, 'Leak Check Rate'),
              formula: `${r2(perimeterM)} m / Leak Check Rate`,
              key: 'Leak Check Rate',
            },
            {
              label: 'Resin fill',
              sec: fillSec,
              formula: `Darcy: ${viscosity ?? 0} mPa·s x porosity ${r3(1 - fabricVf)} x (${r2(flowM)} m flow length)² / (2 x Flow Medium Permeability x Infusion Pressure)`,
              key: 'Flow Medium Permeability',
            },
            {
              label: 'Debag',
              sec: per(toolM2, 'Debag Rate'),
              formula: `${r2(toolM2)} m² / Debag Rate`,
              key: 'Debag Rate',
            },
          ];
      const layupSec = parts.reduce((t, x) => t + x.sec, 0);
      const layupRun: ReferenceCalcRun = {
        sec: layupSec,
        value: layupSec,
        outputs: {},
        trace: [
          ...parts.map((x) => ({
            fieldName: x.label,
            displayLabel: x.label,
            kind: 'calculated' as const,
            value: r2(x.sec),
            unit: 's',
            formula: x.formula,
            source: src(x.key),
          })),
          {
            fieldName: 'Cycle Time',
            displayLabel: `${r.process} time`,
            kind: 'calculated' as const,
            value: r2(layupSec),
            unit: 's',
          },
        ],
        missing: [],
        calculatorId: null,
        calculatorVersion: null,
        lookups: {},
      };
      const fabricPrices = input.consumables;
      const flowPrice = fabricPrices?.extra['Flow Medium'];
      const spiralPrice = fabricPrices?.extra['Spiral Tube'];
      const infusionConsumables =
        !wet && fabricPrices != null && flowPrice != null && spiralPrice != null
          ? {
              usd:
                toolM2 *
                  (fabricPrices.usd['Peel Ply'] +
                    fabricPrices.usd['Bag Film'] +
                    flowPrice) +
                perimeterM * fabricPrices.usd['Sealant Tape'] +
                2 * lineM * spiralPrice,
              basis: `peel ply, flow medium and bag film over ${r2(toolM2)} m², sealant over ${r2(perimeterM)} m, spiral tube over ${r2(2 * lineM)} m of feed and vacuum line (${fabricPrices.source})`,
            }
          : null;
      const layupStep = step(
        r.process,
        r.machineClass,
        (m) =>
          fitsArea(m)
            ? fail(fitsArea(m) ?? '')
            : {
                ok: true,
                sec: layupSec,
                run: layupRun,
                energyCostUsd: 0,
                notes: [],
                ...(infusionConsumables
                  ? {
                      materialCostUsd: infusionConsumables.usd,
                      energyBasis: infusionConsumables.basis,
                    }
                  : {}),
              },
        ['The layup cell takes the tool'],
      );
      const toolHeight = part.heightMm + (num('toolHeightAllowance') ?? 0);
      const rampStart = num('resinCureRampUpStartTemperature');
      const rampFinish = num('resinCureRampDownFinishTemperature');
      const ovenStep = step(
        'Oven Cure',
        COMPOSITES_CLASS.oven,
        (m) => {
          const ovenL = machineValue(m, 'oven_length_mm');
          const ovenW = machineValue(m, 'oven_width_mm');
          const ovenH = machineValue(m, 'oven_height_mm');
          if (ovenL == null || ovenW == null || ovenH == null)
            return fail(
              `machine ${m.name}: oven_length_mm, oven_width_mm and oven_height_mm`,
            );
          if (rampStart == null || rampFinish == null)
            return fail(
              'composites variables resinCureRampUpStartTemperature and resinCureRampDownFinishTemperature',
            );
          if (toolHeight > ovenH)
            return fail(
              `its ${ovenH} mm height does not take the ${r2(toolHeight)} mm tool`,
            );
          const onFloor = (a: number, b: number) =>
            Math.floor(ovenL / a) * Math.floor(ovenW / b);
          const n = Math.max(onFloor(tool[0], tool[1]), onFloor(tool[1], tool[0]));
          if (n < 1)
            return fail(
              `its ${ovenL} x ${ovenW} mm floor does not take the ${r2(tool[0])} x ${r2(tool[1])} mm tool`,
            );
          const loadMin =
            Math.max(0, resin.hold - rampStart) / resin.up +
            resin.dwell +
            Math.max(0, resin.hold - rampFinish) / resin.down;
          const moveIn = num('moveIntoAutoclaveTime') ?? 0;
          const sec = (loadMin * 60 + moveIn) / n;
          const ovenRun: ReferenceCalcRun = {
            sec,
            value: sec,
            outputs: { 'Parts per Load': n },
            trace: [
              {
                fieldName: 'Load Cycle',
                displayLabel: 'Oven cycle per load',
                kind: 'calculated',
                value: r2(loadMin * 60 + moveIn),
                unit: 's',
                formula: `ramp ${rampStart}->${resin.hold} °C at ${resin.up} °C/min + ${resin.dwell} min at ${resin.hold} °C + ramp down to ${rampFinish} °C + ${moveIn} s to load`,
                source: `${resin.name}: cure (Raw Materials, migration 1275)`,
              },
              {
                fieldName: 'Parts per Load',
                displayLabel: 'Tools on the oven floor',
                kind: 'calculated',
                value: n,
                formula: `${ovenL} x ${ovenW} mm floor / ${r2(tool[0])} x ${r2(tool[1])} mm tool`,
              },
              {
                fieldName: 'Cycle Time',
                displayLabel: 'Oven time per part',
                kind: 'calculated',
                value: r2(sec),
                unit: 's',
                formula: 'Load Cycle / Parts per Load',
              },
            ],
            missing: [],
            calculatorId: null,
            calculatorVersion: null,
            lookups: {},
          };
          const loaded = {
            ok: true as const,
            sec,
            run: ovenRun,
            energyCostUsd: 0,
            notes: [],
            loadParts: n,
          };
          return loaded;
        },
        ['The tool fits the oven floor and height'],
      );
      const fibreKg = plyMass;
      const resinKg =
        (fibreKg * (1 - fabricVf) * resin.density) / (fabricVf * fibreDensity * 1000);
      const resinCost = resinKg * resin.perKg;
      const fabricLines: ProcessLineCost[] = [
        { ...toolClean.line, actsOnWholePart: true },
        { ...moldPrep.line, actsOnWholePart: true },
        withPlies(cut, 'cut'),
        { ...layupStep.line, actsOnWholePart: true, formsPartFeatures: true },
        ...(wet ? [{ ...bag.line, actsOnWholePart: true }] : []),
        { ...ovenStep.line, actsOnWholePart: true },
        { ...bench.line, actsOnWholePart: true },
        ...(trimming ? [trimming] : []),
        ...(drilling ? [drilling] : []),
      ];
      const fabricComplete = !fabricLines.some(isGap);
      const fabricMaterialCost = plyCost + coreCost + resinCost;
      const fabricSteps = [
        toolClean,
        moldPrep,
        cut,
        layupStep,
        ...(wet ? [bag] : []),
        ovenStep,
        bench,
      ];
      routes.push({
        key: r.key,
        label: r.label,
        layupMaterial: `${material.name} + ${resin.name}`,
        stack,
        lines: fabricLines,
        material: {
          plyCostUsd: plyCost + resinCost,
          coreCostUsd: coreCost,
          costUsd: fabricMaterialCost,
          boughtAreaM2: r4(boughtArea / 1e6),
          plyMassKg: r4(plyMass + resinKg),
          costPerKgUsd:
            plyMass + resinKg > 0 ? fabricMaterialCost / (plyMass + resinKg) : null,
          runs: materialRuns,
        },
        partsPerLoad:
          (ovenStep.outcome as { loadParts?: number } | null)?.loadParts ?? null,
        totalUsd: fabricComplete
          ? r2(fabricMaterialCost + fabricLines.reduce((t, l) => t + l.totalCost, 0))
          : null,
        complete: fabricComplete,
        tooling: layupTool ? [layupTool] : [],
        warnings: [
          ...warnings,
          `Resin: ${r3(resinKg)} kg of ${resin.name} for ${r3(fibreKg)} kg of fabric at fibre volume fraction ${fabricVf}, ${r2(resinCost)} USD.`,
          ...fabricSteps.flatMap((x) => x.warnings),
        ],
      });
      continue;
    }
    const w = (name: string) => num(`weighting${r.weights}${name}`);
    const weights = {
      weight_flexibility: seed(
        w('MaterialFlexibility') ?? 0,
        `weighting${r.weights}MaterialFlexibility`,
      ),
      weight_cutout: seed(w('PlyCutout') ?? 0, `weighting${r.weights}PlyCutout`),
      weight_deformation: seed(
        w('PlyDeformation') ?? 0,
        `weighting${r.weights}PlyDeformation`,
      ),
      weight_aspect: seed(
        r.weights === 'HLU' ? 0 : (w('AngleVsAspect') ?? 0),
        r.weights === 'HLU'
          ? 'hand layup has no aspect weighting'
          : `weighting${r.weights}AngleVsAspect`,
      ),
    };
    const complexity = stack.plies.map((p) =>
      run(COMPOSITES_CALC.complexity, null, { ...plySeeds(p), ...weights }),
    );
    const badC = complexity.find((c) => 'reasons' in c);
    if (badC && 'reasons' in badC) {
      gaps.push({ key: r.key, label: r.label, reason: badC.reasons.join('; ') });
      continue;
    }
    const cx = complexity.map((c) => (c as { run: ReferenceCalcRun }).run.value!);

    const layup = step(
      r.process,
      r.machineClass,
      (m) => {
        const misfit = r.weights === 'HLU' ? fitsArea(m) : fitsTable(m);
        if (misfit) return fail(misfit);
        const per: Array<{ ply: CompositePly; sec: number; run: ReferenceCalcRun }> = [];
        const plans: PlyCourses[] = [];
        for (const [i, p] of stack.plies.entries()) {
          let pr: ReferenceCalcRun;
          if (r.weights === 'HLU') {
            const row = bandRow(layupTimes, 'Ply Layup Area (mm^2)', p.areaMm2);
            const laser =
              m.specs['has_laser_projection'] === true ||
              m.specs['has_laser_projection'] === 'true';
            const guide = laser ? 1 : (num('manualLayupGuideMultiplier') ?? 1);
            const hand = handPlyOf(p, cx[i] ?? 0, row, guide, laser, m.name);
            if ('reason' in hand) return fail(hand.reason);
            pr = hand.run;
          } else {
            const plan = depositionOf(r.weights as 'ATL' | 'AFP', m, p, cx[i] ?? 0);
            if ('reason' in plan) return fail(plan.reason);
            pr = plan.run;
            plans.push(plan.blank);
          }
          per.push({ ply: p, sec: pr.value ?? 0, run: pr });
        }
        const placement = per.reduce((s, x) => s + x.sec, 0);
        let coreSec = 0;
        let coreRun: ReferenceCalcRun | null = null;
        if (core && r.weights === 'HLU') {
          const c = run(COMPOSITES_CALC.core, m, {
            ...coreSeeds,
            core_splice_mm: {
              value: num('defaultCoreSpliceLength') ?? 0,
              source: 'Composites variable defaultCoreSpliceLength',
            },
            core_potted_holes: {
              value: num('defaultNumCorePottingRequired') ?? 0,
              source: 'Composites variable defaultNumCorePottingRequired',
            },
          });
          if ('reasons' in c) return fail(...c.reasons);
          coreSec = c.run.value!;
          coreRun = c.run;
        }
        const engine =
          r.weights === 'HLU'
            ? {
                ply_placement_s: perPlySeed(
                  placement,
                  `the plies laid by hand, each by its first-order layup time (${per.length} plies)`,
                  'Hand ply placement',
                  per,
                  'Ply Placement Time',
                ),
                core_placement_s: core
                  ? withSeedRef(
                      seed(coreSec, 'the core placed (Composites - Core placement)'),
                      runRef(COMPOSITES_CALC.core, coreRun),
                    )
                  : derivedSeed(0, 'no core', 'Core placement: no core', [
                      inputStep(
                        'Core',
                        null,
                        'none',
                        'the laminate rises over no core (the ply stack read from the laminate zones)',
                      ),
                      resultStep('Core Placement Time', 's', 0, 'no core to place'),
                    ]),
                ply_count: plyCountSeed,
              }
            : {
                ply_placement_s: perPlySeed(
                  placement,
                  `the plies laid, each along its own deposition path (${per.length} plies)`,
                  `${r.process} deposition path`,
                  per,
                  'Ply Placement Time',
                ),
              };
        const outcome = timed(
          r.weights === 'HLU' ? COMPOSITES_CALC.handLayup : COMPOSITES_CALC.autoLayup,
          m,
          engine,
        );
        return outcome.ok
          ? ({ ...outcome, perPly: per, coreSec, plans } as StepOutcome)
          : outcome;
      },
      r.weights === 'HLU'
        ? ['The clean room cell takes the tool']
        : ['Its table takes the tool', 'A band width for the material'],
    );

    const automated = r.weights !== 'HLU';
    const laid = automated
      ? laidMaterial((layup.outcome as { plans?: PlyCourses[] } | null)?.plans ?? null)
      : null;
    if (automated && laid && 'reasons' in laid) {
      gaps.push({ key: r.key, label: r.label, reason: laid.reasons.join('; ') });
      continue;
    }
    const routeMaterialCost =
      laid && 'cost' in laid
        ? laid
        : { cost: plyCost, mass: plyMass, bought: boughtArea, run: plyRuns[0] ?? null, note: null };
    const steps = automated
      ? [toolClean, moldPrep, layup, bag, cure, bench]
      : [toolClean, moldPrep, cut, layup, bag, cure, bench];
    const lines: ProcessLineCost[] = [
      { ...toolClean.line, actsOnWholePart: true },
      { ...moldPrep.line, actsOnWholePart: true },
      ...(automated ? [] : [withPlies(cut, 'cut')]),
      withPlies(layup, 'layup'),
      { ...bag.line, actsOnWholePart: true },
      { ...cure.line, actsOnWholePart: true },
      { ...bench.line, actsOnWholePart: true },
      ...(trimming ? [trimming] : []),
      ...(drilling ? [drilling] : []),
    ];
    const complete = !lines.some(isGap);
    const materialCost = routeMaterialCost.cost + coreCost;
    routes.push({
      key: r.key,
      label: r.label,
      layupMaterial: material.name,
      stack,
      lines,
      material: {
        plyCostUsd: routeMaterialCost.cost,
        coreCostUsd: coreCost,
        costUsd: materialCost,
        boughtAreaM2: r4(routeMaterialCost.bought / 1e6),
        plyMassKg: r4(routeMaterialCost.mass),
        costPerKgUsd: routeMaterialCost.mass > 0 ? materialCost / routeMaterialCost.mass : null,
        runs: {
          ...materialRuns,
          ...(routeMaterialCost.run ? { ply: routeMaterialCost.run } : {}),
        },
      },
      partsPerLoad: partsPerLoad != null ? r3(partsPerLoad) : null,
      totalUsd: complete
        ? r2(materialCost + lines.reduce((s, l) => s + l.totalCost, 0))
        : null,
      complete,
      tooling: layupTool ? [layupTool] : [],
      warnings: [
        ...warnings,
        ...(routeMaterialCost.note ? [routeMaterialCost.note] : []),
        ...steps.flatMap((s) => s.warnings),
        ...[...uncrewed].map(
          (c) =>
            `The ${c} machines give a labour rate but no number of operators: each is costed with one operator.`,
        ),
        ...(layupTool
          ? []
          : [
              'The layup tool is not costed: memory/Composites holds no tool cost or tool life.',
            ]),
      ],
    });
  }
  return { routes, gaps, missing: [] };
}

export function chooseCompositesRoute(
  routes: readonly CompositesRoute[],
  gaps: readonly CompositesRouteGap[],
  chosen: CompositesRouteKey | null,
): { route: CompositesRoute | null; note: string | null } {
  if (routes.length === 0) return { route: null, note: null };
  const money = (n: number) => `${n.toFixed(2)} USD`;
  const said = (r: CompositesRoute) =>
    r.complete
      ? `${r.label} ${money(r.totalUsd!)}`
      : `${r.label} incomplete (${r.lines
          .filter(isGap)
          .map((l) => l.process)
          .join(', ')})`;
  const others = (pick: CompositesRoute) =>
    [
      ...routes.filter((r) => r !== pick).map(said),
      ...gaps.map((g) => `${g.label} not a route for this part (${g.reason})`),
    ].join('; ');
  const user = chosen ? routes.find((r) => r.key === chosen) : undefined;
  if (user)
    return {
      route: user,
      note: `Composites: ${user.label} is set in the Cost Guide. ${others(user)}.`,
    };
  const complete = routes
    .filter((r) => r.complete)
    .sort((a, b) => a.totalUsd! - b.totalUsd!);
  const pick =
    complete[0] ??
    [...routes].sort(
      (a, b) => a.lines.filter(isGap).length - b.lines.filter(isGap).length,
    )[0]!;
  const why = complete[0]
    ? 'the cheapest complete layup route (material and process per part)'
    : 'no route is complete: the one with the fewest gaps';
  const own = pick.complete ? ` (${money(pick.totalUsd!)} per part)` : '';
  return {
    route: pick,
    note: `Composites: ${pick.label} is quoted${own}, ${why}.${others(pick) ? ` ${others(pick)}.` : ''}`,
  };
}
