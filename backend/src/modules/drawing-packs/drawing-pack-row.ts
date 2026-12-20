import {
  exWorksQuote,
  type QuoteLineKey,
  type QuoteRates,
} from '../../common/quote-rates/ex-works-quote';

import type {
  KeptSheetReading,
  SheetFlatSource,
} from '../drawing-readings/drawing-sheet-metal';

export interface PackQuoteRates {
  location: string;
  rates: QuoteRates;
  source: 'organization' | 'default';
}

export interface PackQuoteLine {
  key: QuoteLineKey;
  label: string;
  pct: number;
  amount: number;
}

export interface PackQuote {
  factory: string;
  ratesFrom: 'organization' | 'default';
  lines: PackQuoteLine[];
  additions: number;
  total: number;
}

interface LineLike {
  process?: string;
  machineName?: string;
  cycleTimeMin?: number | null;
  setupTimeMin?: number | null;
  hourlyRate?: number | null;
  runCost?: number | null;
  setupCost?: number | null;
  totalCost?: number | null;
}

interface BlankSpecLike {
  sheetWidthMm?: number;
  sheetLengthMm?: number;
  kerfMm?: number;
  edgeMarginMm?: number;
  partsPerSheet?: number;
  sheetWeightKg?: number;
  utilizationPct?: number;
  grossWeightKg?: number;
  netWeightKg?: number;
  wasteKg?: number;
  nestingMethod?: string;
}

export interface CostSummaryLike {
  totalCost?: number | null;
  totalProcessCost?: number | null;
  materialCost?: number | null;
  materialCostPerKg?: number | null;
  grossWeightKg?: number | null;
  materialGrade?: string | null;
  currency?: string;
  currencySymbol?: string;
  batchSize?: number | null;
  blankSpec?: BlankSpecLike | null;
  processLines?: LineLike[];
  costGaps?: unknown[];
  warnings?: string[];
}

export interface PackItemLike {
  id: string;
  name: string;
  partNumber?: string | null;
  material?: string | null;
  materialGrade?: string | null;
  file2dPath?: string | null;
  fileDxfPath?: string | null;
  cutLengthMm?: number | null;
  pierceCount?: number | null;
  bendCount?: number | null;
  sheetThicknessMm?: number | null;
  maxLength?: number | null;
  maxWidth?: number | null;
}

export interface PackOperation {
  process: string;
  machine: string;
  cycleSec: number;
  setupMin: number;
  machineCost: number;
  labourCost: number;
  setupCost: number;
  otherCost: number;
  totalCost: number;
}

export interface PackRow {
  itemId: string;
  name: string;
  partNumber: string;
  drawing: string | null;
  costed: boolean;
  notes: string[];
  materialStated: string | null;
  materialGrade: string | null;
  stock: string | null;
  thicknessMm: number | null;
  blankSource: SheetFlatSource | null;
  blankLengthMm: number | null;
  blankWidthMm: number | null;
  netAreaMm2: number | null;
  weightAgrees: boolean | null;
  statedWeightG: number | null;
  hasDxf: boolean;
  sheetLengthMm: number | null;
  sheetWidthMm: number | null;
  kerfMm: number | null;
  edgeMarginMm: number | null;
  partsPerSheet: number | null;
  sheetWeightG: number | null;
  utilisationPct: number | null;
  scrapRecoveryPct: number;
  nestingMethod: string | null;
  cutLengthMm: number | null;
  pierces: number | null;
  bends: number | null;
  cuttingProcess: string | null;
  cuttingMin: number | null;
  cycleSec: number;
  netWeightG: number | null;
  scrapWeightG: number | null;
  grossWeightG: number | null;
  grossMaterialCost: number | null;
  scrapRecoveryCost: number | null;
  materialCost: number | null;
  operations: PackOperation[];
  machineCost: number;
  labourCost: number;
  processCost: number;
  partCost: number | null;
  quote: PackQuote | null;
  currency: string;
  currencySymbol: string;
}

export const SCRAP_RECOVERY_PCT = 90;
const CUTTING = new Set([
  'Laser Cutting',
  'Plasma Cut',
  'Waterjet Cutting',
  'OxyFuel Cut',
  'Turret Punching',
  'Laser Punch',
  'Plasma Punch',
  'Router Cutting',
  'Shearing',
  'Cut To Length Line',
]);

const num = (v: unknown): number | null =>
  typeof v === 'number' && Number.isFinite(v) ? v : null;
const money = (v: number): number => Math.round(v * 10_000) / 10_000;
const fileName = (path: string | null | undefined): string | null =>
  path
    ? (path.split('/').pop() ?? '').replace(/^\d{13}_/, '').replace(/\.gz$/, '')
    : null;

export function packQuoteOf(
  material: number,
  process: number,
  partCost: number,
  rates: PackQuoteRates,
): PackQuote {
  const quote = exWorksQuote({ material, process, partCost }, rates.rates);
  return {
    factory: rates.location,
    ratesFrom: rates.source,
    lines: quote.lines.map((l) => ({
      key: l.key,
      label: l.label,
      pct: l.pct,
      amount: money(l.amount),
    })),
    additions: money(quote.additions),
    total: money(quote.total),
  };
}

export function operationOf(line: LineLike): PackOperation {
  const cycleMin = num(line.cycleTimeMin) ?? 0;
  const run = num(line.runCost) ?? 0;
  const setup = num(line.setupCost) ?? 0;
  const total = num(line.totalCost) ?? run + setup;
  const machine = Math.min(run, (cycleMin / 60) * (num(line.hourlyRate) ?? 0));
  return {
    process: line.process ?? '',
    machine: line.machineName ?? '',
    cycleSec: money(cycleMin * 60),
    setupMin: num(line.setupTimeMin) ?? 0,
    machineCost: money(machine),
    labourCost: money(Math.max(0, run - machine)),
    setupCost: money(setup),
    otherCost: money(Math.max(0, total - run - setup)),
    totalCost: money(total),
  };
}

export function packRowOf(
  item: PackItemLike,
  summary: CostSummaryLike | null,
  sheet: KeptSheetReading | null,
  statedWeightG: number | null,
  quoteRates: PackQuoteRates | null,
): PackRow {
  const notes: string[] = [];
  const flat = sheet?.flat ?? null;
  if (!flat && sheet?.flatWhy) notes.push(sheet.flatWhy);
  if (flat) notes.push(flat.note);
  const operations = (summary?.processLines ?? []).map(operationOf);
  const cutting = operations.find((o) => CUTTING.has(o.process)) ?? null;
  const spec = summary?.blankSpec ?? null;
  const grossKg = num(spec?.grossWeightKg) ?? num(summary?.grossWeightKg);
  const perKg = num(summary?.materialCostPerKg);
  const materialCost = num(summary?.materialCost);
  const grossMaterialCost =
    grossKg != null && perKg != null ? money(grossKg * perKg) : null;
  const machineCost = money(operations.reduce((s, o) => s + o.machineCost, 0));
  const labourCost = money(operations.reduce((s, o) => s + o.labourCost, 0));
  const processCost = num(summary?.totalProcessCost) ?? 0;
  const costed = summary != null && num(summary.totalCost) != null;
  if (!costed) notes.push('Not costed yet.');
  const partCost = costed ? money((materialCost ?? 0) + processCost) : null;
  const quote =
    partCost != null && quoteRates
      ? packQuoteOf(materialCost ?? 0, processCost, partCost, quoteRates)
      : null;
  if (partCost != null && !quoteRates)
    notes.push('No ex-works rates for this factory, so the ex-works price is left out.');
  for (const gap of summary?.costGaps ?? []) {
    const reason = (gap as { reason?: unknown }).reason;
    if (typeof reason === 'string') notes.push(reason);
  }
  return {
    itemId: item.id,
    name: item.name,
    partNumber: item.partNumber ?? '',
    drawing: fileName(item.file2dPath),
    costed,
    notes,
    materialStated: item.material ?? null,
    materialGrade: summary?.materialGrade ?? item.materialGrade ?? null,
    stock: (sheet?.stock.stated ?? '').trim() || null,
    thicknessMm: sheet?.thicknessMm ?? num(item.sheetThicknessMm),
    blankSource: flat?.source ?? null,
    blankLengthMm: flat ? Math.max(flat.lengthMm, flat.widthMm) : null,
    blankWidthMm: flat ? Math.min(flat.lengthMm, flat.widthMm) : null,
    netAreaMm2: flat?.netAreaMm2 ?? null,
    weightAgrees: flat?.weight ? flat.weight.agrees : null,
    statedWeightG,
    hasDxf: Boolean(item.fileDxfPath),
    sheetLengthMm: num(spec?.sheetLengthMm),
    sheetWidthMm: num(spec?.sheetWidthMm),
    kerfMm: num(spec?.kerfMm),
    edgeMarginMm: num(spec?.edgeMarginMm),
    partsPerSheet: num(spec?.partsPerSheet),
    sheetWeightG:
      num(spec?.sheetWeightKg) != null ? money((spec?.sheetWeightKg ?? 0) * 1000) : null,
    utilisationPct: num(spec?.utilizationPct),
    scrapRecoveryPct: SCRAP_RECOVERY_PCT,
    nestingMethod: spec?.nestingMethod ?? null,
    cutLengthMm: flat?.cutLengthMm ?? num(item.cutLengthMm),
    pierces: flat?.pierceCount ?? num(item.pierceCount),
    bends: num(item.bendCount),
    cuttingProcess: cutting?.process ?? null,
    cuttingMin: cutting ? money(cutting.cycleSec / 60) : null,
    cycleSec: money(operations.reduce((s, o) => s + o.cycleSec, 0)),
    netWeightG:
      num(spec?.netWeightKg) != null ? money((spec?.netWeightKg ?? 0) * 1000) : null,
    scrapWeightG: num(spec?.wasteKg) != null ? money((spec?.wasteKg ?? 0) * 1000) : null,
    grossWeightG: grossKg != null ? money(grossKg * 1000) : null,
    grossMaterialCost,
    scrapRecoveryCost:
      grossMaterialCost != null && materialCost != null
        ? money(Math.max(0, grossMaterialCost - materialCost))
        : null,
    materialCost,
    operations,
    machineCost,
    labourCost,
    processCost: money(processCost),
    partCost,
    quote,
    currency: summary?.currency ?? '',
    currencySymbol: summary?.currencySymbol ?? '',
  };
}
