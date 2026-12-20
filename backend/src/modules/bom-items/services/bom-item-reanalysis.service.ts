import {
  BadRequestException,
  Injectable,
  Logger,
  NotFoundException,
  Optional,
  ServiceUnavailableException,
} from '@nestjs/common';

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
import {
  drawingAnalysis,
  familyOfForm,
  knownWeightOf,
  measureDrawing,
  sheetMeasureOf,
  sheetShapeOf,
  type KnownWeight,
} from '../../drawing-readings/drawing-measure';
import { MACHINED_FAMILY_HINT } from '../costing/shared/core/part-family-process-group';
import {
  PcbBoardAnalysisService,
  type PcbGeometrySummary,
} from '../costing/pcb/board-graph/pcb-board-analysis.service';
import { BOMItemResponseDto } from '../dto/bom-item-response.dto';
import { UpdateBOMItemDto } from '../dto/bom-items.dto';

const measuredOrZero = (v: unknown): number =>
  typeof v === 'number' && Number.isFinite(v) && v > 0 ? v : 0;
const uploadedName = (path: string): string =>
  (path.split('/').pop() ?? path).replace(/^(\d{10,}_)+/, '');

export interface FittedItems {
  model: string;
  part: string;
  items: FittedItem[];
}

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
    @Optional() private readonly materials?: MaterialResolutionService,
  ) {}

  async reanalyze(
    id: string,
    userId: string,
    token: string,
    runId?: string,
  ): Promise<BOMItemResponseDto> {
    const bomItem = await this.bomItemsService.findOne(id, userId, token);

    if (!bomItem.file3dPath && !bomItem.fileStepPath && !bomItem.fileBoardPath) {
      if (bomItem.file2dPath) return this.storeDrawingOnly(bomItem, userId, token);
      throw new BadRequestException(
        "No 3D file, drawing or board files found for this item — upload a STEP file, its drawing or the board's Gerber set first",
      );
    }

    const board = bomItem.fileBoardPath
      ? await this.boards.measure(
          bomItem.fileBoardPath,
          await this.storedFile(bomItem.fileBoardPath, 'board files'),
        )
      : null;
    if (!bomItem.file3dPath && !bomItem.fileStepPath && board)
      return this.storeBoardOnly(id, board, userId, token);

    let analysisPath = bomItem.fileStepPath ?? bomItem.file3dPath!;
    let fileBuffer = await this.storedFile(analysisPath, '3D model');
    if (!bomItem.fileStepPath && convertibleFormatOf(uploadedName(analysisPath))) {
      const projectId = await this.bomItemsService.getProjectIdForBOM(
        bomItem.bomId,
        token,
      );
      const kept = await this.modelFiles.store(
        {
          fieldname: 'file3d',
          originalname: uploadedName(analysisPath),
          encoding: '7bit',
          mimetype: 'application/octet-stream',
          size: fileBuffer.length,
          buffer: fileBuffer,
        },
        userId,
        projectId,
        id,
      );
      await this.bomItemsService.update(id, kept, userId, token);
      analysisPath = kept.fileStepPath ?? kept.file3dPath;
      fileBuffer = await this.storedFile(analysisPath, '3D model');
    }

    let fitted: FittedItems | null = null;
    if (/\.(stp|step)$/i.test(analysisPath)) {
      const own = await this.modelFiles
        .partOfAssembly(uploadedName(analysisPath), fileBuffer)
        .catch((failure: unknown) => {
          this.logger.warn(
            `The products of ${id}'s model could not be read, so it is analysed as one shape: ${failure instanceof Error ? failure.message : String(failure)}`,
          );
          return null;
        });
      if (own) {
        const projectId = await this.bomItemsService.getProjectIdForBOM(
          bomItem.bomId,
          token,
        );
        const kept = await this.modelFiles.store(
          {
            fieldname: 'file3d',
            originalname: uploadedName(analysisPath),
            encoding: '7bit',
            mimetype: 'application/step',
            size: own.bytes.length,
            buffer: own.bytes,
          },
          userId,
          projectId,
          id,
        );
        analysisPath = kept.fileStepPath ?? kept.file3dPath;
        fileBuffer = own.bytes;
        fitted = { model: analysisPath, part: own.name, items: own.fitted };
        const graph = (bomItem.featureGraph ?? {}) as {
          summary?: Record<string, unknown>;
        };
        await this.bomItemsService.update(
          id,
          {
            ...kept,
            featureGraph: {
              ...graph,
              summary: { ...(graph.summary ?? {}), fittedItems: fitted },
            },
          },
          userId,
          token,
        );
        this.logger.log(
          `${id}'s model was an assembly: it keeps its own part (${own.fitted.reduce((n, item) => n + item.quantity, 0)} fitted items left out)`,
        );
      }
    }
    const fittedBefore = (
      bomItem.featureGraph as
        { summary?: { fittedItems?: FittedItems } } | null | undefined
    )?.summary?.fittedItems;
    fitted ??= fittedBefore?.model === analysisPath ? fittedBefore : null;

    const fileName = analysisPath.split('/').pop() ?? 'model.stp';
    const chosenProcessGroup = (
      bomItem.scenarioOverrides as Record<string, unknown> | undefined
    )?.['processGroup'];
    const familyHint = this.autoFillService.familyHintForProcessGroup(
      typeof chosenProcessGroup === 'string' ? chosenProcessGroup : undefined,
    );
    const pullDirection = (await this.pullDirections.get(id, token)).axis;
    const result = await this.autoFillService.analyzeAndSuggest(
      fileBuffer,
      fileName,
      userId,
      token,
      undefined,
      false,
      familyHint,
      pullDirection ?? undefined,
      runId,
    );

    const geo = result.geometry;
    const sug = result.suggestions;

    const priorNestCache = (bomItem.featureGraph as any)?.summary?.trueNestCostingCache;
    const featureGraph = {
      ...(result.featureGraph as any),
      [ANALYSED_MODEL_KEY]: analysisPath,
    };
    const carried = {
      ...(priorNestCache ? { trueNestCostingCache: priorNestCache } : {}),
      ...(board ? { pcbGeometry: board } : {}),
      ...(fitted ? { fittedItems: fitted } : {}),
    };
    const featureGraphWithNestCache = Object.keys(carried).length
      ? { ...featureGraph, summary: { ...(featureGraph?.summary ?? {}), ...carried } }
      : featureGraph;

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

  private storeBoardOnly(
    id: string,
    board: PcbGeometrySummary,
    userId: string,
    token: string,
  ): Promise<BOMItemResponseDto> {
    const outline = (board.graph['outline'] ?? {}) as {
      lengthMm?: number;
      widthMm?: number;
    };
    const [length, width] = [Number(outline.lengthMm), Number(outline.widthMm)];
    const updateData: UpdateBOMItemDto = {
      featureGraph: { summary: { pcbGeometry: board } },
      ...(length > 0 &&
        width > 0 && {
          maxLength: Math.max(length, width),
          maxWidth: Math.min(length, width),
        }),
    };
    return this.bomItemsService.update(id, updateData, userId, token);
  }

  private async knownWeight(
    item: BOMItemResponseDto,
    statedG: number | null,
    token: string,
  ): Promise<KnownWeight | null> {
    const known = knownWeightOf(item.scenarioOverrides, statedG);
    if (!known) return null;
    return {
      ...known,
      densityKgM3: await this.densityKgM3(item, token),
      materialGrade: (item.materialGrade ?? '').trim() || null,
    };
  }

  async densityKgM3(
    item: Pick<BOMItemResponseDto, 'materialGrade' | 'familyClassification'>,
    token: string,
  ): Promise<number | null> {
    const grade = (item.materialGrade ?? '').trim() || null;
    const density =
      grade && this.materials
        ? await this.materials
            .resolveDensityKgM3(token, grade, item.familyClassification ?? 'unknown')
            .catch(() => null)
        : null;
    return density != null && density > 0 ? density : null;
  }

  private async storeDrawingOnly(
    item: BOMItemResponseDto,
    userId: string,
    token: string,
  ): Promise<BOMItemResponseDto> {
    const reading = await this.drawings.drawingReadingView(item.id, token);
    if (!reading) {
      throw new BadRequestException({
        code: 'drawing_not_read',
        message:
          "The part has no 3D model and its drawing has not been read, so it cannot be measured. Read the drawing on the New page, or upload the part's STEP file.",
      });
    }
    const chosen = (item.scenarioOverrides as Record<string, unknown> | undefined)
      ?.processGroup;
    const hint = this.autoFillService.familyHintForProcessGroup(
      typeof chosen === 'string' ? chosen : undefined,
    );
    const sheetReading = hint === 'sheet_metal' ? reading.sheet : null;
    const shape = sheetShapeOf(reading.shape, sheetReading);
    const measured = shape
      ? measureDrawing(
          shape,
          reading.holes,
          reading.features,
          await this.knownWeight(item, reading.weightG, token),
        )
      : null;
    const measure = measured ? sheetMeasureOf(measured, sheetReading) : null;
    if (!measure) {
      throw new BadRequestException({
        code: 'drawing_not_read',
        message:
          "The part has no 3D model and its drawing does not dimension the part's overall form, so its volume and surface area cannot be worked out. Upload the part's STEP file, or a drawing that dimensions it.",
      });
    }
    const family =
      !hint || hint === MACHINED_FAMILY_HINT || hint === 'two_model'
        ? hint && measure.shape.kind !== 'turned'
          ? 'milled'
          : familyOfForm(measure.shape)
        : hint;
    const { featureGraph, holeCount } = drawingAnalysis(measure, family, sheetReading);
    const summary = featureGraph.summary as Record<string, unknown>;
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
      ...(sheet
        ? {
            sheetThicknessMm: sheet.thicknessMm,
            bendCount: Number(summary.bendCount ?? 0),
            pierceCount: Number(summary.pierceCount ?? holeCount),
            flatPatternAreaMm2: measuredOrZero(summary.flatPatternAreaMm2),
            cutLengthMm: measuredOrZero(summary.cutLengthMm),
          }
        : {}),
    };
    return this.bomItemsService.update(item.id, updateData, userId, token);
  }

  private async storedFile(
    path: string,
    what: '3D model' | '2D drawing' | 'board files',
  ): Promise<Buffer> {
    let bytes: Buffer | null;
    try {
      bytes = await this.fileStorageService.download(path);
    } catch (err: unknown) {
      this.logger.error(
        `[reanalyze] could not read ${path} from storage: ${err instanceof Error ? err.message : String(err)}`,
      );
      throw new ServiceUnavailableException(
        `The file storage could not be reached to read this part's ${what}. Try again in a moment.`,
      );
    }
    if (bytes === null) {
      this.logger.warn(`[reanalyze] ${path} is named by the part but not in storage`);
      throw new NotFoundException(
        `This part's ${what} (${uploadedName(path)}) is not in file storage, so it cannot be analysed. Upload the file again on the part.`,
      );
    }
    return bytes;
  }

  async analyzeDrawing(
    id: string,
    userId: string,
    token: string,
  ): Promise<BOMItemResponseDto> {
    const bomItem = await this.bomItemsService.findOne(id, userId, token);
    if (!bomItem.file2dPath) {
      throw new BadRequestException(
        'No 2D drawing found for this item — upload a PDF drawing first',
      );
    }
    if (!bomItem.file2dPath.toLowerCase().endsWith('.pdf')) {
      throw new BadRequestException(
        'Drawing intelligence extraction requires a vector PDF (text extraction, not OCR) — this file is not a PDF',
      );
    }
    const fileBuffer = await this.storedFile(bomItem.file2dPath, '2D drawing');
    const drawingResult = await this.autoFillService.analyzeDrawing(
      fileBuffer,
      bomItem.partNumber,
    );
    return this.bomItemsService.update(
      id,
      { drawingIntelligence: drawingResult as unknown as Record<string, any> },
      userId,
      token,
    );
  }
}
