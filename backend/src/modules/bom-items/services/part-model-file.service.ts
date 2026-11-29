import { Injectable } from '@nestjs/common';

import { CADAnalysisService } from './cad-analysis.service';
import { FileStorageService } from './file-storage.service';
import { StepConverterService } from './step-converter.service';

/** A file as it arrives in an upload, or as the application made it. */
export interface ModelFile { fieldname: string; originalname: string; encoding: string; mimetype: string; size: number; buffer: Buffer }

/** Where a part's 3D model is kept: the file the part shows, and for a STEP file the same file as what the analysis reads. */
export interface StoredModel { file3dPath: string; fileStepPath?: string }

/**
 * Stores a part's 3D model file. One place for a file a person uploads and for a model the application builds, so both are kept
 * the same way. It writes the file only: the part's record is the caller's.
 *
 * It does not make the mesh a browser shows. That used to happen here, inside the request, once, with a failure dropped; models
 * stored any other way never got one. Every stored model is now prepared by the model preview queue (modules/model-previews,
 * migration 1171), which finds the part as soon as its record names the file, makes the mesh and the pictures, retries, and points
 * the part at the mesh. A STEP file is named as the analysis source from the first write, so an analysis started at once reads
 * this file and not an earlier model's.
 */
@Injectable()
export class PartModelFileService {
  constructor(
    private readonly files: FileStorageService,
    private readonly converter: StepConverterService,
    private readonly cadAnalysis: CADAnalysisService,
  ) {}

  async store(file: ModelFile, userId: string, projectId: string, bomItemId: string): Promise<StoredModel> {
    const original = await this.files.uploadFile(file, '3d', userId, projectId, bomItemId);
    if (!this.converter.isStepFile(file.originalname)) return { file3dPath: original.storagePath };
    // The geometry is measured now, while the person goes on: the analysis that follows then reads it from the engine's cache.
    this.cadAnalysis.prewarmCache(file.buffer, file.originalname);
    return { file3dPath: original.storagePath, fileStepPath: original.storagePath };
  }
}
