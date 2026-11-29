import { Injectable, Logger } from '@nestjs/common';

import { CADAnalysisService } from './cad-analysis.service';
import { FileStorageService } from './file-storage.service';
import { StepConverterService } from './step-converter.service';

/** A file as it arrives in an upload, or as the application made it. */
export interface ModelFile { fieldname: string; originalname: string; encoding: string; mimetype: string; size: number; buffer: Buffer }

/** Where a part's 3D model is kept: the file the browser shows, and the STEP it was converted from when there is one (the analysis reads that). */
export interface StoredModel { file3dPath: string; fileStepPath?: string }

/**
 * Stores a part's 3D model file. A STEP file is kept for the analysis and also converted to the STL the browser shows; when it cannot
 * be converted the STEP itself is what is shown. Any other file is stored as it is. One place for a file a person uploads and for a
 * model the application builds, so both are kept and shown the same way. It writes files only: the part's record is the caller's.
 */
@Injectable()
export class PartModelFileService {
  private readonly logger = new Logger(PartModelFileService.name);

  constructor(
    private readonly files: FileStorageService,
    private readonly converter: StepConverterService,
    private readonly cadAnalysis: CADAnalysisService,
  ) {}

  async store(file: ModelFile, userId: string, projectId: string, bomItemId: string): Promise<StoredModel> {
    const original = await this.files.uploadFile(file, '3d', userId, projectId, bomItemId);
    if (!this.converter.isStepFile(file.originalname)) return { file3dPath: original.storagePath };
    try {
      const stl = await this.converter.convertStepToStl(file.buffer, file.originalname);
      const shown = await this.files.uploadFile(
        { fieldname: 'file3d_converted', originalname: file.originalname.replace(/\.(step|stp|iges|igs|sldprt)$/i, '.stl'), encoding: file.encoding, mimetype: 'model/stl', size: stl.length, buffer: stl },
        '3d', userId, projectId, bomItemId,
      );
      // The geometry is measured now, while the person goes on: the analysis that follows then reads it from the engine's cache.
      this.cadAnalysis.prewarmCache(file.buffer, file.originalname);
      return { file3dPath: shown.storagePath, fileStepPath: original.storagePath };
    } catch {
      this.logger.warn(`Auto-conversion failed for ${file.originalname}, keeping original file`);
      return { file3dPath: original.storagePath, fileStepPath: original.storagePath };
    }
  }
}
