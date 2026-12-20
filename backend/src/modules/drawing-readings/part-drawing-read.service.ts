import { BadRequestException, Injectable, NotFoundException } from '@nestjs/common';

import { promisify } from 'node:util';
import { gunzip } from 'node:zlib';

import { dxfFlatOf, flatPatternsOf } from './drawing-pages.engine';
import {
  DrawingReadingsService,
  type DrawingSizesResult,
} from './drawing-readings.service';
import {
  DRAWING_SHEET_METAL_VERSION,
  bendCountOf,
  chooseFlat,
  GENERATED_DXF_SUFFIX,
  customerDxfPath,
  type KeptSheetReading,
  type SheetFlatSource,
} from './drawing-sheet-metal';
import {
  geometryStateOf,
  modelAgainstDrawing,
  type PartGeometry,
} from './geometry-state';
import { BOMItemsService } from '../bom-items/bom-items.service';
import { UpdateBOMItemDto } from '../bom-items/dto/bom-items.dto';
import { BomItemReanalysisService } from '../bom-items/services/bom-item-reanalysis.service';
import { FeatureToleranceService } from '../bom-items/services/feature-tolerance.service';
import { FileStorageService } from '../bom-items/services/file-storage.service';

import type { AiCaller } from '../../common/ai/ai-budget.service';
import type { BOMItemResponseDto } from '../bom-items/dto/bom-item-response.dto';

const gunzipped = promisify(gunzip);

export interface SheetMetalReadResult {
  flat: SheetFlatSource | null;
  flatWhy: string;
  weightAgrees: boolean | null;
  bends: number;
  inserts: number;
  otherWork: number;
  dxf: boolean;
}

@Injectable()
export class PartDrawingReadService {
  constructor(
    private readonly readings: DrawingReadingsService,
    private readonly items: BOMItemsService,
    private readonly files: FileStorageService,
    private readonly tolerances: FeatureToleranceService,
    private readonly reanalysis: BomItemReanalysisService,
  ) {}

  async geometryOf(
    id: string,
    caller: Pick<AiCaller, 'userId' | 'accessToken'>,
  ): Promise<PartGeometry> {
    const part = await this.items.findOne(id, caller.userId, caller.accessToken);
    const state = geometryStateOf(part);
    if (state.state !== 'native' || !part.file2dPath)
      return { ...state, modelAgainstDrawing: null };
    const reading = await this.tolerances.drawingReadingView(id, caller.accessToken);
    return { ...state, modelAgainstDrawing: modelAgainstDrawing(part, reading?.shape) };
  }

  async readAndMeasure(id: string, caller: AiCaller): Promise<BOMItemResponseDto> {
    const { buffer, name } = await this.drawingOf(id, caller);
    const { reading, sheets } = await this.readings.read(
      { buffer, originalname: name },
      caller,
    );
    await this.tolerances.keepDrawingReading(id, reading, caller.accessToken);
    await this.tolerances.keepMachiningReading(
      id,
      await this.readings.readMachining({ buffer }, caller, reading, sheets),
      caller.accessToken,
    );
    return this.reanalysis.reanalyze(id, caller.userId, caller.accessToken);
  }

  async readMachiningAndMeasure(
    id: string,
    caller: AiCaller,
  ): Promise<{ features: number; questions: number; leftOut: number }> {
    const { buffer } = await this.drawingOf(id, caller);
    const view = await this.tolerances.drawingReadingView(id, caller.accessToken);
    if (!view)
      throw new BadRequestException({
        code: 'drawing_not_read',
        message:
          "The part's drawing has not been read: read it before its machined features.",
      });
    const kept = await this.tolerances.keepMachiningReading(
      id,
      await this.readings.readMachining({ buffer }, caller, view),
      caller.accessToken,
    );
    await this.reanalysis.reanalyze(id, caller.userId, caller.accessToken);
    return kept;
  }

  async readSheetMetalAndMeasure(
    id: string,
    caller: AiCaller,
  ): Promise<SheetMetalReadResult> {
    const { buffer, name } = await this.drawingOf(id, caller);
    const view = await this.tolerances.drawingReadingView(id, caller.accessToken);
    if (!view)
      throw new BadRequestException({
        code: 'drawing_not_read',
        message:
          "The part's drawing has not been read: read it before its sheet metal reading.",
      });
    const part = await this.items.findOne(id, caller.userId, caller.accessToken);
    const customerDxf = customerDxfPath(part.fileDxfPath, view.sheet);
    const [found, read, dxfRead] = await Promise.all([
      flatPatternsOf(buffer),
      this.readings.readSheetMetal({ buffer }, caller, view),
      customerDxf ? this.dxfOf(customerDxf) : Promise.resolve(null),
    ]);
    const shape = view.shape;
    const thicknessMm =
      read.stock.thicknessMm ?? (shape?.kind === 'sheet' ? shape.thicknessMm : null);
    const envelopeMm =
      shape?.kind === 'sheet'
        ? [shape.lengthMm, shape.widthMm]
        : shape?.kind === 'block'
          ? [shape.lengthMm, shape.widthMm, shape.heightMm]
          : [];
    const { flat, dxf, why } = chooseFlat(found, {
      thicknessMm,
      densityKgM3: await this.reanalysis.densityKgM3(part, caller.accessToken),
      weightG: view.weightG,
      flatSizeMm: shape?.kind === 'sheet' ? [shape.lengthMm, shape.widthMm] : null,
      bendCount: read.bends.reduce((n, b) => n + b.count, 0),
      bends: read.bends,
      legs: read.legs,
      legsMeasuredTo: read.legsMeasuredTo,
      stock: read.stock,
      holes: view.holes,
      envelopeMm,
      dxf: dxfRead,
    });
    const dxfPath =
      dxf && !customerDxf ? await this.storeDxf(id, part.bomId, name, dxf, caller) : null;
    if (!dxfPath && !customerDxf && part.fileDxfPath)
      await this.items.update(
        id,
        Object.assign(new UpdateBOMItemDto(), { fileDxfPath: null }),
        caller.userId,
        caller.accessToken,
      );
    const sheet: KeptSheetReading = {
      version: DRAWING_SHEET_METAL_VERSION,
      ...read,
      thicknessMm,
      flat,
      flatWhy: why,
      dxfPath,
      readAt: new Date().toISOString(),
    };
    await this.tolerances.keepSheetReading(id, sheet, caller.accessToken);
    await this.reanalysis.reanalyze(id, caller.userId, caller.accessToken);
    return {
      flat: flat?.source ?? null,
      flatWhy: why,
      weightAgrees: flat?.weight ? flat.weight.agrees : null,
      bends: bendCountOf(sheet),
      inserts: sheet.inserts.reduce((n, i) => n + i.count, 0),
      otherWork: sheet.otherWork.length,
      dxf: dxfPath !== null || customerDxf !== null,
    };
  }

  private async dxfOf(path: string) {
    const stored = await this.files.download(path);
    if (!stored) return null;
    return dxfFlatOf(path.endsWith('.gz') ? await gunzipped(stored) : stored);
  }

  private async storeDxf(
    id: string,
    bomId: string,
    drawingName: string,
    dxf: string,
    caller: AiCaller,
  ): Promise<string | null> {
    const projectId = await this.items.getProjectIdForBOM(
      bomId,
      caller.userId,
      caller.accessToken,
    );
    if (!projectId) return null;
    const stored = await this.files.uploadFile(
      {
        fieldname: 'fileDxf',
        originalname: `${drawingName.replace(/\.[^.]+$/, '')}${GENERATED_DXF_SUFFIX}`,
        encoding: '7bit',
        mimetype: 'application/dxf',
        size: Buffer.byteLength(dxf),
        buffer: Buffer.from(dxf),
      },
      'dxf',
      caller.userId,
      projectId,
      id,
    );
    await this.items.update(
      id,
      Object.assign(new UpdateBOMItemDto(), { fileDxfPath: stored.storagePath }),
      caller.userId,
      caller.accessToken,
    );
    return stored.storagePath;
  }

  async estimateSizes(id: string, caller: AiCaller): Promise<DrawingSizesResult> {
    const { buffer } = await this.drawingOf(id, caller);
    return this.readings.estimateSizes({ buffer }, caller);
  }

  private async drawingOf(
    id: string,
    caller: AiCaller,
  ): Promise<{ buffer: Buffer; name: string }> {
    const item = await this.items.findOne(id, caller.userId, caller.accessToken);
    if (item.file3dPath || item.fileStepPath || item.fileBoardPath) {
      throw new BadRequestException(
        'The part has a 3D model or board files: it is measured from them, not from its drawing.',
      );
    }
    if (!item.file2dPath)
      throw new BadRequestException('The part has no drawing to read.');
    const buffer = await this.files.download(item.file2dPath);
    if (!buffer)
      throw new NotFoundException(
        "This part's drawing is not in file storage. Upload it again on the part.",
      );
    return { buffer, name: item.file2dPath.split('/').pop() ?? 'drawing.pdf' };
  }
}
