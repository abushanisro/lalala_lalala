// A vacuum casting, priced on vacuum casting's own reference data and calculators. Pure.
//
// A few tens of plastic parts are cast in polyurethane resin in a silicone mould made around a printed master pattern, instead of molded in
// a steel mold. The reference export has no data for it: its published figures are staged by migration 1179 (every row with its source), its
// machines, time standards and catalogue rows by migration 1181 (every estimate marked as one), and its calculators by migration 1182.
//
//   Tooling, kept out of the piece cost and spread over the whole quantity (yearly quantity x years made, else the batch):
//     Master pattern    one for each cavity: printed by stereolithography on the reference's Rapid Prototyping machine, hand finished
//     Silicone moulds   the whole quantity over (the castings one mould gives x its cavities), rounded up
//   A casting, the piece cost:
//     Resin             the casting, its gate and cup, the mixing loss
//     Insert Placing    its inserts placed in the mould by hand (only when it has any)
//     Vacuum Casting    degas, mould preparation, mix and pour: a pour, shared by the mould's cavities
//     Oven Cure         the resin's time in the mould, shared by the cavities and by the moulds that cure together
//     Demould and Trim  the castings taken out, each trimmed and checked
//
// The cavities of a mould are the number, from one up to MAX_CAVITIES, that costs least a part WITH the tooling: every cavity more shares a
// pour among more castings and is one more master to print. Each step is costed on the cheapest capable machine of the location.
//
// Nothing is substituted: a figure that is not on file, a machine with no rate or a part the process cannot make is named in the reasons.
import {
  asksForV0, mouldsFor, publishedFigure, timeInMouldMin, VACUUM_CASTING_DOMAIN, VACUUM_CASTING_ESTIMATE_KEYS,
  type CastingResin, type MouldComplexity, type VacuumCastingReference,
} from './vacuum-casting-reference';
import { machineValue, type SandMachine } from '../../casting/sand/sand-machines';
import { seedsFor, type SeedProvider, type SeedProviders } from '../../casting/sand/sand-seeds';
import { selectAndCost, type CostedStep, type StepOutcome } from '../../casting/sand/sand-steps';
import { runReferenceCalculator, type CalcSeed, type ReferenceCalcRun, type ReferenceCalculatorDef } from '../../shared/calculators/reference-calculator';
import { batchSizeSeed, derivedSeed, inputStep, resultStep, runRef, seedStep, withSeedRef } from '../../shared/calculators/seed-refs';
import { loadTimeRow, type MoldInsert } from '../insert/insert-molding';

import type { ProcessLineCost, SourceRef } from '../../../dto/cost-breakdown.dto';
import type { CostContext } from '../../casting/casting-finishing';
import type { SandReference } from '../../casting/sand/sand-reference';
import type { DomainCalculatorSpec } from '../../shared/calculators/domain-calculator-spec';

export const VACUUM_CASTING_ROUTE_ID = 'im-vacuum-casting';
export const VACUUM_CASTING_PROCESS_GROUP = 'Plastic Molding';
export const VACUUM_CASTING_PROCESS_ROUTE = 'Vacuum Casting';

/** The HR Rates machine classes of the route (migration 1181), and the reference's stereolithography machines a master is printed on. */
export const VACUUM_CASTING_CLASS = {
  machine: 'vacuum_casting_machine', oven: 'vacuum_casting_oven', bench: 'vacuum_casting_bench', stereolithography: 'rapid_prototyping_resin_curing',
} as const;
export const VACUUM_CASTING_ROUTE_CLASSES: readonly string[] = Object.values(VACUUM_CASTING_CLASS);

const CALC = (name: string) => `Vacuum Casting - ${name}`;
export const VACUUM_CASTING_CALC = {
  master: CALC('Master pattern'), mould: CALC('Silicone mould'), resin: CALC('Resin'), casting: CALC('Casting'), oven: CALC('Oven cure'),
  demould: CALC('Demould and trim'), inserts: CALC('Insert placing'),
} as const;
/** The four operations of Plastic Molding -> Vacuum Casting, as the catalogue and the saved lines name them. */
export const VACUUM_CASTING_PROCESS = { casting: 'Vacuum Casting', oven: 'Oven Cure', demould: 'Demould and Trim', inserts: 'Insert Placing' } as const;

/** The stored Rapid Prototyping calculator a master pattern's print is timed by, and its domain (the reference its variables are read from). */
export const STEREOLITHOGRAPHY_CALC = 'Rapid Prototyping - Stereolithography';
const RAPID_PROTOTYPING_DOMAIN = 'rapid_prototyping';
const INSERT_REFERENCE_DOMAIN = 'assembly_molding';

/** The most cavities one silicone mould is tried with: beyond it a mould is no longer handled and poured by hand in one pot life. */
export const MAX_CAVITIES = 16;

const r2 = (n: number) => Math.round(n * 100) / 100;
const r3 = (n: number) => Math.round(n * 1000) / 1000;
const r4 = (n: number) => Math.round(n * 10000) / 10000;
const fail = (...reasons: string[]): StepOutcome => ({ ok: false, reasons });
const isGap = (l: ProcessLineCost) => l.physicsGap != null;
const num = (v: unknown): number | null => (v == null || v === '' || !Number.isFinite(Number(v)) ? null : Number(v));

/** The part as the route takes it: the plastic analysis' own measurements. */
export interface VacuumCastingPart {
  /** The bounding box's three sides, longest first (mm). */
  box: readonly [number, number, number];
  volumeMm3: number;
  surfaceAreaMm2: number;
  /** The nominal wall (mm); null when the analysis did not measure one. */
  wallMm: number | null;
  /** The thickest wall measured (mm); null when it was not. */
  maxWallMm: number | null;
  /** The features a steel mold would need a side action for; null when the analysis does not say. */
  undercuts: number | null;
}

/** The casting resin the part is cast in: its Raw Materials record, its data sheet's figures, and the plastic it stands in for. */
export interface VacuumCastingResin {
  id: string;
  name: string;
  densityKgM3: number | null;
  /** USD per kg at the location. */
  costPerKgUsd: number | null;
  /** Where that price is from, as its record states it ("List price: ...", "Estimate: ..."). */
  priceBasis: string | null;
  figures: CastingResin;
  /** Set when the part's own material is a thermoplastic this resin imitates: that plastic, and why this resin. */
  imitates: { material: string; basis: string } | null;
}

/** The region's list price of mould silicone, in USD, with the listing it was converted from. */
export interface SiliconePrice {
  usdPerKg: number;
  listPrice: number;
  currency: string;
  /** Units of `currency` to the US dollar the list price was converted at; 1 for a USD price. */
  perUsd: number;
  source: string;
}

/** What a master pattern is printed with: the Rapid Prototyping reference, its calculators and the location's stereolithography machines. */
export interface StereolithographyInputs {
  ref: SandReference;
  spec: DomainCalculatorSpec;
  calculators: Readonly<Record<string, ReferenceCalculatorDef>>;
}

export interface VacuumCastingScenario {
  batchSize: number;
  /** The whole quantity the moulds are counted for and the tooling is spread over. */
  quantity: number;
  /** Where that quantity is from: the yearly quantity times the years made, or the batch when no yearly quantity is given. */
  quantitySource: 'annual_volume' | 'batch';
  /** The casting's inserts (its BOM children, the Cost Guide's entry, or the CAD's candidates). */
  inserts: readonly MoldInsert[];
}

export interface VacuumCastingRouteInput {
  /** The staged 2026-VacuumCasting variables and lookup tables, as the location reads them. */
  ref: SandReference;
  reference: VacuumCastingReference;
  spec: DomainCalculatorSpec;
  calculators: Readonly<Record<string, ReferenceCalculatorDef>>;
  part: VacuumCastingPart;
  resin: VacuumCastingResin;
  silicone: SiliconePrice;
  machinesByClass: Readonly<Record<string, readonly SandMachine[]>>;
  /** The reference's manual insert load times (Assembly Molding); null when they are not staged. */
  insertRef: SandReference | null;
  /** Null when the Rapid Prototyping data a master is printed with is not there: the master then has no price, and the route says so. */
  stereolithography: StereolithographyInputs | null;
  scenario: VacuumCastingScenario;
  costContext: CostContext;
}

/** A tool of the route: an investment kept out of the piece cost and spread over the whole quantity. */
export interface VacuumCastingTool {
  key: 'master-pattern' | 'silicone-moulds';
  description: string;
  detail: string;
  costUsd: number | null;
  perPartUsd: number | null;
  amortizationParts: number;
  run: ReferenceCalcRun | null;
}

export interface VacuumCastingRoute {
  lines: ProcessLineCost[];
  material: { costUsd: number; massKg: number; partKg: number; run: ReferenceCalcRun };
  cavities: number;
  layout: { columns: number; rows: number };
  mould: { lengthMm: number; widthMm: number; heightMm: number; siliconeKg: number; costUsd: number };
  complexity: MouldComplexity;
  complexityReason: string;
  castingsPerMould: number;
  moulds: number;
  mouldsCuredTogether: number | null;
  quantity: number;
  quantitySource: VacuumCastingScenario['quantitySource'];
  timeInMouldMin: number;
  tooling: VacuumCastingTool[];
  /** The whole tooling, USD; null when a tool has no price. */
  toolingUsd: number | null;
  /** Material and process, a casting, USD; null while a step is not costed. */
  totalUsd: number | null;
  /** The piece cost with the tooling spread over the quantity, USD; null when either is not known. */
  costPerPartWithToolingUsd: number | null;
  complete: boolean;
  warnings: string[];
}

export type VacuumCastingResult = { ok: true; route: VacuumCastingRoute } | { ok: false; reasons: string[] };

/**
 * How hard the part is on a silicone mould, which decides how many castings one mould gives (the lookup table vcMouldLife): Complex with
 * three undercuts or more, or a resin that is hard on silicone (flame retardant, clear); Average with one or two undercuts, or when the
 * analysis does not say; Simple with none. Sharp inside corners and thin walls, which the table also names, are not assessed from the CAD.
 */
export function mouldComplexity(part: Pick<VacuumCastingPart, 'undercuts'>, resin: Pick<VacuumCastingResin, 'name' | 'figures'>): { complexity: MouldComplexity; reason: string } {
  const flameRetardant = asksForV0(resin.figures.flameRating);
  const clear = /\b(clear|transparent)\b/i.test(`${resin.name} ${resin.figures.imitates ?? ''}`);
  if (part.undercuts != null && part.undercuts >= 3) return { complexity: 'Complex', reason: `${part.undercuts} undercuts` };
  if (flameRetardant || clear) return { complexity: 'Complex', reason: `a ${flameRetardant ? 'flame retardant' : 'clear'} resin, which is hard on silicone` };
  if (part.undercuts == null) return { complexity: 'Average', reason: 'the analysis does not say whether the part has undercuts' };
  if (part.undercuts > 0) return { complexity: 'Average', reason: `${part.undercuts} undercut${part.undercuts === 1 ? '' : 's'}` };
  return { complexity: 'Simple', reason: 'no undercut' };
}

/**
 * The cavities of a mould laid in a grid, the masters' long side along the mould's: of the grids that hold them, the one whose block is
 * smallest (the least silicone), the squarer when two are equal. Null when no grid of them fits the longest mould a machine takes.
 */
export function cavityLayout(cavities: number, box: readonly [number, number, number], marginMm: number, maxMouldLengthMm: number): { columns: number; rows: number; lengthMm: number; widthMm: number; heightMm: number } | null {
  const [length, width, height] = box;
  const heightMm = height + 2 * marginMm;
  let best: { columns: number; rows: number; lengthMm: number; widthMm: number; heightMm: number } | null = null;
  for (let columns = 1; columns <= cavities; columns++) {
    const rows = Math.ceil(cavities / columns);
    const lengthMm = columns * length + (columns + 1) * marginMm;
    const widthMm = rows * width + (rows + 1) * marginMm;
    if (Math.max(lengthMm, widthMm, heightMm) > maxMouldLengthMm) continue;
    const better = !best || lengthMm * widthMm < best.lengthMm * best.widthMm - 1e-9
      || (Math.abs(lengthMm * widthMm - best.lengthMm * best.widthMm) <= 1e-9 && Math.max(lengthMm, widthMm) < Math.max(best.lengthMm, best.widthMm));
    if (better) best = { columns, rows, lengthMm, widthMm, heightMm };
  }
  return best;
}

/** The whole quantity a part is made in: the yearly quantity times the years it is made, or the batch when no yearly quantity is given. */
export function wholeQuantity(annualVolume: number | null | undefined, productionLifeYears: number | null | undefined, batchSize: number): Pick<VacuumCastingScenario, 'quantity' | 'quantitySource'> {
  if (annualVolume != null && annualVolume > 0) return { quantity: Math.max(1, Math.round(annualVolume * Math.max(productionLifeYears ?? 1, 1))), quantitySource: 'annual_volume' };
  return { quantity: Math.max(1, Math.round(batchSize)), quantitySource: 'batch' };
}

/** The part priced as a vacuum casting, or why it is not one. */
export function buildVacuumCastingRoute(input: VacuumCastingRouteInput): VacuumCastingResult {
  const { ref, reference, part, resin, scenario } = input;
  const figures = reference.figures;
  const no = (...reasons: string[]): VacuumCastingResult => ({ ok: false, reasons });

  // ── What must be there before anything is priced ───────────────────────────────────────────────────────────────────────────────────
  const [boxLength, boxWidth, boxHeight] = part.box;
  if (!(part.volumeMm3 > 0) || !(boxLength > 0) || !(boxWidth > 0) || !(boxHeight > 0)) return no("the part's volume and size: the part is measured by its analysis, which starts by itself");
  if (!(part.surfaceAreaMm2 > 0)) return no("the part's surface area: the part is measured by its analysis, which starts by itself");
  if (resin.densityKgM3 == null || !(resin.densityKgM3 > 0)) return no(`${resin.name}: its cured density`);
  if (resin.costPerKgUsd == null || !(resin.costPerKgUsd > 0)) return no(`${resin.name}: its price per kg`);
  const inMould = timeInMouldMin(resin.figures, part.wallMm, figures.thinWallMm.value);
  if (inMould == null) return no(`${resin.name}: its time in the mould (its data sheet's demoulding time)`);
  const absent = VACUUM_CASTING_ESTIMATE_KEYS.filter((name) => ref.number(name) == null);
  if (absent.length) return no(`vacuum casting's time standards are not staged (migration 1181): ${absent.join(', ')}`);
  const margin = ref.number('vcMouldMarginMm')!;

  // ── What the process cannot make ───────────────────────────────────────────────────────────────────────────────────────────────────
  if (part.wallMm != null && part.wallMm < figures.minWallMm.value) {
    return no(`the ${r2(part.wallMm)} mm wall is thinner than the ${figures.minWallMm.value} mm a vacuum casting fills (${figures.minWallMm.source})`);
  }
  const thickest = part.maxWallMm ?? part.wallMm;
  if (thickest != null && resin.figures.maxCastingThicknessMm != null && thickest > resin.figures.maxCastingThicknessMm) {
    return no(`the ${r2(thickest)} mm wall is thicker than the ${resin.figures.maxCastingThicknessMm} mm ${resin.name} is cast in (its data sheet's largest casting thickness)`);
  }
  if (!cavityLayout(1, part.box, margin, figures.maxMouldLengthMm.value)) {
    return no(`the ${r2(boxLength)} x ${r2(boxWidth)} x ${r2(boxHeight)} mm part with ${margin} mm of silicone around it is longer than the ${figures.maxMouldLengthMm.value} mm mould a vacuum casting machine takes (${figures.maxMouldLengthMm.source})`);
  }

  // ── Seeding: every input from its declared source; the key before a " (" note is the value's name ──────────────────────────────────
  const named = (values: Readonly<Record<string, CalcSeed | undefined>>): SeedProvider => (key) => values[key.split(' (')[0]!.trim()] ?? values[key] ?? null;
  const variableRef = (name: string): SourceRef => ({ kind: 'variable', domain: VACUUM_CASTING_DOMAIN, name });
  const variableSeed = (name: string): CalcSeed | null => {
    const value = ref.number(name);
    if (value == null) return null;
    // Where the figure is from is said with it: the published source, or that it is an estimate no source publishes.
    const published = publishedFigure(reference, name);
    const basis = published ? `. ${published.source}` : (VACUUM_CASTING_ESTIMATE_KEYS as readonly string[]).includes(name) ? ': an estimate, no source publishes it' : '';
    const unit = ref.unit(name);
    return { value, source: `Vacuum casting variable ${name}${unit ? ` (${unit})` : ''}${basis}`, ref: variableRef(name) };
  };
  const cad: Record<string, CalcSeed | undefined> = {
    part_volume: { value: part.volumeMm3, source: "CAD: the solid's volume (mm³)", ref: { kind: 'cad', evidence: 'part_volume' } },
    part_surface: { value: part.surfaceAreaMm2, source: "CAD: the part's whole surface (mm²)", ref: { kind: 'cad', evidence: 'part_surface' } },
    part_length: { value: boxLength, source: "CAD: the bounding box's longest side (mm)", ref: { kind: 'cad', evidence: 'part_volume' } },
    part_width: { value: boxWidth, source: "CAD: the bounding box's middle side (mm)", ref: { kind: 'cad', evidence: 'part_volume' } },
    part_height: { value: boxHeight, source: "CAD: the bounding box's shortest side (mm), the mould's opening direction", ref: { kind: 'cad', evidence: 'part_volume' } },
  };
  const materialProvider: SeedProvider = (column) => {
    const value = column === 'density_kg_m3' ? resin.densityKgM3 : column === 'cost' ? resin.costPerKgUsd : null;
    return value == null ? null : {
      value, source: `${resin.name}: ${column === 'cost' ? `price (USD/kg)${resin.priceBasis ? `. ${resin.priceBasis}` : ''}` : 'cured density (kg/m³)'}`,
      ref: { kind: 'material', materialId: resin.id, materialName: resin.name, column },
    };
  };
  const machineRef = (m: SandMachine, column: string): SourceRef => ({ kind: 'machine', machineId: m.id, machineName: m.name, machineClass: m.machineClass, location: m.location, column });
  type Run = { run: ReferenceCalcRun } | { reasons: string[] };
  const runOn = (
    spec: DomainCalculatorSpec, calculators: Readonly<Record<string, ReferenceCalculatorDef>>, calculator: string, providers: SeedProviders,
  ): Run => {
    const calc = spec.calculators.find((c) => c.name === calculator);
    if (!calc) return { reasons: [`${calculator} is not in the calculator spec`] };
    const { seeds, missing } = seedsFor(calc, providers);
    if (missing.length) return { reasons: missing.map((m) => `${calculator}: ${m}`) };
    const result = runReferenceCalculator(calculators, calculator, seeds, calc.output ?? 'Cycle Time');
    return result.value == null ? { reasons: result.missing } : { run: result };
  };
  const run = (calculator: string, engine: Record<string, CalcSeed | undefined>): Run => runOn(input.spec, input.calculators, calculator, {
    variable: (name) => variableSeed(name), cad: named(cad), engine: named(engine), material: materialProvider,
    scenario: named({ batch_size: batchSizeSeed(scenario.batchSize) }),
  });
  const step = (process: string, machineClass: string, evaluate: (m: SandMachine) => StepOutcome, criteria: string[]): CostedStep => selectAndCost({
    process, machineClass, machines: input.machinesByClass[machineClass] ?? [], evaluate, criteria,
    batchSize: scenario.batchSize, costContext: input.costContext, ref, partName: 'casting',
    processGroup: VACUUM_CASTING_PROCESS_GROUP, processRoute: VACUUM_CASTING_PROCESS_ROUTE,
  });
  const timed = (calculator: string, engine: Record<string, CalcSeed | undefined>): StepOutcome => {
    const r = run(calculator, engine);
    return 'run' in r ? { ok: true, sec: r.run.value!, run: r.run, energyCostUsd: 0, notes: [] } : fail(...r.reasons);
  };

  // ── The bench: a mould is made and a master finished at its rate with its operator ─────────────────────────────────────────────────
  const crewed = (m: SandMachine) => (m.machineRatePerHr ?? 0) + (m.labourRatePerHr ?? 0) * (m.operators ?? 0);
  const bench = [...(input.machinesByClass[VACUUM_CASTING_CLASS.bench] ?? [])].filter((m) => m.machineRatePerHr != null).sort((a, b) => crewed(a) - crewed(b) || a.name.localeCompare(b.name))[0];
  if (!bench) return no(`HR Rates has no vacuum casting bench with a rate for this location (machine class ${VACUUM_CASTING_CLASS.bench}, migration 1181)`);
  const benchSeed = derivedSeed(r4(crewed(bench)), `${bench.name}: its hour rate with its operator`, 'Bench rate', [
    inputStep('Machine rate', 'USD/hr', bench.machineRatePerHr!, `${bench.name}: machine hour rate`, machineRef(bench, 'mhr_usd_per_hour')),
    inputStep('Labour rate', 'USD/hr', bench.labourRatePerHr ?? 0, `${bench.name}: its operator's hour rate`, machineRef(bench, 'usd_labor_rate_per_hr')),
    inputStep('Operators', null, bench.operators ?? 0, `${bench.name}: operators`, machineRef(bench, 'operators')),
    resultStep('Bench Rate', 'USD/hr', r4(crewed(bench)), '{Machine rate} + {Labour rate} * {Operators}'),
  ]);

  // ── The resin a casting takes: the same whatever the mould ─────────────────────────────────────────────────────────────────────────
  const resinRun = run(VACUUM_CASTING_CALC.resin, {});
  if ('reasons' in resinRun) return no(...resinRun.reasons);
  const resinKg = resinRun.run.outputs['Resin Mass'] ?? 0;
  const partKg = resinRun.run.outputs['Part Mass'] ?? 0;
  if (resinKg > figures.maxCastingKg.value) {
    return no(`a casting takes ${r3(resinKg)} kg of resin, more than the ${figures.maxCastingKg.value} kg a vacuum casting machine pours (${figures.maxCastingKg.source})`);
  }

  // ── The mould's life: how hard the part and the resin are on silicone ──────────────────────────────────────────────────────────────
  const { complexity, reason: complexityReason } = mouldComplexity(part, resin);
  const life = reference.mouldLife[complexity];
  const lifeSeed: CalcSeed = {
    value: life.castings, source: `vcMouldLife (${complexity}: ${complexityReason}): Castings Per Mould. ${life.source}`, lookup: true,
    match: { table: 'vcMouldLife', row: { Complexity: complexity } },
    ref: { kind: 'lookup', domain: VACUUM_CASTING_DOMAIN, table: 'vcMouldLife', column: 'Castings Per Mould', row: { Complexity: complexity } },
  };
  const quantitySeed: CalcSeed = scenario.quantitySource === 'annual_volume'
    ? { value: scenario.quantity, source: 'the yearly quantity x the years the part is made', ref: { kind: 'costingInput', field: 'annualVolume' } }
    : batchSizeSeed(scenario.quantity, 'the batch: no yearly quantity is given, so it is the whole quantity');

  // ── The silicone's price: the region's list price, in USD ──────────────────────────────────────────────────────────────────────────
  const silicone = input.silicone;
  const siliconeSeed = silicone.currency === 'USD'
    ? { value: silicone.usdPerKg, source: `Vacuum casting variable vcSiliconePricePerKg (USD/kg). ${silicone.source}`, ref: variableRef('vcSiliconePricePerKg') }
    : derivedSeed(r4(silicone.usdPerKg), `${silicone.listPrice} ${silicone.currency}/kg at ${silicone.perUsd} ${silicone.currency} to the US dollar. ${silicone.source}`, 'Silicone price in USD', [
      inputStep('List price', `${silicone.currency}/kg`, silicone.listPrice, `Vacuum casting variable vcSiliconePricePerKg. ${silicone.source}`, variableRef('vcSiliconePricePerKg')),
      inputStep('Exchange rate', `${silicone.currency}/USD`, silicone.perUsd, 'the active exchange rate'),
      resultStep('Silicone Price', 'USD/kg', r4(silicone.usdPerKg), '{List price} / {Exchange rate}'),
    ]);

  // ── A master pattern's print: the stored stereolithography calculator on the cheapest machine whose bed takes the part ─────────────
  const sla = input.stereolithography;
  interface MasterPrint { machine: SandMachine; build: ReferenceCalcRun; laser: number; density: CalcSeed; cost: CalcSeed }
  const master = ((): MasterPrint | { reason: string } => {
    if (!sla) return { reason: 'the Rapid Prototyping reference data and calculators a master is printed with are not in the database' };
    const machines = input.machinesByClass[VACUUM_CASTING_CLASS.stereolithography] ?? [];
    const rpVariable = (name: string): CalcSeed | null => {
      const value = sla.ref.number(name);
      return value == null ? null : { value, source: `Rapid Prototyping variable ${name}`, ref: { kind: 'variable', domain: RAPID_PROTOTYPING_DOMAIN, name } };
    };
    const density = rpVariable('slaDefaultMaterialDensity');
    const cost = rpVariable('slaDefaultMaterialCost');
    if (!density || !cost) return { reason: "the Rapid Prototyping default stereolithography resin's price and density (slaDefaultMaterialCost, slaDefaultMaterialDensity)" };
    const reasons: string[] = [];
    const priced = machines.flatMap((m) => {
      if (m.machineRatePerHr == null) { reasons.push(`${m.name}: no machine hour rate on file`); return []; }
      const [bedLength, bedWidth, bedHeight] = [machineValue(m, 'bed_length_mm') ?? 0, machineValue(m, 'bed_width_mm') ?? 0, machineValue(m, 'bed_height_mm') ?? 0];
      // Printed flat: the part's shortest side up, its two longer sides on the bed either way round.
      const fits = boxHeight <= bedHeight && ((boxLength <= bedLength && boxWidth <= bedWidth) || (boxLength <= bedWidth && boxWidth <= bedLength));
      if (!fits) { reasons.push(`${m.name}: its ${bedLength} x ${bedWidth} x ${bedHeight} mm bed does not take the part`); return []; }
      const build = runOn(sla.spec, sla.calculators, STEREOLITHOGRAPHY_CALC, {
        variable: (name) => rpVariable(name),
        machine: (key) => { const value = machineValue(m, key); return value == null ? null : { value, source: `machine ${m.name}: ${key}`, ref: machineRef(m, key) }; },
        cad: named({ build_height: cad.part_height, part_volume: cad.part_volume }),
        engine: named({
          support_volume_mm3: derivedSeed(0, 'supports are not measured for a molded part: none are counted', 'Support volume', [
            inputStep('Supports', null, 'not measured', 'the plastic analysis measures no overhang, so the print\'s supports are not in the master\'s price'),
            resultStep('Support Volume', 'mm³', 0, 'none counted'),
          ]),
          parts_per_build: derivedSeed(1, 'one master a build', 'Parts per build', [
            inputStep('Masters printed together', null, 1, 'each master is priced as its own build'), resultStep('Parts per Build', null, 1, 'one'),
          ]),
        }),
      });
      if ('reasons' in build) { reasons.push(`${m.name}: ${build.reasons.join('; ')}`); return []; }
      const laser = machineValue(m, 'laser_cost_per_hour_usd_per_hr') ?? 0;
      return [{ m, build: build.run, laser, perHour: m.machineRatePerHr + laser }];
    });
    if (priced.length === 0) return { reason: reasons.length ? `no stereolithography machine prints the master (${reasons.join('; ')})` : `HR Rates has no stereolithography machine for this location (machine class ${VACUUM_CASTING_CLASS.stereolithography})` };
    const best = priced.sort((a, b) => a.build.value! * a.perHour - b.build.value! * b.perHour || a.m.name.localeCompare(b.m.name))[0]!;
    return { machine: best.m, build: best.build, laser: best.laser, density, cost };
  })();

  // ── One number of cavities, priced whole ───────────────────────────────────────────────────────────────────────────────────────────
  const inserts = scenario.inserts.filter((i) => i.perPart > 0);
  const priceAt = (cavities: number): VacuumCastingRoute | { reasons: string[] } | null => {
    const layout = cavityLayout(cavities, part.box, margin, figures.maxMouldLengthMm.value);
    if (!layout || cavities * resinKg > figures.maxCastingKg.value) return null;
    const moulds = mouldsFor(scenario.quantity, life.castings, cavities);
    const cavitiesSeed = derivedSeed(cavities, `${cavities} cavit${cavities === 1 ? 'y' : 'ies'} a mould: the number that costs least a part with the tooling`, 'Cavities of a mould', [
      seedStep('Whole quantity', null, quantitySeed), seedStep('Castings a mould gives', null, lifeSeed),
      inputStep('Cavities tried', null, `1 to ${MAX_CAVITIES}`, 'every number whose mould fits the machine and whose pour is within what it pours'),
      resultStep('Cavities', null, cavities, 'the number whose casting costs least with the master patterns and the moulds spread over the whole quantity'),
    ]);
    const gridSeed = (value: number, label: string): CalcSeed => derivedSeed(value, `${layout.columns} x ${layout.rows} cavities: the grid whose block of silicone is smallest`, label, [
      seedStep('Cavities', null, cavitiesSeed), seedStep('Part length', 'mm', cad.part_length!), seedStep('Part width', 'mm', cad.part_width!),
      seedStep('Margin', 'mm', variableSeed('vcMouldMarginMm')!),
      resultStep(label, null, value, 'the grid of the cavities with the smallest footprint that fits the longest mould the machine takes'),
    ]);
    const warnings: string[] = [];

    // The silicone mould.
    const mouldRun = run(VACUUM_CASTING_CALC.mould, {
      cavities: cavitiesSeed, cavity_columns: gridSeed(layout.columns, 'Cavity Columns'), cavity_rows: gridSeed(layout.rows, 'Cavity Rows'),
      silicone_price_usd: siliconeSeed, bench_rate: benchSeed,
    });
    if ('reasons' in mouldRun) return { reasons: mouldRun.reasons };
    const mould = {
      lengthMm: r2(mouldRun.run.outputs['Mould Length'] ?? layout.lengthMm), widthMm: r2(mouldRun.run.outputs['Mould Width'] ?? layout.widthMm),
      heightMm: r2(mouldRun.run.outputs['Mould Height'] ?? layout.heightMm), siliconeKg: r3(mouldRun.run.outputs['Silicone Mass'] ?? 0), costUsd: r2(mouldRun.run.value!),
    };
    const mouldVolumeMm3 = mouldRun.run.outputs['Mould Volume'] ?? layout.lengthMm * layout.widthMm * layout.heightMm;
    const mouldsSeed = derivedSeed(moulds, `${moulds} mould${moulds === 1 ? '' : 's'}: the whole quantity over (the castings a mould gives x its cavities), rounded up`, 'Moulds of the job', [
      seedStep('Whole quantity', null, quantitySeed), seedStep('Castings a mould gives', null, lifeSeed), seedStep('Cavities', null, cavitiesSeed),
      resultStep('Moulds', null, moulds, 'ceil({Whole quantity} / ({Castings a mould gives} * {Cavities}))'),
    ]);

    // The master patterns: one for each cavity.
    const masterRun = 'machine' in master ? run(VACUUM_CASTING_CALC.master, {
      sla_build_time_s: withSeedRef({ value: r2(master.build.value!), source: `${STEREOLITHOGRAPHY_CALC} on ${master.machine.name}: ${r2(master.build.value! / 3600)} h` }, runRef(`${STEREOLITHOGRAPHY_CALC} on ${master.machine.name}`, master.build)),
      sla_machine_rate: { value: master.machine.machineRatePerHr!, source: `${master.machine.name}: machine hour rate`, ref: machineRef(master.machine, 'mhr_usd_per_hour') },
      sla_laser_rate: { value: master.laser, source: `${master.machine.name}: laser cost per hour`, ref: machineRef(master.machine, 'laser_cost_per_hour_usd_per_hr') },
      sla_resin_density: master.density, sla_resin_cost: master.cost, bench_rate: benchSeed,
      masters: derivedSeed(cavities, `${cavities}: one master for each cavity`, 'Masters', [seedStep('Cavities', null, cavitiesSeed), resultStep('Masters', null, cavities, '{Cavities}')]),
    }) : null;
    const masterUsd = masterRun && 'run' in masterRun ? r2(masterRun.run.value!) : null;
    const masterWhy = 'reason' in master ? master.reason : masterRun && 'reasons' in masterRun ? masterRun.reasons.join('; ') : null;
    if (masterWhy) warnings.push(`The master pattern is not priced: ${masterWhy}. The tooling and the cost a part with it are not known.`);

    // The casting's steps.
    const steps: CostedStep[] = [];
    if (inserts.length > 0) {
      const insertRef = input.insertRef;
      const rows = inserts.map((insert) => ({ insert, row: insertRef ? loadTimeRow(insertRef, 'Manual', insert.massKg) : null }));
      const handling = insertRef?.number('handlingMultiplier') ?? null;
      const insertion = insertRef?.number('insertionMultiplier') ?? null;
      steps.push(step(VACUUM_CASTING_PROCESS.inserts, VACUUM_CASTING_CLASS.bench, () => {
        const unread = rows.find((x) => !x.row);
        if (!insertRef || unread || handling == null || insertion == null) {
          return fail(!insertRef ? 'the reference\'s insert load times (Assembly Molding, source version 2026-AssyMolding) are not staged'
            : unread ? `componentLoadTime has no Manual row for ${unread.insert.name} at ${String(unread.insert.massKg)} kg`
              : 'the Assembly Molding variables handlingMultiplier and insertionMultiplier');
        }
        const loadSec = rows.reduce((s, { insert, row }) => s + insert.perPart * (num(row?.['Load Time (s)']) ?? 0), 0);
        const first = rows[0]!.row!;
        const weightOf = ({ insert, row }: (typeof rows)[number]) => (insert.massKg != null ? `${String(insert.massKg)} kg` : `no weight given, so the lightest band (up to ${String(num(row?.['Weight (kg)']))} kg)`);
        return timed(VACUUM_CASTING_CALC.inserts, {
          load_time_s: {
            value: loadSec, lookup: true,
            source: `componentLoadTime (Manual): ${rows.map((x) => `${x.insert.perPart} x ${x.insert.name} at ${weightOf(x)}, ${String(x.row?.['Load Time (s)'])} s`).join('; ')}`,
            ref: { kind: 'lookup', domain: INSERT_REFERENCE_DOMAIN, table: 'componentLoadTime', column: 'Load Time (s)', row: { 'Load Method': 'Manual', 'Weight (kg)': num(first['Weight (kg)'])! } },
          },
          handling_multiplier: { value: handling, source: 'Assembly Molding variable handlingMultiplier', ref: { kind: 'variable', domain: INSERT_REFERENCE_DOMAIN, name: 'handlingMultiplier' } },
          insertion_multiplier: { value: insertion, source: 'Assembly Molding variable insertionMultiplier', ref: { kind: 'variable', domain: INSERT_REFERENCE_DOMAIN, name: 'insertionMultiplier' } },
        });
      }, ['Any bench: the inserts are placed in the mould by hand']));
    }

    const potLife = resin.figures.potLifeMin;
    steps.push(step(VACUUM_CASTING_PROCESS.casting, VACUUM_CASTING_CLASS.machine, () => {
      const open = (ref.number('vcMixMin') ?? 0) + (ref.number('vcPourMin') ?? 0);
      if (potLife != null && open > potLife) return fail(`mixing and pouring take ${r2(open)} min, longer than ${resin.name}'s pot life of ${potLife} min`);
      return timed(VACUUM_CASTING_CALC.casting, { cavities: cavitiesSeed });
    }, [
      `The mould (${mould.lengthMm} x ${mould.widthMm} x ${mould.heightMm} mm) is within the ${figures.maxMouldLengthMm.value} mm a machine takes`,
      `The pour (${r3(cavities * resinKg)} kg) is within the ${figures.maxCastingKg.value} kg a machine pours`,
      'The resin is mixed and poured within its pot life',
    ]));

    const wallSource = part.wallMm == null ? 'the wall is not measured, so the time for a wall at the limit or over'
      : part.wallMm < figures.thinWallMm.value && resin.figures.demouldThinWallMin != null ? `a ${r2(part.wallMm)} mm wall, under the ${figures.thinWallMm.value} mm limit: the resin's longer time`
        : `a ${r2(part.wallMm)} mm wall`;
    const inMouldSeed = derivedSeed(inMould, `${resin.name}: ${inMould} min in the mould at ${figures.mouldTempC.value} °C (${wallSource})`, 'Time in the mould', [
      ...(part.wallMm != null ? [inputStep('Wall', 'mm', r2(part.wallMm), "CAD: the part's nominal wall", { kind: 'cad', evidence: 'wall_thickness' })] : []),
      seedStep('Thin wall limit', 'mm', variableSeed('vcThinWallMm') ?? { value: figures.thinWallMm.value, source: figures.thinWallMm.source }),
      inputStep('Time in the mould', 'min', resin.figures.demouldMin ?? inMould, `${resin.name}: its data sheet's demoulding time`, { kind: 'material', materialId: resin.id, materialName: resin.name, column: 'cure_time_min' }),
      ...(resin.figures.demouldThinWallMin != null ? [inputStep('Time in the mould, thin wall', 'min', resin.figures.demouldThinWallMin, `${resin.name}: its data sheet's demoulding time for a wall under the limit`)] : []),
      resultStep('Time in Mould', 'min', inMould, 'the longer time when the wall is under the limit and the data sheet gives one, else the time'),
    ]);
    const oven = step(VACUUM_CASTING_PROCESS.oven, VACUUM_CASTING_CLASS.oven, (m) => {
      const chamber = machineValue(m, 'chamber_litres');
      const fill = ref.number('vcOvenFillFraction')!;
      if (chamber == null || !(chamber > 0)) return fail('its chamber size is not on file (specs chamber_litres)');
      const fit = Math.floor((chamber * fill * 1e6) / mouldVolumeMm3);
      if (fit < 1) return fail(`the ${r2(mouldVolumeMm3 / 1e6)} L mould does not fit the ${r2(chamber * fill)} L of its ${chamber} L chamber that moulds can take`);
      const together = Math.min(moulds, fit);
      const out = timed(VACUUM_CASTING_CALC.oven, {
        time_in_mould_min: inMouldSeed, cavities: cavitiesSeed,
        moulds_cured_together: derivedSeed(together, `${together}: the job's ${moulds} mould${moulds === 1 ? '' : 's'}, as many as the chamber takes (${fit})`, 'Moulds cured together', [
          inputStep('Chamber', 'L', chamber, `${m.name}: its chamber`, machineRef(m, 'chamber_litres')),
          seedStep('Share moulds can take', null, variableSeed('vcOvenFillFraction')!),
          inputStep('Mould', 'L', r3(mouldVolumeMm3 / 1e6), `${VACUUM_CASTING_CALC.mould}: Mould Volume`, runRef(VACUUM_CASTING_CALC.mould, mouldRun.run)),
          seedStep('Moulds of the job', null, mouldsSeed),
          resultStep('Moulds Cured Together', null, together, 'min({Moulds of the job}, floor({Chamber} * {Share moulds can take} / {Mould}))'),
        ]),
      });
      return out.ok ? { ...out, together } as StepOutcome : out;
    }, ['Its chamber takes the mould']);
    steps.push(oven);
    const curedTogether = (oven.outcome as { together?: number } | null)?.together ?? null;

    steps.push(step(VACUUM_CASTING_PROCESS.demould, VACUUM_CASTING_CLASS.bench, () => timed(VACUUM_CASTING_CALC.demould, { cavities: cavitiesSeed }), ['Any bench']));

    const lines: ProcessLineCost[] = steps.map((s) => (s.line.process === VACUUM_CASTING_PROCESS.casting ? { ...s.line, formsPartFeatures: true } : { ...s.line, actsOnWholePart: true }));
    const complete = !lines.some(isGap);
    const materialCost = resinRun.run.value!;
    const totalUsd = complete ? r2(materialCost + lines.reduce((s, l) => s + l.totalCost, 0)) : null;

    // The tooling: the masters and the moulds, spread over the whole quantity.
    const perPart = (cost: number | null) => (cost == null ? null : r4(cost / scenario.quantity));
    const mouldsUsd = r2(mould.costUsd * moulds);
    const one = masterRun && 'run' in masterRun ? masterRun.run.outputs : null;
    const tooling: VacuumCastingTool[] = [
      {
        key: 'master-pattern', description: `Master pattern${cavities === 1 ? '' : `s (${cavities})`}`, costUsd: masterUsd, perPartUsd: perPart(masterUsd),
        amortizationParts: scenario.quantity, run: masterRun && 'run' in masterRun ? masterRun.run : null,
        detail: one && 'machine' in master
          ? `${cavities} x ${r2(one['One Master'] ?? 0)} USD: printed by stereolithography on ${master.machine.name} in ${r2(master.build.value! / 3600)} h (${r2(one['Build Cost'] ?? 0)} USD), `
            + `print resin ${r2(one['Resin Cost'] ?? 0)} USD, hand finished in ${Math.round(one['Finishing Time'] ?? 0)} min (${r2(one['Finishing Cost'] ?? 0)} USD). The print's supports are not measured and not in the price.`
          : `Not priced: ${masterWhy ?? 'the master pattern could not be priced'}.`,
      },
      {
        key: 'silicone-moulds', description: `Silicone mould${moulds === 1 ? '' : 's'} (${moulds}, ${cavities} cavit${cavities === 1 ? 'y' : 'ies'} each)`, costUsd: mouldsUsd, perPartUsd: perPart(mouldsUsd),
        amortizationParts: scenario.quantity, run: mouldRun.run,
        detail: `${moulds} x ${mould.costUsd} USD: ${mould.lengthMm} x ${mould.widthMm} x ${mould.heightMm} mm, ${mould.siliconeKg} kg of silicone at ${r2(silicone.usdPerKg)} USD/kg `
          + `(${r2(mouldRun.run.outputs['Silicone Cost'] ?? 0)} USD) and ${r2(mouldRun.run.outputs['Labour Cost'] ?? 0)} USD at the bench. One mould gives ${life.castings} castings a cavity `
          + `(${complexity}: ${complexityReason}); ${scenario.quantity} over ${life.castings} x ${cavities}, rounded up.`,
      },
    ];
    const toolingUsd = masterUsd == null ? null : r2(masterUsd + mouldsUsd);
    return {
      lines, material: { costUsd: materialCost, massKg: r4(resinKg), partKg: r4(partKg), run: resinRun.run },
      cavities, layout: { columns: layout.columns, rows: layout.rows }, mould, complexity, complexityReason, castingsPerMould: life.castings, moulds,
      mouldsCuredTogether: curedTogether, quantity: scenario.quantity, quantitySource: scenario.quantitySource, timeInMouldMin: inMould, tooling, toolingUsd,
      totalUsd, costPerPartWithToolingUsd: totalUsd != null && toolingUsd != null ? r4(totalUsd + toolingUsd / scenario.quantity) : null,
      complete, warnings: [...warnings, ...steps.flatMap((s) => s.warnings)],
    };
  };

  // ── The cavities: the number that costs least a part with the tooling ──────────────────────────────────────────────────────────────
  const single = priceAt(1);
  if (!single || 'reasons' in single) return no(...(single?.reasons ?? [`${VACUUM_CASTING_CALC.mould}: the mould could not be sized`]));
  // With no price for the master, or a step not costed, more cavities cannot be compared: one cavity is priced, and what is missing is said.
  if (single.costPerPartWithToolingUsd == null) return { ok: true, route: single };
  let best = single;
  for (let cavities = 2; cavities <= Math.min(MAX_CAVITIES, scenario.quantity); cavities++) {
    const tried = priceAt(cavities);
    if (!tried || 'reasons' in tried) break; // the mould outgrew the machine, or the pour what it pours: no larger one fits either
    if (tried.costPerPartWithToolingUsd != null && tried.costPerPartWithToolingUsd < best.costPerPartWithToolingUsd! - 1e-9) best = tried;
  }
  return { ok: true, route: best };
}
