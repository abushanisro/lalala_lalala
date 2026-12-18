import { Injectable } from '@nestjs/common';
import { evictOldestIfFull } from '../../../../common/cache/bounded-map';

import { loadStockMachiningCalculatorSpec } from './calculators/stock-machining-calculator-spec';
import {
  PERIMETER_MILLING,
  perimeterCutOperation,
  perimeterCutterMissing,
  type PerimeterCutter,
} from './perimeter-cut';
import {
  plateCutRequests,
  plateCutStocks,
  type PlateCutPrice,
  type PlateCutRequest,
} from './plate-cutting';
import {
  buildStockMachiningQuote,
  STOCK_MACHINING_CLASS,
  STOCK_MACHINING_PROCESS_GROUP,
  type StockCutOff,
  type StockMachiningQuote,
  type StockMaterialRecord,
} from './stock-machining-route';
import { DatabaseService } from '../../../../common/database/database.service';
import {
  escapeLikePattern,
  quoteFilterValue,
} from '../../../../common/db/postgrest-filter';
import { CalculatorCatalogService } from '../../services/calculator-catalog.service';
import { lineToLocal } from '../casting/sand/sand-cost';
import { SandMachineService } from '../casting/sand/sand-machine.service';
import { readStagedReference } from '../casting/sand/sand-reference.service';
import { stockPriceFormOf, type StockPriceForm } from '../machining/stock-price';
import { preferredCutCode } from '../shared/core/cut-code';
import {
  resolveScenarioStockAllowanceMm,
  resolveScenarioStockForm,
  resolveScenarioStockRemnantMm,
  resolveScenarioStockRoughingTechnique,
  resolveScenarioStockScrapCredit,
  resolveScenarioStockSnap,
} from '../shared/physics/scenario-overrides';
import {
  PLATE_OUTLINE_MISSING,
  plateOutlineOf,
  type PlateOutline,
} from '../stock/plate-outline';
import {
  isDropoffStock,
  perimeterMilledStock,
  PLATE_CUT_PROCESSES,
  ROUGHING_TECHNIQUE_LABEL,
  ROUGHING_TECHNIQUES,
  roughedOption,
  roughingReference,
  roughingTechniqueOf,
  type DropoffStock,
  type DropoffStockResult,
  type PlateCutProcess,
  type RoughingTechnique,
} from '../stock/plate-roughing';
import { stockPartOf, type StockFaces, type StockPartInput } from '../stock/stock-part';
import { stockReference, type StockReference } from '../stock/stock-reference';
import { BAR_END_REMNANT_MM, BAR_END_REMNANT_SOURCE } from '../stock/stock-research';
import {
  isStockOption,
  selectStock,
  STOCK_FORM_LABEL,
  type StockForm,
  type StockOption,
  type StockPart,
  type StockSelection,
} from '../stock/stock-selection';
import { unitSystemFor, type UnitSystem } from '../stock/stock-sizing';

import type { DbClient } from '../../../../common/db/postgrest-client';
import type { ProcessLineCost } from '../../dto/cost-breakdown.dto';
import type { CostContext } from '../casting/casting-finishing';
import type { SandMachine } from '../casting/sand/sand-machines';
import type { SandReference } from '../casting/sand/sand-reference';
import type { OperationLine } from '../machining/operation/operation-sequencer';
import type { ReferenceCalculatorDef } from '../shared/calculators/reference-calculator';

export const STOCK_MACHINING_SOURCE_VERSION = '2026-Stock-Machining';
const MATERIALS_LOOKUP = 'materialsBandSaw';

export interface StockMachiningSettings {
  form: StockForm | null;
  allowanceMm: number | null;
  snap: boolean | null;
  remnantMm: number | null;
  scrapCredit: boolean | null;
  roughingTechnique: RoughingTechnique | null;
}

export function stockMachiningSettings(
  overrides: Record<string, unknown> | null | undefined,
): StockMachiningSettings {
  return {
    form: resolveScenarioStockForm(overrides),
    allowanceMm: resolveScenarioStockAllowanceMm(overrides),
    snap: resolveScenarioStockSnap(overrides),
    remnantMm: resolveScenarioStockRemnantMm(overrides),
    scrapCredit: resolveScenarioStockScrapCredit(overrides),
    roughingTechnique: resolveScenarioStockRoughingTechnique(overrides),
  };
}

export interface StockMachiningChoice {
  ref: SandReference;
  stock: StockReference;
  part: StockPart;
  faces: StockFaces;
  outline: PlateOutline | null;
  unitSystem: UnitSystem;
  remnant: { mm: number; source: string };
  scrapCredit: boolean;
  scrapRecovery: { percent: number; source: string };
  settings: StockMachiningSettings;
  selection: Readonly<Record<StockCutOff, StockSelection>>;
  notes: string[];
}

export function chooseStockMachining(input: {
  ref: SandReference;
  stock: StockReference;
  location: string;
  part: StockPartInput;
  overrides: Record<string, unknown> | null | undefined;
}): { choice: StockMachiningChoice | null; missing: string[] } {
  const { part, faces, note } = stockPartOf(input.part);
  if (!part)
    return {
      choice: null,
      missing: [
        "the part's size (its bounding box: the part is measured by its analysis, which starts by itself)",
      ],
    };
  const settings = stockMachiningSettings(input.overrides);
  const unitSystem = unitSystemFor(input.location);
  const remnant =
    settings.remnantMm != null
      ? { mm: settings.remnantMm, source: 'the bar end set in the Cost Guide (mm)' }
      : input.stock.barEndMm != null
        ? {
            mm: input.stock.barEndMm,
            source: `Stock Machining variable stockBarEndRemnant for ${input.location} (mm)`,
          }
        : { mm: BAR_END_REMNANT_MM, source: BAR_END_REMNANT_SOURCE };
  const scrapRecovery =
    input.stock.scrapRecoveryPercent != null
      ? {
          percent: input.stock.scrapRecoveryPercent,
          source: `Stock Machining variable scrapRecoveryPercent for ${input.location} (%)`,
        }
      : {
          percent: 100,
          source: `No scrap recovery staged for ${input.location}: the whole scrap weight is credited`,
        };
  const select = (cutOff: StockCutOff) =>
    selectStock(
      part,
      input.stock,
      {
        unitSystem,
        cutOff,
        remnantMm: remnant.mm,
        allowanceMm: settings.allowanceMm,
        snap: settings.snap,
      },
      settings.form,
    );
  return {
    choice: {
      ref: input.ref,
      stock: input.stock,
      part,
      faces,
      outline: plateOutlineOf(input.part.machiningStock),
      unitSystem,
      remnant,
      scrapCredit: settings.scrapCredit ?? input.stock.scrapCredit,
      scrapRecovery,
      settings,
      selection: { saw: select('saw'), parting: select('parting') },
      notes: note ? [note] : [],
    },
    missing: [],
  };
}

export interface StockMachiningMaterialInput {
  name: string;
  cutCode: number | null;
  densityKgM3: number | null;
  scrapCostPercent: number | null;
  pricePerKgUsd: Partial<Record<StockPriceForm, number>>;
  priceBorrowedFrom?: Partial<Record<StockPriceForm, string>>;
  record?: StockMaterialRecord | null;
}

export interface StockOptionCost {
  form: StockForm;
  sizeLabel: string | null;
  unavailable: string | null;
  materialCost: number | null;
  sawCost: number | null;
  chosen: boolean;
}

export interface PlateCutOptionCost {
  process: PlateCutProcess;
  chosen: boolean;
  unavailable: string | null;
  machineClass: string | null;
  machineName: string | null;
  partsPerPlate: number | null;
  materialCost: number | null;
  cutCost: number | null;
}

export interface RoughingOptionCost {
  technique: RoughingTechnique;
  label: string;
  chosen: boolean;
  unavailable: string | null;
  partsPerPlate: number | null;
  materialCost: number | null;
  pieceVolumeMm3: number | null;
  separation: {
    process: string;
    machineClass: string | null;
    machineName: string | null;
    cost: number | null;
    timeSec: number | null;
  } | null;
  processes: PlateCutOptionCost[];
}

export interface PricedRoughing {
  technique: RoughingTechnique;
  source: 'cost_guide' | 'default';
  defaultTechnique: RoughingTechnique;
  fallback: string | null;
  options: RoughingOptionCost[];
  millOps: OperationLine[];
  warnings: string[];
}

export interface RoughingPricing {
  cutter: PerimeterCutter;
  cuts: readonly PlateCutPrice[];
}

export interface PricedStock {
  cutOff: StockCutOff;
  selection: StockSelection;
  quote: StockMachiningQuote | null;
  lines: ProcessLineCost[];
  materialCost: number | null;
  scrapCredit: number;
  options: StockOptionCost[];
  roughing: PricedRoughing | null;
}

const isPlateForm = (o: StockOption) => o.form === 'plate' || o.form === 'billet';

export function priceStockMachining(input: {
  choice: StockMachiningChoice;
  calculators: Readonly<Record<string, ReferenceCalculatorDef>>;
  sawCosted: boolean;
  saws: readonly SandMachine[];
  material: StockMachiningMaterialInput;
  location: string;
  batchSize: number;
  usdToLocal: number;
  costContext: CostContext;
  roughing?: RoughingPricing | null;
}): Record<StockCutOff, PricedStock> {
  const { choice, material, usdToLocal } = input;
  const local = (usd: number | null) => (usd == null ? null : usd * usdToLocal);
  const quoteOf = (
    cutOff: StockCutOff,
    option: Parameters<typeof buildStockMachiningQuote>[0]['option'],
  ) => {
    const priceForm = stockPriceFormOf(option.form);
    return buildStockMachiningQuote({
      ref: choice.ref,
      stock: choice.stock,
      calculators: input.calculators,
      saws: input.saws,
      part: choice.part,
      option,
      cutOff,
      sawCosted: input.sawCosted,
      material: {
        name: material.name,
        cutCode: material.cutCode,
        densityKgM3: material.densityKgM3,
        scrapCostPercent: material.scrapCostPercent,
        record: material.record ?? null,
        pricePerKgUsd: priceForm ? (material.pricePerKgUsd[priceForm] ?? null) : null,
        priceSource:
          priceForm && material.priceBorrowedFrom?.[priceForm]
            ? `${material.name}: no ${STOCK_FORM_LABEL[priceForm]} price at ${input.location}, so that of ${material.priceBorrowedFrom[priceForm]}, its closest material priced there`
            : `${material.name}: its ${STOCK_FORM_LABEL[priceForm ?? option.form]} price at ${input.location} (Raw Materials)`,
      },
      remnant: choice.remnant,
      scrapCredit: choice.scrapCredit,
      scrapRecovery: choice.scrapRecovery,
      batchSize: input.batchSize,
      costContext: input.costContext,
      endFaceIds: choice.faces.endFaceIds,
    });
  };
  const sawLines = (quote: StockMachiningQuote) =>
    quote.lines.map((l) => (usdToLocal === 1 ? l : lineToLocal(l, usdToLocal)));

  const roughingOf = (
    base: StockOption,
    pricing: RoughingPricing,
  ): {
    quoted: StockOption;
    quote: StockMachiningQuote;
    lines: ProcessLineCost[];
    roughing: PricedRoughing;
  } => {
    const sizes = choice.stock.preferredSizes[choice.unitSystem];
    const as = (d: DropoffStock) => roughedOption(base, d, choice.stock, sizes);
    const option = (
      technique: RoughingTechnique,
      rest: Partial<RoughingOptionCost>,
    ): RoughingOptionCost => ({
      technique,
      label: ROUGHING_TECHNIQUE_LABEL[technique],
      chosen: false,
      unavailable: null,
      partsPerPlate: null,
      materialCost: null,
      pieceVolumeMm3: null,
      separation: null,
      processes: [],
      ...rest,
    });

    const bulkQuote = quoteOf('saw', base);
    const saw = bulkQuote.lines[0];
    const bulk = option('all_bulk_milling', {
      partsPerPlate: base.stock.partsPerStock,
      materialCost: local(bulkQuote.material.costUsd),
      pieceVolumeMm3: base.blank.volumeMm3,
      separation: {
        process: 'Band Saw',
        machineClass: STOCK_MACHINING_CLASS.saw,
        machineName: bulkQuote.saw?.machine ?? null,
        cost: saw && !saw.physicsGap ? local(saw.totalCost) : null,
        timeSec: bulkQuote.saw?.cycleS ?? null,
      },
    });

    const { reference, missing } = roughingReference(choice.ref);
    const noData = reference
      ? null
      : `the staged Stock Machining data lacks ${missing.join(', ')}`;
    const cutter = pricing.cutter;
    const cutterMissing = perimeterCutterMissing(cutter, input.calculators);
    const milledStock: DropoffStockResult = !choice.outline
      ? { unavailable: PLATE_OUTLINE_MISSING }
      : !reference
        ? { unavailable: noData! }
        : cutterMissing
          ? { unavailable: cutterMissing }
          : perimeterMilledStock({
              option: base,
              part: choice.part,
              outline: choice.outline,
              stock: choice.stock,
              reference,
              cutterDiameterMm: cutter.finishing!.toolDiameterMm,
            });
    const perimeterCut = isDropoffStock(milledStock)
      ? perimeterCutOperation({
          calculators: input.calculators,
          outlinePerimeterMm: milledStock.piece.perimeterMm,
          plateThicknessMm: milledStock.piece.thicknessMm,
          finishing: cutter.finishing!,
          matClass: cutter.matClass,
          machinabilityFactor: cutter.machinabilityFactor,
          slotting: cutter.slotting!,
        })
      : null;
    const milledQuote =
      isDropoffStock(milledStock) && !perimeterCut?.missing
        ? quoteOf('saw', as(milledStock))
        : null;
    const milled =
      isDropoffStock(milledStock) && milledQuote
        ? option('perimeter_milling_dropoff', {
            partsPerPlate: milledStock.nest.partsPerPlate,
            materialCost: local(milledQuote.material.costUsd),
            pieceVolumeMm3: milledStock.piece.volumeMm3,
            separation: {
              process: PERIMETER_MILLING,
              machineClass: null,
              machineName: null,
              cost: null,
              timeSec: perimeterCut!.timeSec,
            },
          })
        : option('perimeter_milling_dropoff', {
            unavailable: isDropoffStock(milledStock)
              ? `the perimeter cut is not timed: ${perimeterCut!.missing}`
              : milledStock.unavailable,
          });

    const cutStocks = plateCutStocks(choice);
    const cutQuotes = new Map<
      PlateCutProcess,
      { stock: DropoffStock; quote: StockMachiningQuote; price: PlateCutPrice }
    >();
    const processes = PLATE_CUT_PROCESSES.map((process): PlateCutOptionCost => {
      const stock = cutStocks.byProcess[process];
      const price = pricing.cuts.find((c) => c.process === process);
      const none = (unavailable: string): PlateCutOptionCost => ({
        process,
        chosen: false,
        unavailable,
        machineClass: null,
        machineName: null,
        partsPerPlate: null,
        materialCost: null,
        cutCost: null,
      });
      if (!stock) return none(cutStocks.reason ?? 'not priced');
      if (!isDropoffStock(stock)) return none(stock.unavailable);
      if (!price || price.cost == null)
        return none(price?.unavailable ?? 'no cutting engine priced it');
      const quote = quoteOf('saw', as(stock));
      cutQuotes.set(process, { stock, quote, price });
      return {
        process,
        chosen: false,
        unavailable: null,
        machineClass: price.machineClass,
        machineName: price.machineName,
        partsPerPlate: stock.nest.partsPerPlate,
        materialCost: local(quote.material.costUsd),
        cutCost: price.cost,
      };
    });
    const partCost = (p: PlateCutOptionCost) => (p.materialCost ?? 0) + (p.cutCost ?? 0);
    const cheapest = processes
      .filter((p) => p.unavailable == null)
      .reduce<PlateCutOptionCost | null>(
        (best, p) => (best == null || partCost(p) < partCost(best) ? p : best),
        null,
      );
    const cut = cheapest ? cutQuotes.get(cheapest.process)! : null;
    const cutOption =
      cheapest && cut
        ? option('plate_cutting_dropoff', {
            partsPerPlate: cheapest.partsPerPlate,
            materialCost: cheapest.materialCost,
            pieceVolumeMm3: cut.stock.piece.volumeMm3,
            separation: {
              process: cheapest.process,
              machineClass: cheapest.machineClass,
              machineName: cheapest.machineName,
              cost: cheapest.cutCost,
              timeSec: cut.price.lines.reduce((sec, l) => sec + l.cycleTimeMin * 60, 0),
            },
            processes: processes.map((p) =>
              p === cheapest ? { ...p, chosen: true } : p,
            ),
          })
        : option('plate_cutting_dropoff', {
            unavailable:
              cutStocks.reason ??
              `no plate cutting process can be priced (${processes.map((p) => `${p.process}: ${p.unavailable}`).join('; ')})`,
            processes: cutStocks.reason ? [] : processes,
          });

    const fromData = roughingTechniqueOf(choice.stock.roughingTechnique);
    const defaultTechnique = fromData ?? 'all_bulk_milling';
    const wanted = choice.settings.roughingTechnique ?? defaultTechnique;
    const source = choice.settings.roughingTechnique
      ? ('cost_guide' as const)
      : ('default' as const);
    const all = {
      all_bulk_milling: bulk,
      perimeter_milling_dropoff: milled,
      plate_cutting_dropoff: cutOption,
    };
    const technique = all[wanted].unavailable == null ? wanted : 'all_bulk_milling';
    const fallback =
      technique !== wanted
        ? `${source === 'cost_guide' ? "The Cost Guide's" : "The data's default"} roughing technique, ${ROUGHING_TECHNIQUE_LABEL[wanted]}, is not available: ${all[wanted].unavailable}. ` +
          `${ROUGHING_TECHNIQUE_LABEL.all_bulk_milling} is quoted.`
        : !fromData && !choice.settings.roughingTechnique
          ? `The data's defaultRoughingTechnique is not a technique the engine prices: ${ROUGHING_TECHNIQUE_LABEL.all_bulk_milling} is quoted.`
          : null;
    const quotedStock =
      technique === 'perimeter_milling_dropoff'
        ? (milledStock as DropoffStock)
        : technique === 'plate_cutting_dropoff'
          ? cut!.stock
          : null;
    const quote =
      technique === 'perimeter_milling_dropoff'
        ? milledQuote!
        : technique === 'plate_cutting_dropoff'
          ? cut!.quote
          : bulkQuote;
    return {
      quoted: quotedStock ? as(quotedStock) : base,
      quote,
      lines:
        technique === 'plate_cutting_dropoff'
          ? cut!.price.lines.map((l) => ({ ...l, stockStep: true }))
          : sawLines(quote),
      roughing: {
        technique,
        source,
        defaultTechnique,
        fallback,
        options: ROUGHING_TECHNIQUES.map((t) => ({ ...all[t], chosen: t === technique })),
        millOps: technique === 'perimeter_milling_dropoff' ? [perimeterCut!] : [],
        warnings: technique === 'plate_cutting_dropoff' ? cut!.price.warnings : [],
      },
    };
  };

  const priced = (cutOff: StockCutOff): PricedStock => {
    const selection = choice.selection[cutOff];
    const base = selection.chosen;
    const techniques =
      cutOff === 'saw' && input.roughing && base && isPlateForm(base)
        ? roughingOf(base, input.roughing)
        : null;
    let chosen: StockMachiningQuote | null = techniques?.quote ?? null;
    const options = selection.options.map((o): StockOptionCost => {
      if (!isStockOption(o))
        return {
          form: o.form,
          sizeLabel: null,
          unavailable: o.unavailable,
          materialCost: null,
          sawCost: null,
          chosen: false,
        };
      const isChosen = o === base;
      const quote = isChosen && techniques ? techniques.quote : quoteOf(cutOff, o);
      if (isChosen) chosen = quote;
      const saw = quote.lines[0];
      return {
        form: o.form,
        sizeLabel: isChosen && techniques ? techniques.quoted.sizeLabel : o.sizeLabel,
        unavailable: null,
        materialCost: local(quote.material.costUsd),
        sawCost: saw && !saw.physicsGap ? local(saw.totalCost) : null,
        chosen: isChosen,
      };
    });
    const quote = chosen as StockMachiningQuote | null;
    return {
      cutOff,
      selection: techniques ? { ...selection, chosen: techniques.quoted } : selection,
      quote,
      lines: techniques ? techniques.lines : quote ? sawLines(quote) : [],
      materialCost: local(quote?.material.costUsd ?? null),
      scrapCredit: (quote?.material.creditUsd ?? 0) * usdToLocal,
      options,
      roughing: techniques?.roughing ?? null,
    };
  };
  return { saw: priced('saw'), parting: priced('parting') };
}

type MaterialRow = Readonly<Record<string, unknown>>;
const finite = (v: unknown): number | null =>
  v == null || v === '' || !Number.isFinite(Number(v)) ? null : Number(v);
const sameName = (a: unknown, b: string) =>
  typeof a === 'string' && a.trim().toLowerCase() === b.trim().toLowerCase();

export function stockMaterialRow(
  rows: readonly MaterialRow[],
  names: readonly (string | null | undefined)[],
): MaterialRow | null {
  const wanted = names.filter(
    (n): n is string => typeof n === 'string' && n.trim() !== '',
  );
  return (
    rows.find((r) =>
      wanted.some((n) => sameName(r['Name'], n) || sameName(r['Source Name'], n)),
    ) ?? null
  );
}

export interface StockMachiningCostRequest {
  client: DbClient;
  accessToken: string;
  location: string;
  choice: StockMachiningChoice;
  sawCosted: boolean;
  material: {
    name: string;
    grade: string | null;
    densityKgM3: number | null;
    pricePerKgUsd: Partial<Record<StockPriceForm, number>>;
    priceBorrowedFrom?: Partial<Record<StockPriceForm, string>>;
    record?: StockMaterialRecord | null;
  };
  batchSize: number;
  usdToLocal: number;
  costContext: CostContext;
  roughing?: {
    cutter: PerimeterCutter;
    priceCuts: (cuts: readonly PlateCutRequest[]) => Promise<PlateCutPrice[]>;
  };
}

export interface StockMachiningCostResult {
  stock: Readonly<Record<StockCutOff, PricedStock>> | null;
  material: { cutCode: number | null; scrapCostPercent: number | null } | null;
  missing: string[];
  warnings: string[];
}

export const MAX_LOCATIONS_KEPT = 32;

@Injectable()
export class StockMachiningCostService {
  constructor(
    private readonly database: DatabaseService,
    private readonly machines: SandMachineService,
    private readonly catalog: CalculatorCatalogService,
  ) {}

  private readonly cached = new Map<
    string,
    { ref: SandReference; stock: StockReference }
  >();

  async reference(location: string): Promise<{
    reference: { ref: SandReference; stock: StockReference } | null;
    missing: string[];
  }> {
    const held = this.cached.get(location);
    if (held) return { reference: held, missing: [] };
    const read = await readStagedReference(
      this.database,
      STOCK_MACHINING_SOURCE_VERSION,
      STOCK_MACHINING_PROCESS_GROUP,
      1114,
      location,
    );
    if (!read.reference) return { reference: null, missing: read.missing };
    const rules = stockReference(read.reference);
    if (!rules.reference) return { reference: null, missing: rules.missing };
    const reference = { ref: read.reference, stock: rules.reference };
    evictOldestIfFull(this.cached, MAX_LOCATIONS_KEPT);
    this.cached.set(location, reference);
    return { reference, missing: [] };
  }

  async choose(req: {
    location: string;
    part: StockPartInput;
    overrides: Record<string, unknown> | null | undefined;
  }): Promise<{ choice: StockMachiningChoice | null; missing: string[] }> {
    const { reference, missing } = await this.reference(req.location);
    if (!reference) return { choice: null, missing };
    return chooseStockMachining({
      ...reference,
      location: req.location,
      part: req.part,
      overrides: req.overrides,
    });
  }

  async materialFacts(
    client: DbClient,
    ref: SandReference,
    names: readonly (string | null | undefined)[],
  ): Promise<{ cutCode: number | null; scrapCostPercent: number | null }> {
    const own = stockMaterialRow(ref.table(MATERIALS_LOOKUP), names);
    const wanted = [
      ...new Set(
        names
          .filter((n): n is string => typeof n === 'string' && n.trim() !== '')
          .map((n) => n.trim()),
      ),
    ];
    let cutCode: number | null = null;
    if (wanted.length) {
      const { data, error } = await client
        .from('raw_materials')
        .select('cut_code, material_group')
        .or(
          wanted
            .flatMap((n) => [
              `name.ilike.${quoteFilterValue(escapeLikePattern(n))}`,
              `grade.ilike.${quoteFilterValue(escapeLikePattern(n))}`,
            ])
            .join(','),
        )
        .not('cut_code', 'is', null)
        .limit(100);
      if (!error) {
        cutCode = preferredCutCode(
          ((data ?? []) as { cut_code: unknown; material_group: unknown }[]).map((r) => ({
            cutCode: finite(r.cut_code),
            group: r.material_group == null ? null : String(r.material_group),
          })),
        );
      }
    }
    return {
      cutCode: cutCode ?? finite(own?.['Cut Code']),
      scrapCostPercent: finite(own?.['Scrap Cost Percent (%)']),
    };
  }

  async price(req: StockMachiningCostRequest): Promise<StockMachiningCostResult> {
    const { choice } = req;
    const [calculators, saws, facts] = await Promise.all([
      this.catalog.loadStockMachiningCalculators(req.accessToken),
      req.sawCosted
        ? this.machines
            .getMachinesByClass(req.client, [STOCK_MACHINING_CLASS.saw], req.location)
            .then((byClass) => byClass[STOCK_MACHINING_CLASS.saw] ?? [])
        : [],
      this.materialFacts(req.client, choice.ref, [req.material.name, req.material.grade]),
    ]);
    const absent = loadStockMachiningCalculatorSpec()
      .calculators.filter((c) => c.migration == null && !(c.name in calculators))
      .map((c) => c.name);
    if (absent.length) {
      return {
        stock: null,
        material: facts,
        warnings: [],
        missing: [
          `the Stock Machining calculators are not in the database (run migration 1116): ${absent.slice(0, 3).join(', ')}${absent.length > 3 ? ', ...' : ''}`,
        ],
      };
    }
    const warnings: string[] = [];
    if (req.sawCosted && saws.length === 0)
      warnings.push(
        `HR Rates has no band saws (class ${STOCK_MACHINING_CLASS.saw}) for ${req.location}: the Band Saw is not costed.`,
      );
    const cuts = req.roughing ? plateCutRequests(choice) : [];
    const roughing = req.roughing
      ? {
          cutter: req.roughing.cutter,
          cuts: cuts.length ? await req.roughing.priceCuts(cuts) : [],
        }
      : null;
    const stock = priceStockMachining({
      choice,
      calculators,
      sawCosted: req.sawCosted,
      saws,
      location: req.location,
      batchSize: req.batchSize,
      usdToLocal: req.usdToLocal,
      costContext: req.costContext,
      material: {
        name: req.material.name,
        densityKgM3: req.material.densityKgM3,
        pricePerKgUsd: req.material.pricePerKgUsd,
        priceBorrowedFrom: req.material.priceBorrowedFrom,
        record: req.material.record ?? null,
        ...facts,
      },
      roughing,
    });
    return { stock, material: facts, missing: [], warnings };
  }
}
