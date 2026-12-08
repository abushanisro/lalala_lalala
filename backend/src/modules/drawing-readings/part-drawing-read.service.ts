import { BadRequestException, Injectable, NotFoundException } from '@nestjs/common';

import { DrawingReadingsService } from './drawing-readings.service';
import { BOMItemsService } from '../bom-items/bom-items.service';
import { BomItemReanalysisService } from '../bom-items/services/bom-item-reanalysis.service';
import { FeatureToleranceService } from '../bom-items/services/feature-tolerance.service';
import { FileStorageService } from '../bom-items/services/file-storage.service';

import type { AiCaller } from '../../common/ai/ai-budget.service';
import type { BOMItemResponseDto } from '../bom-items/dto/bom-item-response.dto';

/**
 * Reads the stored drawing of a part that has no 3D model, keeps the reading with the part (tolerances, holes, overall form) and measures
 * the part from it (BomItemReanalysisService). For a part whose kept reading is older than the form being kept. It spends the caller's AI budget.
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

  async readAndMeasure(id: string, caller: AiCaller): Promise<BOMItemResponseDto> {
    const item = await this.items.findOne(id, caller.userId, caller.accessToken);
    if (item.file3dPath || item.fileStepPath || item.fileBoardPath) {
      throw new BadRequestException('The part has a 3D model or board files: it is measured from them, not from its drawing.');
    }
    if (!item.file2dPath) throw new BadRequestException('The part has no drawing to read.');
    const buffer = await this.files.download(item.file2dPath);
    if (!buffer) throw new NotFoundException("This part's drawing is not in file storage. Upload it again on the part.");
    const name = item.file2dPath.split('/').pop() ?? 'drawing.pdf';
    const { reading } = await this.readings.read({ buffer, originalname: name }, caller);
    await this.tolerances.keepDrawingReading(id, reading, caller.accessToken);
    return this.reanalysis.reanalyze(id, caller.userId, caller.accessToken);
  }
}
