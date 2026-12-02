// Vacuum casting's data as a database holds it after migrations 1179 and 1181, for the route tests: the staged rows are read from the two
// migrations themselves (their lists are JSON between $json$ marks), so data and code cannot drift apart. The machines are built with the
// figures the migration's header states, at the exchange rate the stand-in databases hold. The Rapid Prototyping and Assembly Molding data a
// master pattern and an insert are timed by are the real memory/ folders, as their own tests read them.
import { readdirSync, readFileSync } from 'fs';
import { join } from 'path';

import { sandMachineFromRow, type SandMachine } from '../../../../../../modules/bom-items/costing/casting/sand/sand-machines';
import { resolveSandReference, type SandReference, type StagedLookup } from '../../../../../../modules/bom-items/costing/casting/sand/sand-reference';
import { rowsForRegion } from '../../../../../../modules/bom-items/costing/casting/sand/sand-reference.service';
import { loadRapidPrototypingCalculatorSpec, rapidPrototypingCalculatorsByName } from '../../../../../../modules/bom-items/costing/additive/calculators/rapid-prototyping-calculator-spec';
import { RAPID_PROTOTYPING_CLASS } from '../../../../../../modules/bom-items/costing/additive/additive-domain';
import {
  loadVacuumCastingCalculatorSpec, vacuumCastingCalculatorsByName,
} from '../../../../../../modules/bom-items/costing/plastic-molding/vacuum-casting/calculators/vacuum-casting-calculator-spec';
import {
  parseCastingResin, resolveVacuumCastingReference, type ReferenceRow, type VacuumCastingReference, type VacuumCastingRegion,
} from '../../../../../../modules/bom-items/costing/plastic-molding/vacuum-casting/vacuum-casting-reference';
import {
  VACUUM_CASTING_CLASS, type SiliconePrice, type StereolithographyInputs, type VacuumCastingPart, type VacuumCastingResin, type VacuumCastingRouteInput,
} from '../../../../../../modules/bom-items/costing/plastic-molding/vacuum-casting/vacuum-casting-route';
import { allRapidPrototypingMachines, realRapidPrototypingReference } from '../../additive/rapid-prototyping-test-data';

import type { MoldInsert } from '../../../../../../modules/bom-items/costing/plastic-molding/insert/insert-molding';

const MIGRATIONS = join(__dirname, '../../../../../../../migrations');
export const REFERENCE_SQL = readFileSync(join(MIGRATIONS, '1179_vacuum_casting_reference_data.sql'), 'utf8');
export const MACHINES_SQL = readFileSync(join(MIGRATIONS, '1181_vacuum_casting_machines_and_standards.sql'), 'utf8');
/** The USD -> INR rate the stand-in databases hold (exchange_rates, 2026-11-16): what the migrations convert a rupee price at. */
export const INR_PER_USD = 93.93;

const listsOf = (sql: string) => [...sql.matchAll(/\$json\$(\[[\s\S]*?\])\$json\$/g)].map((match) => JSON.parse(match[1]!) as unknown[]);
interface StagedFigure { region: string; key: string; value: string; unit: string; notes: string; source: string; url: string }
interface StagedTable { key: string; rows: Record<string, string | number>[] }
interface StagedResin {
  name: string; product: string; imitates: string; density: number; demould: number; demouldThin: number | null; potLife: number;
  maxThickness: number | null; flame: string | null; source: string; url: string;
}
export interface StagedEstimate { key: string; value: string; unit: string; notes: string; how: string; check: string }
const [figures, tables, resins] = listsOf(REFERENCE_SQL) as [StagedFigure[], StagedTable[], StagedResin[]];
export const ESTIMATES = listsOf(MACHINES_SQL)[0] as StagedEstimate[];

const VARIABLES: ReferenceRow[] = [
  ...figures.map((f) => ({ key: f.key, source_region: f.region, value: f.value, unit_type: f.unit, raw: { source: f.source, sourceUrl: f.url, basis: 'published' } })),
  ...ESTIMATES.map((e) => ({ key: e.key, source_region: 'USA', value: e.value, unit_type: e.unit || null, raw: { basis: 'estimate', howReached: e.how, checkedAgainst: e.check } })),
];
const LOOKUPS = tables.map((t) => ({ key: t.key, source_region: 'USA', raw: { rows: t.rows } }));

/** The staged rows as the service reads them from machining_reference_data: every region's, each with its category. */
export const referenceRows = () => [
  ...VARIABLES.map((r) => ({ ...r, category: 'variable' })),
  ...LOOKUPS.map((r) => ({ ...r, value: null, unit_type: null, category: 'lookup_table' })),
];
/** The six casting resins as raw_materials holds them (prices in USD per kg), and one's properties as raw_material_properties does. */
export const resinRows = () => resins.map((r) => ({
  id: `raw-materials:${r.name}`, name: r.name, grade: r.name, density_kg_m3: r.density * 1000, cost_usa: 68.5, cost_india: Math.round(3000 / INR_PER_USD * 10000) / 10000,
  stock_form: 'Liquid, two-component (vacuum casting)',
}));
export function resinPropertyRows(id: string) {
  const staged = resins.find((r) => `raw-materials:${r.name}` === id);
  if (!staged) return [];
  return [
    { property_key: 'vacuum_casting_product', value_num: null, value_text: staged.product },
    { property_key: 'vacuum_casting_imitates', value_num: null, value_text: staged.imitates },
    { property_key: 'vacuum_casting_demould_min', value_num: staged.demould, value_text: null },
    ...(staged.demouldThin === null ? [] : [{ property_key: 'vacuum_casting_demould_thin_wall_min', value_num: staged.demouldThin, value_text: null }]),
    { property_key: 'vacuum_casting_pot_life_min', value_num: staged.potLife, value_text: null },
    ...(staged.maxThickness === null ? [] : [{ property_key: 'vacuum_casting_max_casting_thickness_mm', value_num: staged.maxThickness, value_text: null }]),
    ...(staged.flame === null ? [] : [{ property_key: 'vacuum_casting_flame_rating', value_num: null, value_text: staged.flame }]),
    { property_key: 'vacuum_casting_price_usa_basis', value_num: 68.5, value_text: 'Estimate: the middle of the published range of 42 to 95 USD/kg' },
    { property_key: 'vacuum_casting_price_india_basis', value_num: 3000, value_text: 'List price: Aad Solutech Private Limited, Noida' },
  ];
}

/** The reference as the engine reads its sourced figures. */
export function vacuumCastingReference(): VacuumCastingReference {
  const { reference, missing } = resolveVacuumCastingReference(VARIABLES, LOOKUPS);
  if (!reference) throw new Error(`vacuum casting reference incomplete: ${missing.join(', ')}`);
  return reference;
}
/** The staged variables and lookup tables as a location reads them. */
export const stagedReference = (region: VacuumCastingRegion): SandReference =>
  resolveSandReference({ variables: rowsForRegion(VARIABLES, region), lookups: rowsForRegion(LOOKUPS, region) as StagedLookup[] });

/** The region's list price of mould silicone, in USD, as the service converts it. */
export function siliconePrice(region: VacuumCastingRegion): SiliconePrice {
  const listed = vacuumCastingReference().siliconePricePerKg[region];
  return listed.currency === 'USD'
    ? { usdPerKg: listed.value, listPrice: listed.value, currency: 'USD', perUsd: 1, source: listed.source }
    : { usdPerKg: listed.value / INR_PER_USD, listPrice: listed.value, currency: listed.currency, perUsd: INR_PER_USD, source: listed.source };
}

/** A casting resin of migration 1179 by its product name, as the service reads it at a location (USD per kg). */
export function castingResin(product: string, region: VacuumCastingRegion = 'USA'): VacuumCastingResin {
  const staged = resins.find((r) => r.product === product);
  if (!staged) throw new Error(`${product} is not staged`);
  return {
    // The sheet's density is kg/l; the migration writes it to density_kg_m3 times 1,000.
    id: `raw-materials:${staged.name}`, name: staged.name, densityKgM3: staged.density * 1000, costPerKgUsd: region === 'India' ? 3000 / INR_PER_USD : 68.5,
    priceBasis: region === 'India' ? 'List price: Aad Solutech Private Limited, Noida' : 'Estimate: the middle of the published range of 42 to 95 USD/kg',
    figures: parseCastingResin(resinPropertyRows(`raw-materials:${staged.name}`)),
    imitates: null,
  };
}

/**
 * The machines of migration 1181 at a location, with the rates its header states: the reference machine's direct overhead per dollar of
 * price times this machine's price, its indirect overhead and its labour rate.
 */
export const MACHINE_FIGURES = {
  USA: {
    machine: { price: 450000 / INR_PER_USD, refDirect: 5.29, refPrice: 50000, indirect: 13.91, labour: 34.48 },
    oven: { price: 1574.99, refDirect: 0.72, refPrice: 11442, indirect: 14.22, labour: 30.49, chamberLitres: 85 },
    bench: { direct: 0.15, indirect: 14.17, labour: 34.48 },
  },
  India: {
    machine: { price: 450000 / INR_PER_USD, refDirect: 4.29, refPrice: 50000, indirect: 0.89, labour: 1.65 },
    oven: { price: 25000 / INR_PER_USD, refDirect: 0.56, refPrice: 11442, indirect: 0.91, labour: 1.65, chamberLitres: 100 },
    bench: { direct: 0.12, indirect: 0.98, labour: 1.65 },
  },
} as const;
const r2 = (n: number) => Math.round(n * 100) / 100;
const r4 = (n: number) => Math.round(n * 10000) / 10000;
/** A machine's hour rate as the migration writes it: the price to the cent, the direct overhead to four decimals. */
export const builtRate = (f: { price: number; refDirect: number; refPrice: number; indirect: number }) => r4(r2(f.price) * f.refDirect / f.refPrice) + f.indirect;

const row = (id: string, name: string, machineClass: string, location: string, mhr: number, labour: number, operators: number, setupHr: number, specs: Record<string, unknown>) =>
  sandMachineFromRow({ id, machine_name: name, machine_class: machineClass, location, mhr_usd_per_hour: mhr, usd_labor_rate_per_hr: labour, operators, setup_time_hr: setupHr, specs }, () => null);

export function vacuumCastingMachines(region: VacuumCastingRegion = 'USA'): Record<string, SandMachine[]> {
  const f = MACHINE_FIGURES[region];
  return {
    [VACUUM_CASTING_CLASS.machine]: [row(`vc-machine-${region}`, 'Vacuum Casting Machine, Automatic', VACUUM_CASTING_CLASS.machine, region, builtRate(f.machine), f.machine.labour, 1, 0.5,
      { price_basis: region === 'USA' ? 'estimate' : 'listed', setup_basis: 'estimate' })],
    [VACUUM_CASTING_CLASS.oven]: [row(`vc-oven-${region}`, region === 'USA' ? 'Curing Oven, Low Temperature, 85 L' : 'Hot Air Oven, 100 L', VACUUM_CASTING_CLASS.oven, region, builtRate(f.oven), f.oven.labour, 0, 0,
      { price_basis: 'listed', chamber_litres: f.oven.chamberLitres, chamber_basis: region === 'USA' ? 'estimate' : 'listed' })],
    [VACUUM_CASTING_CLASS.bench]: [row(`vc-bench-${region}`, 'Vacuum Casting Bench', VACUUM_CASTING_CLASS.bench, region, f.bench.direct + f.bench.indirect, f.bench.labour, 1, 0, { price_basis: 'reference' })],
    // The reference's stereolithography machines (memory/Rapid prototyping), at the USA rates of their file.
    [VACUUM_CASTING_CLASS.stereolithography]: allRapidPrototypingMachines()[RAPID_PROTOTYPING_CLASS.resinCuring] ?? [],
  };
}

/** What a master pattern is printed with: the real Rapid Prototyping reference and its calculators. */
export const stereolithography = (): StereolithographyInputs => ({ ref: realRapidPrototypingReference(), spec: loadRapidPrototypingCalculatorSpec(), calculators: rapidPrototypingCalculatorsByName() });

/** The reference's manual insert load times (memory/Assembly molding), staged as the engine reads them. */
export function insertReference(): SandReference {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const { readCsv } = require('../../../../../../../migrations/scripts/lib/memory-machine-seed.js') as { readCsv: (path: string) => { rows: Record<string, string | undefined>[] } };
  const dir = join(__dirname, '../../../../../../../../memory/Assembly molding');
  const rows = (rel: string) => readCsv(join(dir, rel)).rows.map((r) => Object.fromEntries(Object.entries(r).map(([k, v]) => [k.replace(/^\uFEFF/, ''), v])));
  return resolveSandReference({
    variables: rows('variables_extract.csv').map((r) => ({ key: String(r['Variable Name']), value: r['String Value'] == null ? null : String(r['String Value']), unit_type: null })),
    lookups: readdirSync(join(dir, 'Lookup')).filter((f) => f.endsWith('.csv'))
      .map((f) => ({ key: f.replace(/\.csv$/, ''), raw: { rows: rows(`Lookup/${f}`).map((r) => Object.fromEntries(Object.entries(r).map(([k, v]) => [k, v != null && v !== '' && Number.isFinite(Number(v)) ? Number(v) : v]))) } })),
  });
}

/** The RFQ's front cover as the plastic analysis measures a part of its size: 126 x 95 x 31 mm, 2.3 mm wall, 12 threaded inserts. */
export const FRONT_COVER: VacuumCastingPart = { box: [126, 95, 31], volumeMm3: 32599, surfaceAreaMm2: 51000, wallMm: 2.3, maxWallMm: 2.3, undercuts: 0 };
export const TWELVE_INSERTS: MoldInsert[] = [{ id: null, name: 'Insert candidate (CAD)', perPart: 12, massKg: null, source: 'cad' }];
const ZERO = { qairPerHr: 0, inspTimeMin: 0, samplingRate: 0, yieldPct: 1, netMatCost: 0, netWeightKg: 0, scrapPricePerKg: 0 };

/** A route input at a location: the front cover in the flame retardant resin, 50 pieces, unless said otherwise. */
export function routeInput(over: Partial<VacuumCastingRouteInput> & { region?: VacuumCastingRegion } = {}): VacuumCastingRouteInput {
  const region = over.region ?? 'USA';
  return {
    ref: stagedReference(region), reference: vacuumCastingReference(), spec: loadVacuumCastingCalculatorSpec(), calculators: vacuumCastingCalculatorsByName(),
    part: FRONT_COVER, resin: castingResin('SikaBiresin PX331', region), silicone: siliconePrice(region), machinesByClass: vacuumCastingMachines(region),
    insertRef: insertReference(), stereolithography: stereolithography(), costContext: ZERO,
    scenario: { batchSize: 50, quantity: 50, quantitySource: 'batch', inserts: TWELVE_INSERTS },
    ...over,
  };
}
