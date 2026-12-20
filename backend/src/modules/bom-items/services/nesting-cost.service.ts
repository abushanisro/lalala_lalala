import { Injectable, Logger } from '@nestjs/common';
import type { MHRRateInput } from '../costing/shared/core/cost-engine';
import { processChoiceConflict } from '../costing/shared/core/part-family-process-group';
import { SheetMetalLookupService } from '../costing/sheet-metal/lookup/sheet-metal-lookup.service';
import {
  EDGE_ALLOWANCE_MM,
  type NestingSheet,
  isTrueNestCostingCacheValid,
  trueNestInputFingerprint,
  computePartAllowanceMm,
  GROSS_USAGE_SPACING_PROCESS,
} from '../costing/sheet-metal/machine/sheet-metal-nesting.engine';
import {
  combineBlankNests,
  selectBestTrueNestCandidate,
} from '../costing/sheet-metal/machine/true-nest-costing.engine';
import type { FlatPatternBlank } from '../costing/sheet-metal/machine/flat-pattern-blanks';
import {
  chooseNestBlank,
  gridNest,
} from '../costing/sheet-metal/machine/nest-blank-source';
import type {
  TrueNestCandidate,
  TrueNestCostingSelection,
} from '../costing/sheet-metal/machine/true-nest-costing.engine';

import type { TrueNestResultDto } from '../dto/true-nest.dto';
import { CADAnalysisService } from './cad-analysis.service';

import { BOMItemsService } from '../bom-items.service';

export const TRUE_NEST_CACHE_KEY = 'trueNestCostingCache';

export interface NestBlankSource {
  outlinePointsMm: number[][];
  holesMm?: unknown;
  cacheKey: string;
}

const fromDrawing = (summary: Record<string, unknown>): boolean => {
  const source = summary.flatPatternOutlineSource;
  return typeof source === 'string' && (source.startsWith('drawing_') || source === 'dxf');
};

@Injectable()
export class NestingCostService {
  private readonly logger = new Logger(NestingCostService.name);

  constructor(
    private readonly items: BOMItemsService,
    private readonly smLookup: SheetMetalLookupService,
    private readonly cadAnalysisService: CADAnalysisService,
  ) {}

  private toNestHoles(
    raw: unknown,
  ): Array<{ cxMm: number; cyMm: number; diameterMm: number }> {
    if (!Array.isArray(raw)) return [];
    return (raw as any[])
      .map((h) => ({
        cxMm: Number(h?.cxMm ?? h?.cx_mm),
        cyMm: Number(h?.cyMm ?? h?.cy_mm),
        diameterMm: Number(h?.diameterMm ?? h?.diameter_mm),
      }))
      .filter(
        (h) =>
          Number.isFinite(h.cxMm) &&
          Number.isFinite(h.cyMm) &&
          Number.isFinite(h.diameterMm),
      );
  }

  async resolveNestingSheet(
    laserMachineName: string | null | undefined,
  ): Promise<(NestingSheet & { source: string; fromStandardSheet: boolean }) | null> {
    const machineSheet = await this.smLookup.getNominalSheetForMachine(laserMachineName);
    if (machineSheet)
      return {
        ...machineSheet,
        source: `Nominal sheet of "${laserMachineName}" (machine library)`,
        fromStandardSheet: false,
      };
    const standard = await this.smLookup.getStandardSheet();
    return standard
      ? {
          ...standard,
          source: 'Standard sheet (standardSheetWidth/Length)',
          fromStandardSheet: true,
        }
      : null;
  }

  async resolveNestCandidateSheets(
    laser: MHRRateInput | undefined,
    costedSheet: (NestingSheet & { source: string }) | null,
  ): Promise<Array<NestingSheet & { source: string }>> {
    const [standard, library] = await Promise.all([
      this.smLookup.getStandardSheet(),
      this.smLookup.getLaserNominalSheetSizes(),
    ]);
    const cap = (laser?.selection?.balanced?.candidate as any)?.capability;
    const bedX = Number(cap?.maxXMm),
      bedY = Number(cap?.maxYMm);
    const fitsBed = (s: NestingSheet) =>
      !(bedX > 0 && bedY > 0) ||
      (s.lengthMm <= bedX && s.widthMm <= bedY) ||
      (s.lengthMm <= bedY && s.widthMm <= bedX);
    const out = new Map<string, NestingSheet & { source: string }>();
    const add = (s: NestingSheet | null, source: string) => {
      if (s && fitsBed(s)) out.set(`${s.widthMm}x${s.lengthMm}`, { ...s, source });
    };
    add(standard, 'Standard sheet (standardSheetWidth/Length)');
    for (const s of library) add(s, 'Laser nominal sheet (machine library)');
    if (costedSheet)
      out.set(`${costedSheet.widthMm}x${costedSheet.lengthMm}`, costedSheet);
    return [...out.values()];
  }

  async resolveTrueShapeNestCosting(
    itemId: string,
    summary: any,
    netWeightKg: number,
    densityKgM3: number,
    thicknessMm: number,
    kerfMm: number,
    edgeMarginMm: number,
    userId: string,
    accessToken: string,
    sheet: NestingSheet,
    classification?: { family?: string | null; geometricFamily?: string | null },
    blank?: NestBlankSource,
  ): Promise<
    | { selection: TrueNestCostingSelection; reason?: undefined }
    | { selection: null; reason: string }
  > {
    const blanks: FlatPatternBlank[] | undefined = Array.isArray(
      summary?.flatPatternBlanks,
    )
      ? summary.flatPatternBlanks
      : undefined;
    if (!blank && blanks && blanks.length > 1) {
      return this.resolveMultiBlankNestCosting(
        itemId,
        blanks,
        netWeightKg,
        densityKgM3,
        thicknessMm,
        kerfMm,
        edgeMarginMm,
        userId,
        accessToken,
        sheet,
        summary,
      );
    }

    const outlinePointsMm = blank
      ? blank.outlinePointsMm
      : summary?.flatPatternOutlinePointsMm;
    if (!Array.isArray(outlinePointsMm) || outlinePointsMm.length < 3) {
      const conflict = processChoiceConflict(classification);
      return {
        selection: null,
        reason: blank
          ? 'the blank has no outline -- re-run Reanalyze'
          : conflict
            ? `no flat-pattern outline: ${conflict}`
            : 'no real flat-pattern outline available for this part yet -- re-run Reanalyze',
      };
    }

    const holesForFingerprint = blank ? blank.holesMm : summary?.flatPatternHolesMm;
    const cacheKey = blank?.cacheKey ?? TRUE_NEST_CACHE_KEY;
    const inputFingerprint = trueNestInputFingerprint({
      outlinePointsMm,
      holesMm: holesForFingerprint,
      thicknessMm,
      densityKgM3,
      netWeightKg,
    });

    const cache = summary?.[cacheKey];
    if (
      isTrueNestCostingCacheValid(cache, kerfMm, edgeMarginMm, inputFingerprint, sheet)
    ) {
      return {
        selection: {
          sheetWidthMm: cache.sheetWidthMm,
          sheetLengthMm: cache.sheetLengthMm,
          partsPerSheet: cache.partsPerSheet,
          sheetWeightKg: cache.sheetWeightKg,
          grossWeightPerPartKg: cache.grossWeightPerPartKg,
          utilisationPct: cache.utilizationPct,
        },
      };
    }

    const flightKey = `${itemId}|${cacheKey}|${inputFingerprint}|${kerfMm}|${edgeMarginMm}|${sheet.widthMm}x${sheet.lengthMm}`;
    const inFlight = this.trueNestInFlight.get(flightKey);
    if (inFlight) return inFlight;

    const flight = this.computeTrueShapeNestCosting(
      itemId,
      netWeightKg,
      densityKgM3,
      thicknessMm,
      kerfMm,
      edgeMarginMm,
      userId,
      accessToken,
      outlinePointsMm,
      holesForFingerprint,
      inputFingerprint,
      sheet,
      cacheKey,
    ).finally(() => this.trueNestInFlight.delete(flightKey));
    this.trueNestInFlight.set(flightKey, flight);
    return flight;
  }

  private async resolveMultiBlankNestCosting(
    itemId: string,
    blanks: FlatPatternBlank[],
    netWeightKg: number,
    densityKgM3: number,
    thicknessMm: number,
    kerfMm: number,
    edgeMarginMm: number,
    userId: string,
    accessToken: string,
    sheet: NestingSheet,
    summary: any,
  ): Promise<
    | { selection: TrueNestCostingSelection; reason?: undefined }
    | { selection: null; reason: string }
  > {
    const missing = blanks
      .map((b, i) => (b.outlinePointsMm && b.outlinePointsMm.length >= 3 ? null : i + 1))
      .filter((i): i is number => i !== null);
    if (missing.length > 0) {
      return {
        selection: null,
        reason: `this part is cut from ${blanks.length} blanks and blank ${missing.join(', ')} has no flat-pattern outline -- re-run Reanalyze`,
      };
    }
    const inputFingerprint = blanks
      .map((b) =>
        trueNestInputFingerprint({
          outlinePointsMm: b.outlinePointsMm!,
          holesMm: b.holesMm,
          thicknessMm,
          densityKgM3,
          netWeightKg,
        }),
      )
      .join('+');
    const cache = summary?.trueNestCostingCache;
    if (
      isTrueNestCostingCacheValid(cache, kerfMm, edgeMarginMm, inputFingerprint, sheet)
    ) {
      return {
        selection: {
          sheetWidthMm: cache.sheetWidthMm,
          sheetLengthMm: cache.sheetLengthMm,
          partsPerSheet: cache.partsPerSheet,
          sheetWeightKg: cache.sheetWeightKg,
          grossWeightPerPartKg: cache.grossWeightPerPartKg,
          utilisationPct: cache.utilizationPct,
        },
      };
    }
    const flightKey = `${itemId}|${inputFingerprint}|${kerfMm}|${edgeMarginMm}|${sheet.widthMm}x${sheet.lengthMm}`;
    const inFlight = this.trueNestInFlight.get(flightKey);
    if (inFlight) return inFlight;

    const flight = (async (): Promise<
      | { selection: TrueNestCostingSelection; reason?: undefined }
      | { selection: null; reason: string }
    > => {
      const perBlank: number[] = [];
      for (const [i, b] of blanks.entries()) {
        const { result, reason } = await this.cadAnalysisService.computeTrueNest({
          outlinePointsMm: b.outlinePointsMm!,
          holesMm: this.toNestHoles(b.holesMm),
          sheetWidthMm: sheet.widthMm,
          sheetLengthMm: sheet.lengthMm,
          quantity: 1,
          kerfMm,
          edgeMarginMm,
        });
        if (!result || result.partsPerSheet <= 0) {
          return {
            selection: null,
            reason: `true-shape nest failed for blank ${i + 1} of ${blanks.length} on the ${sheet.widthMm}x${sheet.lengthMm}mm sheet -- ${reason}`,
          };
        }
        perBlank.push(result.partsPerSheet);
      }
      const sheetWeightKg =
        ((sheet.widthMm * sheet.lengthMm * thicknessMm) / 1e9) * densityKgM3;
      const best = combineBlankNests(
        { sheetWidthMm: sheet.widthMm, sheetLengthMm: sheet.lengthMm, sheetWeightKg },
        perBlank,
        netWeightKg,
      );
      if (!best) {
        return {
          selection: null,
          reason: `a set of this part's ${blanks.length} blanks needs more than one ${sheet.widthMm}x${sheet.lengthMm}mm sheet`,
        };
      }
      await this.persistTrueNestCostingCache(
        itemId,
        best,
        kerfMm,
        edgeMarginMm,
        inputFingerprint,
        userId,
        accessToken,
        TRUE_NEST_CACHE_KEY,
      );
      this.logger.log(
        `[true-nest-costing] ${blanks.length} blanks on ${best.sheetWidthMm}x${best.sheetLengthMm}mm: ${perBlank.join('+')} per sheet, ` +
          `${best.partsPerSheet} sets/sheet, ${best.utilisationPct}% utilization for item ${itemId}`,
      );
      return { selection: best };
    })().finally(() => this.trueNestInFlight.delete(flightKey));
    this.trueNestInFlight.set(flightKey, flight);
    return flight;
  }

  private async persistTrueNestCostingCache(
    itemId: string,
    best: TrueNestCostingSelection,
    kerfMm: number,
    edgeMarginMm: number,
    inputFingerprint: string,
    userId: string,
    accessToken: string,
    cacheKey: string,
  ): Promise<void> {
    const fresh = await this.items.findOne(itemId, userId, accessToken);
    const freshFg = (fresh.featureGraph as any) ?? {};
    const freshSummary = freshFg.summary ?? {};
    await this.items.update(
      itemId,
      {
        featureGraph: {
          ...freshFg,
          summary: {
            ...freshSummary,
            [cacheKey]: {
              sheetWidthMm: best.sheetWidthMm,
              sheetLengthMm: best.sheetLengthMm,
              kerfMm,
              edgeMarginMm,
              partsPerSheet: best.partsPerSheet,
              utilizationPct: best.utilisationPct,
              sheetWeightKg: best.sheetWeightKg,
              grossWeightPerPartKg: best.grossWeightPerPartKg,
              cachedAt: new Date().toISOString(),
              inputFingerprint,
            },
          },
        },
      },
      userId,
      accessToken,
    );
  }

  private readonly trueNestInFlight = new Map<
    string,
    Promise<
      | { selection: TrueNestCostingSelection; reason?: undefined }
      | { selection: null; reason: string }
    >
  >();

  private async computeTrueShapeNestCosting(
    itemId: string,
    netWeightKg: number,
    densityKgM3: number,
    thicknessMm: number,
    kerfMm: number,
    edgeMarginMm: number,
    userId: string,
    accessToken: string,
    outlinePointsMm: number[][],
    rawHolesMm: unknown,
    inputFingerprint: string,
    sheet: NestingSheet,
    cacheKey: string,
  ): Promise<
    | { selection: TrueNestCostingSelection; reason?: undefined }
    | { selection: null; reason: string }
  > {
    const holesMm = this.toNestHoles(rawHolesMm);

    const candidates: TrueNestCandidate[] = [];
    const perCandidateReasons: string[] = [];
    for (const { widthMm: w, lengthMm: l } of [sheet]) {
      const { result, reason } = await this.cadAnalysisService.computeTrueNest({
        outlinePointsMm,
        holesMm,
        sheetWidthMm: w,
        sheetLengthMm: l,
        quantity: 1,
        kerfMm,
        edgeMarginMm,
      });
      if (result && result.partsPerSheet > 0) {
        const sheetWeightKg = ((w * l * thicknessMm) / 1e9) * densityKgM3;
        candidates.push({
          sheetWidthMm: w,
          sheetLengthMm: l,
          partsPerSheet: result.partsPerSheet,
          sheetWeightKg,
        });
      } else {
        perCandidateReasons.push(`${w}x${l}mm: ${reason}`);
      }
    }

    const best = selectBestTrueNestCandidate(candidates, netWeightKg);
    if (!best) {
      return {
        selection: null,
        reason: `true-shape nest failed on the ${sheet.widthMm}x${sheet.lengthMm}mm sheet -- ${perCandidateReasons.join('; ')}`,
      };
    }

    await this.persistTrueNestCostingCache(
      itemId,
      best,
      kerfMm,
      edgeMarginMm,
      inputFingerprint,
      userId,
      accessToken,
      cacheKey,
    );
    this.logger.log(
      `[true-nest-costing] selected ${best.sheetWidthMm}x${best.sheetLengthMm}mm: ${best.partsPerSheet} parts/sheet, ` +
        `${best.utilisationPct}% utilization for item ${itemId}`,
    );
    return { selection: best };
  }

  static readonly GROSS_USAGE_GAP_REASON =
    'Unable to calculate true-shape gross usage — verified flat pattern required';
  static readonly NO_SHEET_GAP =
    'No stock sheet on file — the selected laser has no nominal sheet size in the machine library and ' +
    'standardSheetWidth/standardSheetLength are missing from sm_reference_data.';
  static readonly PART_TOO_LARGE_FOR_SHEET =
    'The flat pattern does not fit the stock sheet in either orientation: material is costed as one part per whole sheet, not a nest.';
  static readonly PART_SPACING_GAP = `Nesting part spacing not staged: tblPartSpacing (migration 518) has no ${GROSS_USAGE_SPACING_PROCESS} row`;

  async resolveGrossUsageForCalculator(
    inputValues: Record<string, any>,
    ctx: { itemId?: string; userId: string; accessToken: string },
  ): Promise<Record<string, any>> {
    const GAP_REASON = NestingCostService.GROSS_USAGE_GAP_REASON;
    if (!ctx.itemId) return { _gapReason: GAP_REASON };

    const thicknessMm = Number(inputValues['Thickness'] ?? 0);
    const netWeightKg = Number(inputValues['Net Weight Per Part'] ?? 0);
    const densityKgM3 = Number(inputValues['Material Density'] ?? 0);
    const edgeMarginMm =
      inputValues['Edge Allowance'] != null
        ? Number(inputValues['Edge Allowance'])
        : EDGE_ALLOWANCE_MM;
    const batchQuantity =
      inputValues['Batch Quantity'] != null
        ? Number(inputValues['Batch Quantity'])
        : undefined;
    if (thicknessMm <= 0 || netWeightKg <= 0 || densityKgM3 <= 0) {
      return { _gapReason: GAP_REASON };
    }

    const item = await this.items.findOne(ctx.itemId, ctx.userId, ctx.accessToken);
    const summary = (item.featureGraph as any)?.summary ?? {};

    const kerfMm = computePartAllowanceMm(
      await this.smLookup.getPartSpacingTable(),
      thicknessMm,
    );
    if (kerfMm == null)
      return {
        _gapReason: GAP_REASON,
        _internalReason: NestingCostService.PART_SPACING_GAP,
      };
    const cached = summary?.trueNestCostingCache;
    const sheet: NestingSheet | null =
      Number(inputValues['Sheet Width']) > 0 && Number(inputValues['Sheet Length']) > 0
        ? {
            widthMm: Number(inputValues['Sheet Width']),
            lengthMm: Number(inputValues['Sheet Length']),
          }
        : cached?.sheetWidthMm > 0 && cached?.sheetLengthMm > 0
          ? { widthMm: cached.sheetWidthMm, lengthMm: cached.sheetLengthMm }
          : await this.resolveNestingSheet(null);
    if (!sheet)
      return { _gapReason: GAP_REASON, _internalReason: NestingCostService.NO_SHEET_GAP };
    const trueShape = await this.resolveTrueShapeNestCosting(
      ctx.itemId,
      summary,
      netWeightKg,
      densityKgM3,
      thicknessMm,
      kerfMm,
      edgeMarginMm,
      ctx.userId,
      ctx.accessToken,
      sheet,
      (item.featureGraph as any)?.classification,
    );
    if (!trueShape.selection) {
      return { _gapReason: GAP_REASON, _internalReason: trueShape.reason };
    }

    const best = trueShape.selection;
    const scrapWeightPerPartKg = Math.max(0, best.grossWeightPerPartKg - netWeightKg);
    const result: Record<string, any> = {
      'Nest Method': 'True Shape',
      'Part To Part Allowance': Math.round(kerfMm * 100) / 100,
      'Selected Sheet Width': best.sheetWidthMm,
      'Selected Sheet Length': best.sheetLengthMm,
      'Parts Per Sheet': best.partsPerSheet,
      'Sheet Weight': Math.round(best.sheetWeightKg * 1000) / 1000,
      'Gross Weight Per Part': Math.round(best.grossWeightPerPartKg * 1000) / 1000,
      'Scrap Weight Per Part': Math.round(scrapWeightPerPartKg * 1000) / 1000,
      Utilisation: best.utilisationPct,
    };
    if (typeof batchQuantity === 'number' && batchQuantity > 0) {
      const sheetsRequired = Math.ceil(batchQuantity / best.partsPerSheet);
      result['Sheets Required'] = sheetsRequired;
      result['Planned Parts'] = best.partsPerSheet * sheetsRequired;
      result['Excess Positions'] = best.partsPerSheet * sheetsRequired - batchQuantity;
      result['Actual Batch Gross Material'] =
        Math.round(sheetsRequired * best.sheetWeightKg * 1000) / 1000;
    }
    return result;
  }

  async getTrueNest(
    id: string,
    userId: string,
    accessToken: string,
    quantity: number,
    sheetWidthMm: number,
    sheetLengthMm: number,
    kerfMm?: number,
    edgeMarginMm?: number,
    blankIndex = 0,
  ): Promise<{ result: TrueNestResultDto | null; reason: string }> {
    const item = await this.items.findOne(id, userId, accessToken);
    const fg = item.featureGraph as any;
    const summary = fg?.summary ?? {};

    const conflict = processChoiceConflict(fg?.classification);
    const whyNoOutline = conflict
      ? `No flat pattern for this part: ${conflict}`
      : summary.flatPatternOutlineSource === 'unavailable'
        ? "The flat pattern's outline could not be built on the last analysis (the unfold's boundary did not close or did not reconcile)."
        : 'No flat-pattern outline is stored for this part.';
    const hf =
      (item.scenarioOverrides as Record<string, unknown> | null | undefined)
        ?.processGroup === 'Sheet Metal - Hydroforming'
        ? summary.hydroformGeometry?.blank
        : null;
    const num = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) ? v : null);
    const blanks: FlatPatternBlank[] | undefined =
      Array.isArray(summary.flatPatternBlanks) && summary.flatPatternBlanks.length > 1
        ? summary.flatPatternBlanks
        : undefined;
    const bendCount = num((summary as Record<string, unknown>).bendCount);
    const choice = chooseNestBlank({
      blanks,
      blankIndex,
      flatOutline: summary.flatPatternOutlinePointsMm,
      flatOutlineFromDrawing: fromDrawing(summary as Record<string, unknown>),
      flatHoles: this.toNestHoles(summary.flatPatternHolesMm),
      flatRect: {
        lengthMm: num(summary.flatPatternBoundingLengthMm),
        widthMm: num(summary.flatPatternBoundingWidthMm),
      },
      hydroformBlank: hf
        ? {
            outline: hf.outline_points_mm ?? null,
            lengthMm: num(hf.length_mm),
            widthMm: num(hf.width_mm),
          }
        : null,
      partSizesMm: [num(item.maxLength), num(item.maxWidth), num(item.maxHeight)],
      bendCount,
      whyNoOutline,
    });
    if (!choice)
      return {
        result: null,
        reason:
          bendCount === 0
            ? `${whyNoOutline} The part has no measured size either, so there is nothing to nest: the next analysis measures it, and it starts by itself.`
            : `${whyNoOutline} The part is not known to be flat, so its overall size is not its blank and it is not nested.`,
      };

    const { outlinePointsMm, holesMm } = choice;
    const { result: cadResult, reason: cadReason } =
      await this.cadAnalysisService.computeTrueNest({
        outlinePointsMm,
        holesMm,
        sheetWidthMm,
        sheetLengthMm,
        quantity,
        kerfMm,
        edgeMarginMm,
      });
    const common = {
      holesMm,
      outlineSource: choice.source,
      blankIndex: choice.blankIndex,
      blankCount: choice.blankCount,
    };
    if (!cadResult) {
      const grid = gridNest(
        outlinePointsMm,
        sheetWidthMm,
        sheetLengthMm,
        kerfMm ?? 0,
        edgeMarginMm ?? 0,
        quantity,
      );
      return {
        result: {
          ...common,
          holesMm: [],
          outlinePointsMm: grid.outlinePointsMm,
          sheetWidthMm,
          sheetLengthMm,
          partsPerSheet: grid.partsPerSheet,
          placements: grid.placements,
          utilizationPct: grid.utilizationPct,
          sheetsRequired: grid.sheetsRequired,
          capped: grid.capped,
          placementSource: 'rectangle_grid',
          outlineNote: [
            choice.note,
            `The cad-engine could not nest it (${cadReason}), so it is placed on a grid of its rectangle.`,
          ]
            .filter(Boolean)
            .join(' '),
        },
        reason: '',
      };
    }

    return {
      result: {
        ...common,
        outlinePointsMm,
        sheetWidthMm: cadResult.sheetWidthMm,
        sheetLengthMm: cadResult.sheetLengthMm,
        partsPerSheet: cadResult.partsPerSheet,
        placements: cadResult.placements,
        utilizationPct: cadResult.utilizationPct,
        sheetsRequired: cadResult.sheetsRequired,
        capped: cadResult.capped,
        outlineNote: choice.note,
        placementSource: 'cad_engine',
      },
      reason: '',
    };
  }
}
