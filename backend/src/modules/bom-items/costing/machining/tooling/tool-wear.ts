import { findToolPrice, largestPricedSize, oneToolLife, toolPriceKey, toolPriceRegion, TOOL_PRICE_TABLE, type ToolPriceRow } from './tool-price';
import { matchToolRow, type ToolRowMatch } from './tool-row-match';
import { seriesMultiplier, toolDeclaration, toolHolder, type ToolDeclaration, type ToolHolderRow, type ToolSeriesMultiplier } from './tool-selection';
import { NO_CUTTING_TOOL, NO_TOOL_DATA, TOOL_WEAR_OPERATIONS } from './tool-wear-operations';
import { evaluateCalculatorFormulas, normalizeFieldName, type CalculatorFieldRow } from '../../../../calculators/calculator-formula-evaluator';
import { runReferenceCalculator, type CalcSeed, type ReferenceCalcRun, type ReferenceCalculators } from '../../shared/calculators/reference-calculator';
import { calculationRef, inputStep, lookupSeed, MACHINING_REFERENCE_DOMAIN, resultStep, variableSeed } from '../calculators/machining-source-refs';

import type { MachiningMaterialKey } from './material-key';
import type { ToolRow } from './tool-tables';
import type { CalculationTraceStep, SourceRef } from '../../../dto/cost-breakdown.dto';


/**
 * The wear of the cutting tool one machining operation is cut with, costed by the minutes the tool cuts (the project owner's decision
 * of 2026-12-02):
 *
 *   tool lives per part       = minutes in cut / (tool life x toolLifeAdjustment x the series' life multiplier)
 *   tool wear cost per part   = tool lives per part x cost of one tool life x toolCostAdjustment x the series' cost multiplier
 *   worn-tool changes         = tool lives per part x the machine's time to replace a worn tool, at the machine's rate,
 *                               when the variable toolReplacementTimeSwitch is on
 *
 * The formulas are the stored "Machining - Tool Wear" calculator's (one copy per tool family); this module only finds its inputs, each
 * with where it was read: the minutes in cut from the operation's own timing run, the tool life and the cost of one life by the ladder
 * below, the adjustments from the machining variables, the change time and the rate from the machine.
 *
 * Life and cost, in this order: the reference table's own row for the tool the cut is timed with; the tool's life from the reference
 * and its price from the researched price table (tblToolPrice); both from the price table (its ToolLifeMin, a published basis); else
 * the tool is not costed, and the result says why. A location with price rows of its own (India) reads them first; with none it reads
 * the USA figure, and the result says so (`priceBasis`).
 */
export type ToolPriceBasis = 'reference' | 'regional' | 'reference_converted';

export interface MachiningToolUse {
  operation: string;
  label: string | null;
  featureIds: string[];
  toolType: string | null;
  toolSeries: string | null;
  toolMaterial: string | null;
  diameterMm: number | null;
  construction: string | null;
  holder: { type: string; diameterMm: number } | null;
  toolLifeMin: number | null;
  toolLifeCostUsd: number | null;
  priceBasis: ToolPriceBasis | null;
  priceSource: string | null;
  minutesInCut: number | null;
  livesPerPart: number;
  wearCostUsd: number;
  changeSecPerPart: number;
  changeCostUsd: number;
  /** Why the tool's wear is not in the cost, when it is not. */
  notCosted?: string;
  /** What the cost rests on that a reader should know (a figure of another region, a machine with no change time). */
  notes: string[];
  /** The Tool Wear run, as the calculation the eye opens; null when the tool was not costed. */
  ref: SourceRef | null;
  calculationTrace: CalculationTraceStep[];
}

export interface ToolWearReference {
  /** The reference tool tables, by key, as tool rows (toolRowsOf). */
  tables: Readonly<Record<string, readonly ToolRow[]>>;
  prices: readonly ToolPriceRow[];
  declarations: readonly ToolDeclaration[];
  multipliers: readonly ToolSeriesMultiplier[];
  holders: readonly ToolHolderRow[];
  /** The machining variables toolLifeAdjustment, toolCostAdjustment and toolReplacementTimeSwitch; null when one is not staged. */
  variables: { toolLifeAdjustment: number | null; toolCostAdjustment: number | null; toolReplacementTimeSwitch: number | null };
}

export interface ToolWearContext {
  reference: ToolWearReference;
  /** The Tool Wear calculators, by calculator name. */
  calculators: ReferenceCalculators | null | undefined;
  material: MachiningMaterialKey;
  location: string | null;
  /** US dollars per rupee, from the exchange rates on file; null when there is none. */
  inrToUsd: number | null;
  /** The material's own end mill diameter (tblMillingFinishing), for an operation that is timed by a rate and names no cutter; null when the table has no row. */
  standardEndMillMm?: number | null;
  machine: {
    id: string | null; name: string | null; machineClass?: string;
    /** mhr_records.specs time_to_replace_dull_tool_s; null when the machine's file gives none. */
    wornToolChangeSec: number | null;
    rateUsdPerHr: number | null;
  };
}

export interface ToolWearJob {
  /** The timing calculator's name ("Machining - Drilling"). */
  calculator: string;
  operation: string;
  label?: string | null;
  featureIds?: readonly string[];
  /** The operation's own timing run. */
  run: Pick<ReferenceCalcRun, 'sec' | 'inputs' | 'outputs' | 'trace'>;
  /** The tool, where the operation's entry leaves it to the caller (the deburring tool the line is timed with). */
  tool?: { toolType?: string | null; toolSeries?: string | null };
}

const TIME_IN_CUT = 'Time in Cut';
export const TOOL_COST_FIELD = 'Tool Cost per Part';
const finite = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);
const FIELD_NAME = /\{([^}]+)\}/g;

/** The minutes a timing run's tool is in cut: the operation's expression over the run's own inputs and results. Null when it has none of a field it names. */
export function minutesInCut(run: Pick<ReferenceCalcRun, 'inputs' | 'outputs'>, expression: string): number | null {
  const scope: Record<string, number> = { ...(run.inputs ?? {}), ...run.outputs };
  const named = [...expression.matchAll(FIELD_NAME)].map((m) => m[1]);
  if (named.some((name) => !finite(scope[name]))) return null;
  const rows: CalculatorFieldRow[] = [
    ...Object.keys(scope).map((name) => ({ id: name, field_name: name, field_type: 'number', default_value: null, display_order: null })),
    { id: TIME_IN_CUT, field_name: TIME_IN_CUT, field_type: 'calculated', default_value: expression, display_order: null },
  ];
  const value: unknown = evaluateCalculatorFormulas(rows, [], scope).scope[normalizeFieldName(TIME_IN_CUT)];
  return finite(value) && value >= 0 ? value : null;
}

/** A value read from a reference tool row, or stated once for the whole table (no row to outline). */
function rowSeed(value: number, source: string, table: string, key: Record<string, string | number> | null, column: string): CalcSeed {
  if (key && Object.keys(key).length > 0) return lookupSeed(value, source, { table, row: key }, column);
  return { value, source, lookup: true, ref: { kind: 'lookup', domain: MACHINING_REFERENCE_DOMAIN, table, column, row: null } };
}

function machineRef(machine: ToolWearContext['machine'], location: string | null, column: string): SourceRef | undefined {
  return machine.id ? { kind: 'machine', machineId: machine.id, machineName: machine.name ?? '', ...(machine.machineClass ? { machineClass: machine.machineClass } : {}), location, column } : undefined;
}

const empty = (job: ToolWearJob, over: Partial<MachiningToolUse>): MachiningToolUse => ({
  operation: job.operation, label: job.label ?? null, featureIds: [...(job.featureIds ?? [])],
  toolType: null, toolSeries: null, toolMaterial: null, diameterMm: null, construction: null, holder: null,
  toolLifeMin: null, toolLifeCostUsd: null, priceBasis: null, priceSource: null, minutesInCut: null,
  livesPerPart: 0, wearCostUsd: 0, changeSecPerPart: 0, changeCostUsd: 0, notes: [], ref: null, calculationTrace: [],
  ...over,
});

/** One life of a price-table tool in US dollars, with the calculation the eye opens. Null when the row is in rupees and no rate is on file. */
function priceSeed(row: ToolPriceRow, inrToUsd: number | null): CalcSeed | null {
  const life = oneToolLife(row);
  const toUsd = row.Currency === 'USD' ? 1 : row.Currency === 'INR' ? inrToUsd : null;
  if (!finite(toUsd)) return null;
  const table = { table: TOOL_PRICE_TABLE, row: toolPriceKey(row) };
  const where = `${TOOL_PRICE_TABLE} ${row.Region}: ${row.ToolSeries}${row.ListedSizeMm > 0 ? ` Ø${row.ListedSizeMm} mm` : ''}, ${row.Seller} (${row.Source}, read ${row.RetrievedOn})`;
  const regrindPrice = row.Regrinds > 0 ? row.RegrindPrice : null;
  const cell = (column: string): SourceRef => ({ kind: 'lookup', domain: MACHINING_REFERENCE_DOMAIN, table: table.table, column, row: table.row });
  const steps: CalculationTraceStep[] = [
    { ...inputStep('Price', row.Currency, row.Price, where), ref: cell('Price') },
    { ...inputStep('Lives per Tool', null, row.LivesPerTool, `${TOOL_PRICE_TABLE}: ${row.Basis}`), ref: cell('LivesPerTool') },
    ...(regrindPrice != null ? [
      { ...inputStep('Regrinds', null, row.Regrinds, `${TOOL_PRICE_TABLE}: ${row.Basis}`), ref: cell('Regrinds') },
      { ...inputStep('Regrind Price', row.Currency, regrindPrice, `${TOOL_PRICE_TABLE}: ${row.Basis}`), ref: cell('RegrindPrice') },
    ] : []),
    ...(row.Currency === 'USD' ? [] : [inputStep('US Dollars per Rupee', null, toUsd, 'the exchange rate on file')]),
    resultStep('Tool Life Cost', 'USD', life * toUsd,
      `${regrindPrice != null ? '({Price} + {Regrinds} * {Regrind Price}) / ({Lives per Tool} * (1 + {Regrinds}))' : '{Price} / {Lives per Tool}'}${row.Currency === 'USD' ? '' : ' * {US Dollars per Rupee}'}`),
  ];
  return { value: life * toUsd, source: where, ref: calculationRef(`One tool life: ${row.ToolSeries}`, steps) };
}

/** The cost of the wear of one operation's tool, or the named reason it is not costed. Null for a calculator that times no cutting tool of its own. */
export function toolWearOf(job: ToolWearJob, ctx: ToolWearContext): MachiningToolUse | null {
  if (NO_CUTTING_TOOL.includes(job.calculator)) return null;
  const noData = NO_TOOL_DATA[job.calculator];
  if (noData) return empty(job, { notCosted: `Not costed: ${noData}.` });
  if (!(job.calculator in TOOL_WEAR_OPERATIONS)) return empty(job, { notCosted: `Not costed: no cutting tool is on file for ${job.calculator}.` });
  const op = TOOL_WEAR_OPERATIONS[job.calculator];

  const toolType = job.tool?.toolType ?? op.toolType;
  const wantSeries = job.tool?.toolSeries ?? op.toolSeries;
  const scope: Record<string, number> = { ...(job.run.inputs ?? {}), ...job.run.outputs };
  const size = op.sizeField ? scope[op.sizeField] : op.standardEndMill ? ctx.standardEndMillMm : null;
  const region = toolPriceRegion(ctx.location);
  const notes: string[] = [];
  let diameterMm = finite(size) ? size : null;
  // A tool that only starts a hole is never as wide as a large hole: past the largest one on file, that one starts it.
  if (op.largestStartsWider && diameterMm != null && toolType) {
    const sized = { toolType, toolSeries: op.toolSeries, construction: op.construction ?? null };
    const largest = largestPricedSize(ctx.reference.prices, { ...sized, region }) ?? largestPricedSize(ctx.reference.prices, { ...sized, region: 'USA' });
    if (largest != null && diameterMm > largest) {
      notes.push(`The Ø${diameterMm} mm hole is started with the largest ${toolType} on file (Ø${largest} mm).`);
      diameterMm = largest;
    }
  }
  const tool = { toolType, toolSeries: wantSeries, construction: op.construction ?? null, diameterMm };
  if (!toolType) return empty(job, { ...tool, notCosted: `Not costed: ${job.operation} does not say which tool it is cut with.` });
  if (op.standardEndMill && diameterMm == null) return empty(job, { ...tool, notCosted: `Not costed: the material has no end mill on file (tblMillingFinishing) to price the wear of ${job.operation}.` });
  if (op.standardEndMill) notes.push(`${job.operation} names no cutter: the wear is priced for the material's own end mill, Ø${diameterMm} mm (tblMillingFinishing).`);
  if (op.sizeField && diameterMm == null) return empty(job, { ...tool, notCosted: `Not costed: ${job.operation} has no ${op.sizeField} to choose the ${toolType} by.` });

  const minutes = job.run.sec == null ? null : minutesInCut(job.run, op.cutMinutes);
  if (minutes == null) return empty(job, { ...tool, notCosted: `Not costed: ${job.operation} was not timed, so its minutes in cut are not known.` });

  // The reference table's own row for the tool, and a life cost stated on another table where the operation names one.
  const none: ToolRowMatch = { row: null, rung: null, note: `the reference export has no table for a ${toolType}`, lifeOfTable: null };
  const want = { toolType, toolSeries: wantSeries, construction: op.construction ?? null, cutType: op.cutType ?? null, diameterMm };
  const own = op.table ? matchToolRow(op.table, ctx.reference.tables[op.table] ?? [], ctx.material, want) : none;
  const costMatch = op.costTable ? matchToolRow(op.costTable, ctx.reference.tables[op.costTable] ?? [], ctx.material, { toolType, toolSeries: wantSeries, diameterMm: null }) : own;
  const refLife = own.row?.toolLifeMin ?? null;
  const refCost = costMatch.row?.toolLifeCostUsd ?? null;
  const toolSeries = wantSeries ?? own.row?.toolSeries ?? null;
  const construction = op.construction ?? own.row?.construction ?? null;

  const priceWant = { toolType, toolSeries: op.toolSeries, construction: op.construction ?? null, diameterMm };
  const regional = region === 'USA' ? null : findToolPrice(ctx.reference.prices, { ...priceWant, region });
  const usa = findToolPrice(ctx.reference.prices, { ...priceWant, region: 'USA' });

  let life: CalcSeed | null = null;
  if (refLife != null && own.row) life = rowSeed(refLife, own.note, own.row.table, own.row.key, own.row.lifeColumn ?? 'tool_life_min');
  else if (own.lifeOfTable && op.table) {
    life = rowSeed(own.lifeOfTable.min, `${op.table}: ${own.lifeOfTable.min} min on all ${own.lifeOfTable.rows} rows (${own.note})`, op.table, null, own.lifeOfTable.column ?? 'tool_life_min');
  }

  let cost: CalcSeed | null = null;
  let priceBasis: ToolPriceBasis | null = null;
  let priced: ToolPriceRow | null = null;
  const regionalSeed = regional ? priceSeed(regional, ctx.inrToUsd) : null;
  if (regional && !regionalSeed) notes.push(`${region} has a price for the ${toolType} in ${regional.Currency}, and no exchange rate is on file: the USA figure is used.`);
  if (regional && regionalSeed) { cost = regionalSeed; priceBasis = 'regional'; priced = regional; }
  else if (refCost != null && costMatch.row && life) {
    cost = costMatch.row.pricedPerMinute
      ? rowSeed(refCost, `${costMatch.note}: priced by the minute in cut`, costMatch.row.table, costMatch.row.key, costMatch.row.costColumn ?? 'tool_life_cost_usd')
      : rowSeed(refCost, costMatch.note, costMatch.row.table, costMatch.row.key, costMatch.row.costColumn ?? 'tool_life_cost_usd');
    priceBasis = region === 'USA' ? 'reference' : 'reference_converted';
  } else if (usa) {
    cost = priceSeed(usa, ctx.inrToUsd);
    priceBasis = region === 'USA' ? 'regional' : 'reference_converted';
    priced = usa;
  }
  if (priceBasis === 'reference_converted') notes.push(`No ${region} price is on file for the ${toolType}: the USA figure is used, converted at the exchange rate.`);

  // A tool the reference export gives no life for takes the published life its price row names.
  if (!life && priced?.ToolLifeMin != null) {
    life = lookupSeed(priced.ToolLifeMin, `${TOOL_PRICE_TABLE}: ${priced.LifeBasis ?? 'published tool life'}`, { table: TOOL_PRICE_TABLE, row: toolPriceKey(priced) }, 'ToolLifeMin');
  } else if (!life && usa?.ToolLifeMin != null) {
    life = lookupSeed(usa.ToolLifeMin, `${TOOL_PRICE_TABLE}: ${usa.LifeBasis ?? 'published tool life'}`, { table: TOOL_PRICE_TABLE, row: toolPriceKey(usa) }, 'ToolLifeMin');
  }

  const declared = toolDeclaration(ctx.reference.declarations, toolSeries);
  const described = {
    toolType, toolSeries, construction, diameterMm,
    toolMaterial: priced?.ToolMaterial ?? declared?.toolMaterial ?? null,
    holder: (() => { const h = toolHolder(ctx.reference.holders, diameterMm); return h ? { type: h.type, diameterMm: h.diameterMm } : null; })(),
    minutesInCut: minutes,
  };
  if (!life || !cost) {
    const why = !cost
      ? `no cost of one tool life (${own.note}${op.costTable ? `; ${costMatch.note}` : ''}; ${TOOL_PRICE_TABLE} has no ${toolType} row${diameterMm != null ? ` for Ø${diameterMm} mm` : ''})`
      : `no tool life (${own.note}; its price row states none)`;
    return empty(job, { ...described, notes, toolLifeMin: life?.value ?? null, notCosted: `Not costed: ${why}.` });
  }

  const { variables } = ctx.reference;
  const lifeMultiplier = refLife != null ? seriesMultiplier(ctx.reference.multipliers, toolSeries, 'toolLife') : { value: 1, stated: false };
  const costMultiplier = priceBasis !== 'regional' && !priced ? seriesMultiplier(ctx.reference.multipliers, toolSeries, 'toolLifeCost') : { value: 1, stated: false };
  const multiplierSeed = (m: { value: number }, column: string): CalcSeed =>
    lookupSeed(m.value, `tblToolSeriesMultipliers: ${toolSeries ?? ''} ${column}`, { table: 'tblToolSeriesMultipliers', row: { ToolSeries: toolSeries ?? '', ColumnName: column } }, 'Multiplier');

  // The machine stands while a worn tool is replaced. A tool priced by the minute (the EDM wire) has no lives to change, and a machine whose
  // file gives no such time is charged none: both are said.
  const perMinute = !!costMatch.row?.pricedPerMinute && !priced;
  let changeSec = ctx.machine.wornToolChangeSec;
  let changeSource = `Machine: ${ctx.machine.name ?? 'selected machine'} specs.time_to_replace_dull_tool_s (mhr_records)`;
  if (perMinute) { changeSec = 0; changeSource = 'The tool is priced by the minute it cuts: there is no worn tool to replace'; }
  else if (!finite(changeSec)) {
    changeSec = 0;
    changeSource = `${ctx.machine.name ?? 'The machine'} has no time to replace a worn tool on file (mhr_records specs): none is charged`;
    notes.push(`${ctx.machine.name ?? 'The machine'} has no time to replace a worn tool on file: the worn-tool changes are not costed.`);
  }
  let rate = ctx.machine.rateUsdPerHr;
  let rateSource = `Machine: ${ctx.machine.name ?? 'selected machine'} machine hour rate (mhr_records)`;
  if (!finite(rate)) {
    rate = 0;
    rateSource = `${ctx.machine.name ?? 'The machine'} has no machine hour rate in US dollars: the worn-tool changes are not costed`;
    if (changeSec > 0) notes.push(`${ctx.machine.name ?? 'The machine'} has no machine hour rate in US dollars: the worn-tool changes are not costed.`);
  }
  const changeRef = machineRef(ctx.machine, ctx.location, 'specs.time_to_replace_dull_tool_s');
  const rateRef = machineRef(ctx.machine, ctx.location, 'total_machine_hour_rate');

  // A cutter's inserts wear together. A price row prices one insert, so one life of the cutter costs one edge of each insert it carries;
  // a reference row prices one life of the whole tool, and a tool with one insert has one.
  const insertsField = priced?.Construction === 'Insert-Based' ? op.insertsField ?? null : null;
  const inserts = insertsField ? scope[insertsField] : null;
  const insertSteps = insertsField ? job.run.trace.filter((s) => s.fieldName === insertsField) : [];

  const cutSteps = job.run.trace.filter((s) => op.cutMinutes.includes(`{${s.fieldName}}`));
  const seeds: Record<string, CalcSeed> = {
    [TIME_IN_CUT]: { value: minutes, source: `${job.operation}: the travel through the material over the feed`, ref: calculationRef(`Time in cut: ${job.operation}`, [...cutSteps, resultStep(TIME_IN_CUT, 'min', minutes, op.cutMinutes)]) },
    'Tool Life': life,
    'Tool Life Cost': cost,
    ...(insertsField && finite(inserts) && inserts >= 1 ? {
      'Inserts in Cut': {
        value: inserts,
        source: `${job.operation}: the cutter's ${insertsField} cut together, and ${TOOL_PRICE_TABLE} prices one insert`,
        ref: calculationRef(`Inserts in cut: ${job.operation}`, [...insertSteps, resultStep('Inserts in Cut', null, inserts, `{${insertsField}}`)]),
      },
    } : {}),
    ...(lifeMultiplier.stated ? { 'Series Life Multiplier': multiplierSeed(lifeMultiplier, 'toolLife') } : {}),
    ...(costMultiplier.stated ? { 'Series Cost Multiplier': multiplierSeed(costMultiplier, 'toolLifeCost') } : {}),
    ...(finite(variables.toolLifeAdjustment) ? { 'Tool Life Adjustment': variableSeed(variables.toolLifeAdjustment, 'toolLifeAdjustment') } : {}),
    ...(finite(variables.toolCostAdjustment) ? { 'Tool Cost Adjustment': variableSeed(variables.toolCostAdjustment, 'toolCostAdjustment') } : {}),
    ...(finite(variables.toolReplacementTimeSwitch) ? { 'Tool Replacement Switch': variableSeed(variables.toolReplacementTimeSwitch, 'toolReplacementTimeSwitch') } : {}),
    'Worn Tool Change Time': { value: changeSec, source: changeSource, ...(changeRef ? { ref: changeRef } : {}) },
    'Machine Hour Rate': { value: rate, source: rateSource, ...(rateRef ? { ref: rateRef } : {}) },
  };
  const run = runReferenceCalculator(ctx.calculators, op.wearCalculator, seeds, TOOL_COST_FIELD);
  if (run.value == null) {
    return empty(job, { ...described, notes, toolLifeMin: life.value, toolLifeCostUsd: cost.value, priceBasis, priceSource: cost.source, calculationTrace: run.trace, notCosted: `Not costed: ${run.missing.join('; ')}.` });
  }
  const out = run.outputs;
  return {
    operation: job.operation, label: job.label ?? null, featureIds: [...(job.featureIds ?? [])],
    ...described,
    toolLifeMin: life.value, toolLifeCostUsd: cost.value, priceBasis, priceSource: cost.source,
    livesPerPart: out['Tool Lives per Part'] ?? 0,
    wearCostUsd: out['Tool Wear Cost per Part'] ?? 0,
    changeSecPerPart: out['Worn Tool Change Time per Part'] ?? 0,
    changeCostUsd: out['Worn Tool Change Cost per Part'] ?? 0,
    notes,
    ref: calculationRef(`Tool wear: ${job.label ?? job.operation}`, run.trace),
    calculationTrace: run.trace,
  };
}

/** The wear and the worn-tool changes of a line's tools, added up unrounded (a run's steps are rounded for display, its outputs are not). */
export function toolWearTotal(uses: readonly MachiningToolUse[]): { wearUsd: number; changeUsd: number; changeSec: number; totalUsd: number; notCosted: string[] } {
  const wearUsd = uses.reduce((t, u) => t + u.wearCostUsd, 0);
  const changeUsd = uses.reduce((t, u) => t + u.changeCostUsd, 0);
  return { wearUsd, changeUsd, changeSec: uses.reduce((t, u) => t + u.changeSecPerPart, 0), totalUsd: wearUsd + changeUsd, notCosted: uses.flatMap((u) => (u.notCosted ? [`${u.label ?? u.operation}: ${u.notCosted}`] : [])) };
}
