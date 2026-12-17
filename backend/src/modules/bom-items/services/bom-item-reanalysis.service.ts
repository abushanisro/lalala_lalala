import { BadRequestException, Injectable, Logger, NotFoundException, Optional, ServiceUnavailableException } from '@nestjs/common';

import { ANALYSED_MODEL_KEY } from '../analysis-status';
import { BOMItemsService } from '../bom-items.service';
import type { FittedItem } from '../../../common/cad-conversion/part-of-assembly';
import { AutoFillService } from './auto-fill.service';
import { FileStorageService } from './file-storage.service';
import { FeatureToleranceService } from './feature-tolerance.service';
import { MaterialResolutionService } from './material-resolution.service';
import { PartModelFileService } from './part-model-file.service';
import { PlasticPullDirectionService } from './plastic-pull-direction.service';
import { convertibleFormatOf } from '../../cad-uploads/check-upload';
import { drawingAnalysis, familyOfForm, knownWeightOf, measureDrawing, type KnownWeight } from '../../drawing-readings/drawing-measure';
import { MACHINED_FAMILY_HINT } from '../costing/shared/core/part-family-process-group';
import { PcbBoardAnalysisService, type PcbGeometrySummary } from '../costing/pcb/board-graph/pcb-board-analysis.service';
import { BOMItemResponseDto } from '../dto/bom-item-response.dto';
import { UpdateBOMItemDto } from '../dto/bom-items.dto';

/** The name the file was uploaded with: the stored name carries one or two upload timestamps in front of it. */
const uploadedName = (path: string): string => (path.split('/').pop() ?? path).replace(/^(\d{10,}_)+/, '');

/**
 * The items of a part's model file that are not the part (feature_graph.summary.fittedItems): the file was an assembly of the part
 * and the hardware fitted to it, and the part kept its own body. `model` is the file the part kept, `part` its product's name.
 */
export interface FittedItems { model: string; part: string; items: FittedItem[] }

/** Runs the CAD analysis (and the drawing's) on an item's stored files and stores the result on the item. Used by the analysis run (Apply Scenario) and by a changed pull direction. */
@Injectable()
export class BomItemReanalysisService {
  private readonly logger = new Logger(BomItemReanalysisService.name);

  constructor(
    private readonly bomItemsService: BOMItemsService,
    private readonly fileStorageService: FileStorageService,
    private readonly autoFillService: AutoFillService,
    private readonly modelFiles: PartModelFileService,
    private readonly pullDirections: PlasticPullDirectionService,
    private readonly boards: PcbBoardAnalysisService,
    private readonly drawings: FeatureToleranceService,
    // The density of the part's material, for a finished weight that is known (storeDrawingOnly).
    @Optional() private readonly materials?: MaterialResolutionService,
  ) {}

  /** `runId` names the CAD analysis so a caller can follow it while it runs (AutoFillService.cadAnalysisProgress). */
  async reanalyze(id: string, userId: string, token: string, runId?: string): Promise<BOMItemResponseDto> {
    const bomItem = await this.bomItemsService.findOne(id, userId, token);

    if (!bomItem.file3dPath && !bomItem.fileStepPath && !bomItem.fileBoardPath) {
      // A part with only its 2D drawing is measured from the sizes the drawing states: no 3D model is made from a drawing.
      if (bomItem.file2dPath) return this.storeDrawingOnly(bomItem, userId, token);
      throw new BadRequestException('No 3D file, drawing or board files found for this item — upload a STEP file, its drawing or the board\'s Gerber set first');
    }

    // A board set (Gerber, drill, Pick Place) is measured by the CAD engine's board routes; the measurement goes into the analysis
    // beside the 3D model's, or is the analysis when the part has no model.
    const board = bomItem.fileBoardPath
      ? await this.boards.measure(bomItem.fileBoardPath, await this.storedFile(bomItem.fileBoardPath, 'board files'))
      : null;
    if (!bomItem.file3dPath && !bomItem.fileStepPath && board) return this.storeBoardOnly(id, board, userId, token);

    // Prefer the original STEP (full OCC topology) over the browser-viewable STL
    let analysisPath = bomItem.fileStepPath ?? bomItem.file3dPath!;
    let fileBuffer = await this.storedFile(analysisPath, '3D model');
    // A part that holds only an STL mesh or a Parasolid file (put on it before such files were converted on the way in): the STEP
    // is made from it now and kept as the part's model, so the part is analysed, shown and costed from the same solid from here on.
    if (!bomItem.fileStepPath && convertibleFormatOf(uploadedName(analysisPath))) {
      const projectId = await this.bomItemsService.getProjectIdForBOM(bomItem.bomId, token);
      const kept = await this.modelFiles.store(
        { fieldname: 'file3d', originalname: uploadedName(analysisPath), encoding: '7bit', mimetype: 'application/octet-stream', size: fileBuffer.length, buffer: fileBuffer },
        userId, projectId, id,
      );
      await this.bomItemsService.update(id, kept, userId, token);
      analysisPath = kept.fileStepPath ?? kept.file3dPath;
      fileBuffer = await this.storedFile(analysisPath, '3D model');
    }

    // A STEP of the part with its hardware fitted (inserts, pins) is an assembly: the part keeps its own body as its model, so it is
    // shown, analysed and costed as the part it is, and what was fitted is kept beside the analysis (part-of-assembly.ts). An engine
    // that cannot say leaves the file as it is: the part is still analysed.
    let fitted: FittedItems | null = null;
    if (/\.(stp|step)$/i.test(analysisPath)) {
      const own = await this.modelFiles.partOfAssembly(uploadedName(analysisPath), fileBuffer).catch((failure: unknown) => {
        this.logger.warn(`The products of ${id}'s model could not be read, so it is analysed as one shape: ${failure instanceof Error ? failure.message : String(failure)}`);
        return null;
      });
      if (own) {
        const projectId = await this.bomItemsService.getProjectIdForBOM(bomItem.bomId, token);
        const kept = await this.modelFiles.store(
          { fieldname: 'file3d', originalname: uploadedName(analysisPath), encoding: '7bit', mimetype: 'application/step', size: own.bytes.length, buffer: own.bytes },
          userId, projectId, id,
        );
        analysisPath = kept.fileStepPath ?? kept.file3dPath;
        fileBuffer = own.bytes;
        fitted = { model: analysisPath, part: own.name, items: own.fitted };
        // What was fitted is written with the file it was read from, in the one update: the reduced file no longer says it, so an
        // analysis of the part that starts before this one has stored its result (another instance, the part's open page) must find it
        // on the part. Kept only beside this analysis, it was lost to such a run (2026-12-16).
        const graph = (bomItem.featureGraph ?? {}) as { summary?: Record<string, unknown> };
        await this.bomItemsService.update(id, { ...kept, featureGraph: { ...graph, summary: { ...(graph.summary ?? {}), fittedItems: fitted } } }, userId, token);
        this.logger.log(`${id}'s model was an assembly: it keeps its own part (${own.fitted.reduce((n, item) => n + item.quantity, 0)} fitted items left out)`);
      }
    }
    // What was fitted is of the model file it was read from: kept through a later analysis of the same file, gone with another file.
    const fittedBefore = (bomItem.featureGraph as { summary?: { fittedItems?: FittedItems } } | null | undefined)?.summary?.fittedItems;
    fitted ??= fittedBefore?.model === analysisPath ? fittedBefore : null;

    const fileName = analysisPath.split('/').pop() ?? 'model.stp';
    // Re-analyse as the process the user chose (Create/Edit BOM Item's
    // Process field, persisted as scenario_overrides.processGroup). Without
    // this, every re-analysis re-ran the geometric classifier alone and
    // overwrote a Die Casting part's feature graph with machining features.
    const chosenProcessGroup = (bomItem.scenarioOverrides as Record<string, unknown> | undefined)?.['processGroup'];
    const familyHint = this.autoFillService.familyHintForProcessGroup(
      typeof chosenProcessGroup === 'string' ? chosenProcessGroup : undefined,
    );
    // The engineer's pull direction, when it applies to this file: the analysis is run along it (the engine chooses otherwise).
    const pullDirection = (await this.pullDirections.get(id, token)).axis;
    // Not forced: the engine keeps each analysis under the model's bytes, the family, the pull axis and its own code, so the same question is
    // answered from the kept result and anything that could change the answer is worked again (cad-engine shared/kept_results.py).
    const result = await this.autoFillService.analyzeAndSuggest(fileBuffer, fileName, userId, token, undefined, false, familyHint, pullDirection ?? undefined, runId);

    // analyzeAndSuggest throws (503 engine unreachable / 422 file rejected)
    // when the CAD engine did not analyse the file, so nothing below ever
    // overwrites a stored analysis with non-engine geometry.

    const geo = result.geometry;
    const sug = result.suggestions;

    // Carry the true-shape nest result across the re-analysis.
    //
    // analyzeAndSuggest builds featureGraph.summary as a fresh object, so this
    // cache used to be destroyed on every Reanalyze. An uncached resolve then
    // walked 5 candidate sheets sequentially against cad-engine's single-threaded
    // /nest (13-30s per sheet on real parts), and BOTH cost-summary and
    // route-comparison resolve it, concurrently, on the very next page load —
    // which is what made those two requests hang until the client gave up.
    //
    // Safe to carry because validity is no longer "the summary was not
    // rewritten": isTrueNestCostingCacheValid now also requires the cache's
    // inputFingerprint to match the geometry it is being reused for, so a
    // re-analysis that genuinely changed the flat pattern, thickness, density
    // or volume produces a different fingerprint and the stale entry is refused
    // rather than reused. A no-op re-analysis keeps its valid result.
    const priorNestCache = (bomItem.featureGraph as any)?.summary?.trueNestCostingCache;
    // The analysis says which model file it is of: a part whose model is replaced is then analysed again (analysisOfAnotherModel).
    const featureGraph = { ...(result.featureGraph as any), [ANALYSED_MODEL_KEY]: analysisPath };
    const carried = { ...(priorNestCache ? { trueNestCostingCache: priorNestCache } : {}), ...(board ? { pcbGeometry: board } : {}), ...(fitted ? { fittedItems: fitted } : {}) };
    const featureGraphWithNestCache = Object.keys(carried).length
      ? { ...featureGraph, summary: { ...(featureGraph?.summary ?? {}), ...carried } }
      : featureGraph;

    // Sync all geometry + classification fields, not just featureGraph.
    // material / materialGrade are intentionally excluded — those come from 2D drawing analysis and user input.
    const updateData: UpdateBOMItemDto = {
      featureGraph: featureGraphWithNestCache as object,
      holeCount: geo.holeCount,
      bendCount: geo.bendCount,
      cutLengthMm: geo.cutLengthMm,
      sheetThicknessMm: geo.sheetThicknessMm,
      pierceCount: geo.pierceCount,
      flatPatternAreaMm2: geo.flatPatternAreaMm2,
      ...(geo.weight > 0 && { weight: geo.weight }),
      ...(geo.volume > 0 && { volume: geo.volume }),
      ...(geo.surfaceArea > 0 && { surfaceArea: geo.surfaceArea }),
      ...(geo.boundingBox.length > 0 && { maxLength: geo.boundingBox.length }),
      ...(geo.boundingBox.width > 0 && { maxWidth: geo.boundingBox.width }),
      ...(geo.boundingBox.height > 0 && { maxHeight: geo.boundingBox.height }),
      ...(sug.familyClassification && { familyClassification: sug.familyClassification }),
      ...(sug.familyConfidence != null && { familyConfidence: sug.familyConfidence }),
    };

    return this.bomItemsService.update(id, updateData, userId, token);
  }

  /**
   * A part with board files and no 3D model: its analysis is the board set's measurement. The board's outline is the part's length
   * and width (its thickness is not in a Gerber set).
   */
  private storeBoardOnly(id: string, board: PcbGeometrySummary, userId: string, token: string): Promise<BOMItemResponseDto> {
    const outline = (board.graph['outline'] ?? {}) as { lengthMm?: number; widthMm?: number };
    const [length, width] = [Number(outline.lengthMm), Number(outline.widthMm)];
    const updateData: UpdateBOMItemDto = {
      featureGraph: { summary: { pcbGeometry: board } },
      ...(length > 0 && width > 0 && { maxLength: Math.max(length, width), maxWidth: Math.min(length, width) }),
    };
    return this.bomItemsService.update(id, updateData, userId, token);
  }

  /**
   * A part with a 2D drawing and no 3D model: its analysis is the drawing measured by hand (drawing-measure.ts), the volume, surface area,
   * size and holes worked from the overall form and holes the drawing's reading states. The family is the chosen process's (a machining
   * process: turned for a turned form, else milled), else the form's. A drawing that does not dimension the part's overall form cannot be
   * measured: that is said, and nothing is stored.
   */
  /**
   * The finished weight known for a part with only its drawing: what a person entered for it, else what the drawing states, with the
   * density of the part's material when it has one. Null when no weight is known. A density that cannot be read leaves the weight unused.
   */
  private async knownWeight(item: BOMItemResponseDto, statedG: number | null, token: string): Promise<KnownWeight | null> {
    const known = knownWeightOf(item.scenarioOverrides, statedG);
    if (!known) return null;
    const grade = (item.materialGrade ?? '').trim() || null;
    const density = grade && this.materials
      ? await this.materials.resolveDensityKgM3(token, grade, item.familyClassification ?? 'unknown').catch(() => null)
      : null;
    return { ...known, densityKgM3: density != null && density > 0 ? density : null, materialGrade: grade };
  }

  private async storeDrawingOnly(item: BOMItemResponseDto, userId: string, token: string): Promise<BOMItemResponseDto> {
    const reading = await this.drawings.drawingReadingView(item.id, token);
    if (!reading) {
      throw new BadRequestException({ code: 'drawing_not_read', message: "The part has no 3D model and its drawing has not been read, so it cannot be measured. Read the drawing on the New page, or upload the part's STEP file." });
    }
    const measure = reading.shape ? measureDrawing(reading.shape, reading.holes, reading.features, await this.knownWeight(item, reading.weightG, token)) : null;
    if (!measure) {
      throw new BadRequestException({ code: 'drawing_not_read', message: "The part has no 3D model and its drawing does not dimension the part's overall form, so its volume and surface area cannot be worked out. Upload the part's STEP file, or a drawing that dimensions it." });
    }
    const chosen = (item.scenarioOverrides as Record<string, unknown> | undefined)?.['processGroup'];
    const hint = this.autoFillService.familyHintForProcessGroup(typeof chosen === 'string' ? chosen : undefined);
    const family = !hint || hint === MACHINED_FAMILY_HINT || hint === 'two_model'
      ? (hint && measure.shape.kind !== 'turned' ? 'milled' : familyOfForm(measure.shape))
      : hint;
    const { featureGraph, holeCount } = drawingAnalysis(measure, family);
    const sheet = measure.shape.kind === 'sheet' ? measure.shape : null;
    const updateData: UpdateBOMItemDto = {
      featureGraph,
      holeCount,
      volume: measure.volumeMm3,
      surfaceArea: measure.surfaceAreaMm2,
      maxLength: measure.box.lengthMm,
      maxWidth: measure.box.widthMm,
      maxHeight: measure.box.heightMm,
      familyClassification: family,
      familyConfidence: 1,
      ...(sheet ? {
        sheetThicknessMm: sheet.thicknessMm, bendCount: 0, pierceCount: holeCount,
        flatPatternAreaMm2: Number((featureGraph['summary'] as Record<string, unknown>)['flatPatternAreaMm2']),
        cutLengthMm: Number((featureGraph['summary'] as Record<string, unknown>)['cutLengthMm']),
      } : {}),
    };
    return this.bomItemsService.update(item.id, updateData, userId, token);
  }

  /**
   * The item's stored file. A file the row names but storage does not hold is a state the user can act on (upload it again), so
   * it says that, and which file, instead of "failed to download". A storage outage is not the user's to fix: it is reported as one.
   * The size limit is enforced when a file is uploaded (FileStorageService), so a stored file is within it.
   */
  private async storedFile(path: string, what: '3D model' | '2D drawing' | 'board files'): Promise<Buffer> {
    let bytes: Buffer | null;
    try {
      bytes = await this.fileStorageService.download(path);
    } catch (err: unknown) {
      this.logger.error(`[reanalyze] could not read ${path} from storage: ${err instanceof Error ? err.message : String(err)}`);
      throw new ServiceUnavailableException(`The file storage could not be reached to read this part's ${what}. Try again in a moment.`);
    }
    if (bytes === null) {
      this.logger.warn(`[reanalyze] ${path} is named by the part but not in storage`);
      throw new NotFoundException(
        `This part's ${what} (${uploadedName(path)}) is not in file storage, so it cannot be analysed. Upload the file again on the part.`,
      );
    }
    return bytes;
  }

  /** Reads the title block, thread callouts and tolerances of the stored 2D drawing (a vector PDF) and stores them on the item. */
  async analyzeDrawing(id: string, userId: string, token: string): Promise<BOMItemResponseDto> {
    const bomItem = await this.bomItemsService.findOne(id, userId, token);
    if (!bomItem.file2dPath) {
      throw new BadRequestException('No 2D drawing found for this item — upload a PDF drawing first');
    }
    if (!bomItem.file2dPath.toLowerCase().endsWith('.pdf')) {
      throw new BadRequestException('Drawing intelligence extraction requires a vector PDF (text extraction, not OCR) — this file is not a PDF');
    }
    const fileBuffer = await this.storedFile(bomItem.file2dPath, '2D drawing');
    const drawingResult = await this.autoFillService.analyzeDrawing(fileBuffer, bomItem.partNumber);
    return this.bomItemsService.update(id, { drawingIntelligence: drawingResult as unknown as Record<string, any> }, userId, token);
  }
}
