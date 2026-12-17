import { BadRequestException, Injectable, NotFoundException } from '@nestjs/common';

import { DrawingReadingsService, type DrawingSizesResult } from './drawing-readings.service';
import { geometryStateOf, modelAgainstDrawing, type PartGeometry } from './geometry-state';
import { BOMItemsService } from '../bom-items/bom-items.service';
import { FeatureToleranceService } from '../bom-items/services/feature-tolerance.service';
import { FileStorageService } from '../bom-items/services/file-storage.service';
import { BomItemReanalysisService } from '../bom-items/services/bom-item-reanalysis.service';

import type { AiCaller } from '../../common/ai/ai-budget.service';
import type { BOMItemResponseDto } from '../bom-items/dto/bom-item-response.dto';

/**
 * Reads the stored drawing of a part that has no 3D model, keeps the reading with the part (tolerances, holes, overall form, then its
 * machined features and open questions) and measures the part from it (BomItemReanalysisService). It spends the caller's AI budget.
 */
@Injectable()
export class PartDrawingReadService {
  constructor(
    private readonly readings: DrawingReadingsService,
    private readonly items: BOMItemsService,
    private readonly files: FileStorageService,
    private readonly tolerances: FeatureToleranceService,
    private readonly reanalysis: BomItemReanalysisService,
  ) {}

  /** Where the part's geometry comes from (geometry-state.ts), from its own files. A part of another organization is "not found". */
  async geometryOf(id: string, caller: Pick<AiCaller, 'userId' | 'accessToken'>): Promise<PartGeometry> {
    const part = await this.items.findOne(id, caller.userId, caller.accessToken);
    const state = geometryStateOf(part);
    // Only a part with both has two sizes to compare: the drawing's is the form its kept reading states.
    if (state.state !== 'native' || !part.file2dPath) return { ...state, modelAgainstDrawing: null };
    const reading = await this.tolerances.drawingReadingView(id, caller.accessToken);
    return { ...state, modelAgainstDrawing: modelAgainstDrawing(part, reading?.shape) };
  }

  /** Both readings, kept, then the measurement: the part's Refresh when its drawing was never read, or was read by an older reader. */
  async readAndMeasure(id: string, caller: AiCaller): Promise<BOMItemResponseDto> {
    const { buffer, name } = await this.drawingOf(id, caller);
    const { reading, sheets } = await this.readings.read({ buffer, originalname: name }, caller);
    await this.tolerances.keepDrawingReading(id, reading, caller.accessToken);
    await this.tolerances.keepMachiningReading(id, await this.readings.readMachining({ buffer }, caller, reading, sheets), caller.accessToken);
    return this.reanalysis.reanalyze(id, caller.userId, caller.accessToken);
  }

  /**
   * The machining reading alone, on the reading already kept (the New page keeps the first reading as it creates the part), kept, then the
   * part measured with its features. Says how many features and open questions were read.
   */
  async readMachiningAndMeasure(id: string, caller: AiCaller): Promise<{ features: number; questions: number; leftOut: number }> {
    const { buffer } = await this.drawingOf(id, caller);
    const view = await this.tolerances.drawingReadingView(id, caller.accessToken);
    if (!view) throw new BadRequestException({ code: 'drawing_not_read', message: "The part's drawing has not been read: read it before its machined features." });
    const kept = await this.tolerances.keepMachiningReading(id, await this.readings.readMachining({ buffer }, caller, view), caller.accessToken);
    await this.reanalysis.reanalyze(id, caller.userId, caller.accessToken);
    return kept;
  }

  /** The overall size the part most likely has, worked out from its stored drawing: offered when costing it again asks for its size. */
  async estimateSizes(id: string, caller: AiCaller): Promise<DrawingSizesResult> {
    const { buffer } = await this.drawingOf(id, caller);
    return this.readings.estimateSizes({ buffer }, caller);
  }

  private async drawingOf(id: string, caller: AiCaller): Promise<{ buffer: Buffer; name: string }> {
    const item = await this.items.findOne(id, caller.userId, caller.accessToken);
    if (item.file3dPath || item.fileStepPath || item.fileBoardPath) {
      throw new BadRequestException('The part has a 3D model or board files: it is measured from them, not from its drawing.');
    }
    if (!item.file2dPath) throw new BadRequestException('The part has no drawing to read.');
    const buffer = await this.files.download(item.file2dPath);
    if (!buffer) throw new NotFoundException("This part's drawing is not in file storage. Upload it again on the part.");
    return { buffer, name: item.file2dPath.split('/').pop() ?? 'drawing.pdf' };
  }
}
