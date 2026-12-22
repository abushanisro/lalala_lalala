import { PERIMETER_MILLING } from './perimeter-cut';
import {
  STOCK_MACHINING_CALC,
  STOCK_MACHINING_CLASS,
  STOCK_MACHINING_PROCESS_GROUP,
  type StockCutOff,
} from './stock-machining-route';
import { runView } from '../casting/casting-calculator-seeds';
import { stockExcess } from '../machining/operation/stock-excess';
import { stockPriceFormOf, type StockPriceForm } from '../machining/stock-price';
import { ROUGHING_TECHNIQUE_LABEL } from '../stock/plate-roughing';
import { asSuppliedFaces } from '../stock/stock-part';

import type { PricedStock, StockMachiningChoice } from './stock-machining-cost.service';
import type {
  CalculationTraceStep,
  CostSummaryDto,
  ProcessLineCost,
  SourceRef,
  StockMachiningBreakdown,
} from '../../dto/cost-breakdown.dto';
import type { BlankResult } from '../sheet-metal/machine/blank-stock-candidates';
import { stockFacing } from '../stock/stock-facing';
import {
  allowanceVariables,
  type AllowanceSide,
  type StockOption,
  type StockPart,
} from '../stock/stock-selection';

const r2 = (n: number) => Math.round(n * 100) / 100;
const r3 = (n: number) => Math.round(n * 1000) / 1000;
const isPlate = (o: StockOption) => o.form === 'plate' || o.form === 'billet';

export const STOCK_SIZE_SOURCE = 'Stock Machining stock (tblPreferredSizes)';

export const PARTED_OFF =
  'A bar-fed lathe takes the whole bar and parts each piece off: no band saw cuts it.';

export const SAW_NOT_COSTED =
  "Sawing the stock to pieces is not costed: the machine is loaded with a piece cut to length. Set the part's Process to " +
  'Stock Machining to cost the band saw.';

export const PLATE_NOT_SAWN: Readonly<
  Record<'perimeter_milling_dropoff' | 'plate_cutting_dropoff', string>
> = {
  perimeter_milling_dropoff:
    'The plate is loaded on the mill whole and the mill cuts each part out of it: no band saw cuts it.',
  plate_cutting_dropoff:
    'A plate cutting process cuts each part out of the plate: no band saw cuts it.',
};

export const DROPOFF_RULES_DISCLOSED =
  "Disclosed (the engine's rules, agreed 2026-11-22; the data names the roughing techniques and has no formula for " +
  "them): the parts are nested as their outlines' rectangles in a grid; the mill's perimeter cut is a slot through the plate in passes of the keyway's " +
  'slotting depth, each pass the outline plus one cutter diameter; a plate cutting process cuts the outline grown by the stock allowance (perimeter + 2πa, ' +
  'area + perimeter x a + πa²) from one pierce; the mill then removes what is left inside the cut round the part.';

export const STOCK_RULES_DISCLOSED =
  "Disclosed (the engine's rules, agreed 2026-11-22; the data states the allowance, snapping and plate rules and has none for " +
  "these): the ends are faced (the piece is the part's length plus the allowance on each end); a bar makes floor((bar length - bar end) / (piece + cut " +
  "width)) parts and each part carries its share of the whole bar; plate blanks are cut in a grid on the standard plate, a kerf apart; the saw's cut " +
  'time is the area cut over the cutting rate, a bundle cut as one section.';

export interface StockMachiningPlan {
  sawCosted: boolean;
  choice: StockMachiningChoice | null;
  priced: Readonly<Record<StockCutOff, PricedStock>> | null;
  scrapCostPercent: number | null;
  missing: string[];
  warnings: string[];
}

export function quotedStock(
  choice: StockMachiningChoice,
  cutOff: StockCutOff,
  priced?: Readonly<Record<StockCutOff, PricedStock>> | null,
): StockOption | null {
  return (priced?.[cutOff].selection ?? choice.selection[cutOff]).chosen;
}

export function stockBlankResult(
  choice: StockMachiningChoice,
  cutOff: StockCutOff,
  priced?: Readonly<Record<StockCutOff, PricedStock>> | null,
): BlankResult | null {
  const selection = choice.selection[cutOff];
  const o = quotedStock(choice, cutOff, priced);
  if (!o) return null;
  const facing = stockFacing(o, choice.part);
  const refs = stockSizeRefs(o, choice.part);
  return {
    form: o.form,
    sizeLabel: o.sizeLabel,
    billetVolMm3: o.blank.volumeMm3,
    utilizationPct: o.utilizationPct,
    ...(o.circumscribedMm != null
      ? { barDiameterMm: o.circumscribedMm, barDiameterRef: refs.barDiameter }
      : {}),
    endAllowanceRef: refs.endAllowance,
    purchasedVolMm3: o.purchasedVolumeMm3,
    sizeSource: STOCK_SIZE_SOURCE,
    endAllowanceMm: o.endAllowanceMm,
    ...(o.form === 'round_tube' && o.bMm != null ? { tubeIdMm: o.bMm } : {}),
    ...(facing ? { facing } : {}),
    ...(selection.fallback && choice.settings.form
      ? {
          requestedFormUnavailable: {
            requested: choice.settings.form,
            reason: selection.fallback,
          },
        }
      : {}),
  };
}

const STOCK_DOMAIN = 'stock_machining';
const step = (
  label: string,
  unit: string | null,
  value: number | string,
  source: string,
  ref?: SourceRef,
): CalculationTraceStep => ({
  fieldName: label,
  displayLabel: unit ? `${label} (${unit})` : label,
  kind: 'input',
  value: typeof value === 'number' ? r3(value) : value,
  unit,
  source,
  ...(ref ? { ref } : {}),
});
const result = (
  label: string,
  unit: string | null,
  value: number,
  formula: string,
): CalculationTraceStep => ({
  fieldName: label,
  displayLabel: unit ? `${label} (${unit})` : label,
  kind: 'calculated',
  value: r3(value),
  unit,
  formula,
  stepType: 'physics',
});

export function stockSizeRefs(
  o: StockOption,
  part: StockPart,
): {
  barDiameter: SourceRef;
  endAllowance: SourceRef;
} {
  const variables = allowanceVariables(o.form, part);
  const allowanceStep = (label: string, side: AllowanceSide) =>
    step(
      label,
      'mm',
      o.allowance[side],
      o.allowance.setInCostGuide
        ? 'The stock on each side and each end set in the Cost Guide'
        : variables[side] === 'hexPercentStockAllowance'
          ? "The data's hex rule on the flats: hexPercentStockAllowance of the width across flats, within hexMinStockWidthAllowance and maxStockAllowance"
          : `The stock rule: Stock Machining variable ${variables[side]}`,
      o.allowance.setInCostGuide
        ? undefined
        : { kind: 'variable', domain: STOCK_DOMAIN, name: variables[side] },
    );
  const preferred = (sizeMm: number): SourceRef => ({
    kind: 'lookup',
    domain: STOCK_DOMAIN,
    table: 'tblPreferredSizes',
    column: 'sizeMm',
    row: { sizeMm },
  });
  const corners = o.circumscribedMm ?? o.aMm;
  const barDiameter: SourceRef = {
    kind: 'calculation',
    name: 'Bar Diameter: the stock chosen for the part',
    evidence: null,
    steps: [
      allowanceStep('Stock allowance on each side', 'widthMm'),
      step(
        'Section the part needs',
        'mm',
        o.requiredAMm,
        "The part's section plus the allowance on each side",
      ),
      step(
        'Stock size',
        'mm',
        o.aMm,
        `tblPreferredSizes: ${o.sizeLabel}, the first preferred size at least the section needed`,
        preferred(o.aMm),
      ),
      result(
        'Bar Diameter',
        'mm',
        corners,
        corners === o.aMm ? 'Stock size' : "The circle round the bar's corners",
      ),
    ],
  };
  const endAllowance: SourceRef = {
    kind: 'calculation',
    name: 'Facing Stock: the end allowance',
    evidence: null,
    steps: [
      step('Part length', 'mm', part.lengthMm, "The part's length along the stock"),
      allowanceStep('Stock allowance on each end', 'endMm'),
      step(
        'Piece length',
        'mm',
        o.blank.lengthMm,
        'tblPreferredSizes: the first preferred length at least the part plus the allowance on each end',
        preferred(o.blank.lengthMm),
      ),
      result(
        'Facing Stock',
        'mm',
        o.endAllowanceMm,
        '({Piece length} - {Part length}) / 2: the stock left on each end of the piece, faced off',
      ),
    ],
  };
  return { barDiameter, endAllowance };
}

export function stockEngineInput(
  choice: StockMachiningChoice | null,
  cutOff: StockCutOff,
  pricesPerKg: Partial<Record<StockPriceForm, number>>,
  priced?: Readonly<Record<StockCutOff, PricedStock>> | null,
): { blankResult?: BlankResult; stockCutOff?: StockCutOff; materialCostPerKg?: number } {
  const blank = choice ? stockBlankResult(choice, cutOff, priced) : null;
  if (!blank) return {};
  const priceForm = stockPriceFormOf(blank.form);
  const perKg = priceForm ? pricesPerKg[priceForm] : undefined;
  return {
    blankResult: blank,
    stockCutOff: cutOff,
    ...(perKg != null ? { materialCostPerKg: perKg } : {}),
  };
}

function uncosted(
  process: 'Material Stock' | 'Band Saw',
  reason: string,
): ProcessLineCost {
  const machineClass =
    process === 'Band Saw' ? STOCK_MACHINING_CLASS.saw : STOCK_MACHINING_CLASS.stock;
  return {
    process,
    processGroup: STOCK_MACHINING_PROCESS_GROUP,
    processRoute: process,
    operation: process,
    setupCost: 0,
    runCost: 0,
    totalCost: 0,
    cycleTimeMin: 0,
    hourlyRate: 0,
    rateSource: 'no_db_rate',
    machineClass,
    machineName: null,
    commodityCode: null,
    labourRate: null,
    physicsGap: { gapType: 'unsupported_operation', process, machineClass, reason },
  };
}

function frontLines(plan: StockMachiningPlan, cutOff: StockCutOff): ProcessLineCost[] {
  const why = plan.missing.join('; ');
  if (!plan.choice?.selection[cutOff].chosen) {
    const reason =
      why || (plan.choice ? 'no stock form holds the part' : 'no stock model');
    return [
      uncosted(
        'Material Stock',
        `The stock is not chosen: ${reason}. Its material is not costed, and nothing is estimated in its place.`,
      ),
    ];
  }
  const priced = plan.priced?.[cutOff];
  if (priced?.quote) return priced.lines;
  if (cutOff === 'parting' || !plan.sawCosted) return [];
  return [
    uncosted(
      'Band Saw',
      `The band saw is not costed: ${why || 'the stock is not priced'}.`,
    ),
  ];
}

export function withStockMachining<T extends CostSummaryDto>(
  cost: T,
  plan: StockMachiningPlan,
  cutOff: StockCutOff,
): T {
  const priced = plan.priced?.[cutOff] ?? null;
  const quote = priced?.quote ?? null;
  const processLines = [...frontLines(plan, cutOff), ...cost.processLines];
  const materialCost = priced?.materialCost ?? cost.materialCost;
  const totalProcessCost = processLines.reduce((s, l) => s + l.totalCost, 0);
  const runs = quote
    ? {
        ...(quote.material.sizeRun
          ? {
              'Stock Machining stock size': runView(
                STOCK_MACHINING_CALC.size,
                'Required Width',
                quote.material.sizeRun,
              ),
            }
          : {}),
        ...(quote.material.run
          ? {
              'Stock Machining stock': runView(
                isPlate(priced!.selection.chosen!)
                  ? STOCK_MACHINING_CALC.plate
                  : STOCK_MACHINING_CALC.bar,
                'Material Cost',
                quote.material.run,
              ),
            }
          : {}),
        ...(quote.material.creditRun
          ? {
              'Stock Machining scrap credit': runView(
                STOCK_MACHINING_CALC.scrap,
                'Scrap Credit',
                quote.material.creditRun,
              ),
            }
          : {}),
      }
    : {};
  const dropoff = priced?.selection.chosen?.roughing ?? null;
  const warnings = [
    ...cost.warnings,
    ...plan.warnings,
    ...(plan.choice?.notes ?? []),
    ...(plan.missing.length ? [`Stock: ${plan.missing.join('; ')}.`] : []),
    ...(priced?.selection.fallback ? [priced.selection.fallback] : []),
    ...(priced?.roughing?.fallback ? [priced.roughing.fallback] : []),
    ...(quote?.warnings ?? []),
    ...(priced?.roughing?.warnings ?? []),
    ...(quote?.missing.length
      ? [`The stock is not priced: ${quote.missing.join('; ')}.`]
      : []),
    ...(quote && cutOff === 'parting' ? [PARTED_OFF] : []),
    ...(quote && cutOff === 'saw' && !plan.sawCosted && !dropoff ? [SAW_NOT_COSTED] : []),
    ...(quote ? [dropoff ? DROPOFF_RULES_DISCLOSED : STOCK_RULES_DISCLOSED] : []),
  ];
  return {
    ...cost,
    processLines,
    materialCost,
    totalProcessCost,
    totalCost: materialCost + totalProcessCost,
    grossWeightKg:
      quote?.material.purchasedKg != null
        ? r3(quote.material.purchasedKg)
        : cost.grossWeightKg,
    cycleTimes: {
      ...cost.cycleTimes,
      totalMin: r2(processLines.reduce((s, l) => s + l.cycleTimeMin, 0)),
    },
    warnings: warnings.filter((w, i) => w && warnings.indexOf(w) === i),
    ...(Object.keys(runs).length
      ? { calculatorRuns: { ...(cost.calculatorRuns ?? {}), ...runs } }
      : {}),
  };
}

export function stockLabelOf(o: StockOption): string {
  if (!isPlate(o))
    return `${o.sizeLabel}, ${r2(o.blank.lengthMm)} mm piece, ${o.stock.partsPerStock} per ${r2(o.stock.lengthMm)} mm bar`;
  const plate = o.stock.virtual
    ? `${o.sizeLabel}, cut from a plate of its own size`
    : `${o.sizeLabel}, ${o.stock.partsPerStock} per ${r2(o.stock.lengthMm)} x ${r2(o.stock.widthMm ?? 0)} mm plate`;
  return o.roughing ? `${plate}, ${o.roughing.process ?? 'perimeter milled'}` : plate;
}

export interface RoughingOnMill {
  partMm3: number;
  featureRemovedMm3: number;
  facedFraction: number;
  operationCost: (seconds: number) => number | null;
}

export function stockMachiningBreakdown(
  plan: StockMachiningPlan,
  cutOff: StockCutOff,
  batchSize: number,
  mill?: RoughingOnMill,
): StockMachiningBreakdown | undefined {
  const { choice } = plan;
  if (!choice) return undefined;
  const selection = choice.selection[cutOff];
  const priced = plan.priced?.[cutOff] ?? null;
  const o = quotedStock(choice, cutOff, plan.priced);
  const base = selection.chosen;
  const quote = priced?.quote ?? null;
  const kg = (v: number | null | undefined) =>
    v == null ? null : Math.round(v * 1e6) / 1e6;
  const sawGap = priced?.lines[0]?.physicsGap;
  const roughing = priced?.roughing ?? null;
  return {
    rule: selection.rule,
    stock: o
      ? {
          form: o.form,
          sizeLabel: o.sizeLabel,
          boughtAMm: r3(o.aMm),
          boughtBMm: o.bMm != null ? r3(o.bMm) : null,
          requiredAMm: r3(o.requiredAMm),
          requiredBMm: o.requiredBMm != null ? r3(o.requiredBMm) : null,
          requiredLengthMm: r3(o.requiredLengthMm),
          allowance: {
            endMm: r3(o.allowance.endMm),
            widthMm: r3(o.allowance.widthMm),
            heightMm: r3(o.allowance.heightMm),
            setInCostGuide: o.allowance.setInCostGuide,
          },
          endAllowanceMm: r3(o.endAllowanceMm),
          unitSystem: choice.unitSystem,
          piece: {
            lengthMm: r3(o.blank.lengthMm),
            widthMm: o.blank.widthMm != null ? r3(o.blank.widthMm) : null,
            thicknessMm: o.blank.thicknessMm != null ? r3(o.blank.thicknessMm) : null,
          },
          cutWidthMm: o.cutWidthMm,
          cutOff,
          partsPerStock: o.stock.partsPerStock,
          stocksForBatch: Math.max(
            1,
            Math.ceil(batchSize / Math.max(1, o.stock.partsPerStock)),
          ),
          stockLengthMm: r3(o.stock.lengthMm),
          stockWidthMm: o.stock.widthMm != null ? r3(o.stock.widthMm) : null,
          virtualPlate: o.stock.virtual,
          barEndMm: isPlate(o) ? null : choice.remnant.mm,
          utilizationPct: Math.round(o.utilizationPct * 10) / 10,
          purchasedKg: kg(quote?.material.purchasedKg),
          pieceKg: kg(quote?.material.pieceKg),
          partKg: kg(quote?.material.partKg),
        }
      : null,
    fallback: selection.fallback,
    options:
      priced?.options ??
      selection.options.map((x) => ({
        form: x.form,
        sizeLabel: 'sizeLabel' in x ? x.sizeLabel : null,
        unavailable: 'unavailable' in x ? x.unavailable : null,
        materialCost: null,
        sawCost: null,
        chosen: x === base,
      })),
    ...(roughing
      ? {
          roughing: {
            technique: roughing.technique,
            label: ROUGHING_TECHNIQUE_LABEL[roughing.technique],
            source: roughing.source,
            defaultTechnique: roughing.defaultTechnique,
            fallback: roughing.fallback,
            options: roughing.options.map((x) => ({
              technique: x.technique,
              label: x.label,
              chosen: x.chosen,
              unavailable: x.unavailable,
              partsPerPlate: x.partsPerPlate,
              materialCost: x.materialCost,
              separation:
                x.separation &&
                x.separation.process === PERIMETER_MILLING &&
                x.separation.timeSec != null
                  ? {
                      ...x.separation,
                      timeSec: r3(x.separation.timeSec),
                      cost: mill?.operationCost(x.separation.timeSec) ?? null,
                    }
                  : x.separation
                    ? {
                        ...x.separation,
                        timeSec:
                          x.separation.timeSec != null ? r3(x.separation.timeSec) : null,
                      }
                    : null,
              bulkVolumeMm3:
                x.pieceVolumeMm3 != null && mill
                  ? r2(
                      stockExcess({
                        pieceMm3: x.pieceVolumeMm3,
                        partMm3: mill.partMm3,
                        featureRemovedMm3: mill.featureRemovedMm3,
                        facedMm3: x.pieceVolumeMm3 * mill.facedFraction,
                      }).excessMm3,
                    )
                  : null,
              processes: x.processes,
            })),
          },
        }
      : {}),
    saw: quote?.saw
      ? {
          machineName: quote.saw.machine,
          bundleBars: quote.saw.bundle.bars,
          bundleBasis: quote.saw.bundle.basis,
          cuttingRateMm2Min: quote.saw.cuttingRateMm2Min,
          cutSec: r3(quote.saw.cutS),
          feedSec: r3(quote.saw.feedS),
          loadSec: r3(quote.saw.loadPerPartS),
          unloadSec: r3(quote.saw.unloadS),
          cycleSec: r3(quote.saw.cycleS),
        }
      : null,
    sawMissing: quote?.saw
      ? null
      : o?.roughing
        ? PLATE_NOT_SAWN[o.roughing.technique]
        : cutOff === 'parting'
          ? PARTED_OFF
          : !plan.sawCosted
            ? SAW_NOT_COSTED
            : sawGap && 'reason' in sawGap
              ? sawGap.reason
              : plan.missing.join('; ') || 'no stock form holds the part',
    scrapCredit: {
      enabled: choice.scrapCredit,
      percent: plan.scrapCostPercent,
      credit: priced?.scrapCredit ?? 0,
    },
    partSource: choice.part.source,
    asSuppliedFaceIds: base
      ? asSuppliedFaces(base, choice.part, choice.faces)
      : { curvedWall: [], planarFace: [] },
    endFaceIds: choice.faces.endFaceIds,
    stockLabel: o ? stockLabelOf(o) : null,
    notes: [...choice.notes, ...(o?.notes ?? []), choice.remnant.source],
  };
}
