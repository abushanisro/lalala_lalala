import { createHash } from 'crypto';

import { Injectable, Logger, UnprocessableEntityException } from '@nestjs/common';

import { CADAnalysisService } from './cad-analysis.service';
import { FileStorageService } from './file-storage.service';
import { StepConverterService } from './step-converter.service';
import { type ConvertedFile, FORMAT_NAMES, convertToStep, convertedFile } from '../../../common/cad-conversion/convert-to-step';
import { partOfAssemblyFile } from '../../../common/cad-conversion/part-of-assembly';
import { DEFAULT_CAD_ENGINE_URL } from '../../../common/engine-urls';
import { convertibleFormatOf } from '../../cad-uploads/check-upload';

/** A file as it arrives in an upload, or as the application made it. */
export interface ModelFile { fieldname: string; originalname: string; encoding: string; mimetype: string; size: number; buffer: Buffer }

/** Where a part's 3D model is kept: the file the part shows, and for a STEP file the same file as what the analysis reads. */
export interface StoredModel { file3dPath: string; fileStepPath?: string }

/** A model file as the STEP the engine analyses: itself, or the STEP made from it, with the report of that conversion. */
export interface ModelAsStep { name: string; buffer: Buffer; converted?: ConvertedFile }

/** How many conversions are remembered, and for how long: a dropped file is measured, analysed and then stored, each from the same bytes. */
const REMEMBERED = 6;
const REMEMBERED_MS = 15 * 60 * 1000;

/**
 * Stores a part's 3D model file. One place for a file a person uploads and for a model the application builds, so both are kept
 * the same way. It writes the file only: the part's record is the caller's.
 *
 * It does not make the mesh a browser shows. That used to happen here, inside the request, once, with a failure dropped; models
 * stored any other way never got one. Every stored model is now prepared by the model preview queue (modules/model-previews,
 * migration 1171), which finds the part as soon as its record names the file, makes the mesh and the pictures, retries, and points
 * the part at the mesh. A STEP file is named as the analysis source from the first write, so an analysis started at once reads
 * this file and not an earlier model's.
 *
 * A Parasolid file and an STL mesh are converted to STEP by the CAD engine first (common/cad-conversion), and it is that STEP the
 * part keeps, shows and is analysed from: an STL part then has faces, features and costs like any other. `asStep` is the same
 * conversion for the places that read a dropped file before any part exists (Create BOM Item measures and analyses it).
 */
@Injectable()
export class PartModelFileService {
  private readonly logger = new Logger(PartModelFileService.name);
  private readonly engineUrl = process.env.CAD_ENGINE_URL || DEFAULT_CAD_ENGINE_URL;
  private readonly engineKey = process.env.CAD_ENGINE_API_KEY || '';
  private readonly remembered = new Map<string, { at: number; made: Promise<ModelAsStep> }>();

  constructor(
    private readonly files: FileStorageService,
    private readonly converter: StepConverterService,
    private readonly cadAnalysis: CADAnalysisService,
  ) {}

  /** Whether a file of this name is one the engine analyses: a STEP file, or a file converted to one. */
  isAnalysable(fileName: string): boolean {
    return this.converter.isStepFile(fileName) || convertibleFormatOf(fileName) !== null;
  }

  /** The extensions `isAnalysable` takes, for a message that says what to upload. */
  analysableExtensions(): string[] {
    return [...this.converter.getSupportedExtensions(), 'x_t', 'x_b', 'stl'];
  }

  /**
   * The file as STEP. A STEP file is returned as it is. A Parasolid file or an STL mesh is converted by the engine; the same bytes
   * are converted once, however often they are asked for within a quarter of an hour. A file the engine does not convert is a 422
   * with the engine's own reason: it is the file that is at fault, and the reason says what to do about it.
   */
  asStep(file: Pick<ModelFile, 'originalname' | 'buffer'>): Promise<ModelAsStep> {
    const format = convertibleFormatOf(file.originalname);
    if (!format) return Promise.resolve({ name: file.originalname, buffer: file.buffer });
    const key = `${format}:${createHash('sha256').update(file.buffer).digest('hex')}`;
    const now = Date.now();
    for (const [old, entry] of this.remembered) if (now - entry.at > REMEMBERED_MS) this.remembered.delete(old);
    const known = this.remembered.get(key);
    if (known) return known.made.then((made) => ({ ...made, name: stepNameOf(file.originalname) }));

    const made = convertToStep(this.engineUrl, this.engineKey, file.originalname, file.buffer, format).then((result): ModelAsStep => {
      if (result.kind === 'no_reader') {
        throw new UnprocessableEntityException(
          `${file.originalname} is ${format === 'stl' ? 'an STL mesh' : 'a Parasolid file'}, and this installation's CAD engine cannot read one yet. Export the part as STEP (AP242) and upload that.`,
        );
      }
      if (result.kind === 'refused') throw new UnprocessableEntityException(`${file.originalname} could not be converted from ${FORMAT_NAMES[format]}: ${result.reason}`);
      const converted = convertedFile(file.originalname, format, result.report);
      this.logger.log(`Converted ${file.originalname} from ${FORMAT_NAMES[format]} to STEP (${converted.faces ?? '?'} faces, ${(result.bytes.length / 1024).toFixed(0)} KB)`);
      return { name: stepNameOf(file.originalname), buffer: result.bytes, converted };
    });
    this.remembered.set(key, { at: now, made });
    // A failed conversion is not remembered: the next attempt asks the engine again (it may have been restarting).
    made.catch(() => this.remembered.delete(key));
    while (this.remembered.size > REMEMBERED) this.remembered.delete(this.remembered.keys().next().value as string);
    return made;
  }

  /**
   * The part a STEP file is of, when the file is an assembly of the part and the items fitted to it (part-of-assembly.ts): its own
   * body as a STEP, and what was fitted. Null for a file that is one part, or an assembly no part of which is nearly all of it.
   */
  partOfAssembly(fileName: string, bytes: Buffer): ReturnType<typeof partOfAssemblyFile> {
    return partOfAssemblyFile(this.engineUrl, this.engineKey, fileName, bytes);
  }

  async store(file: ModelFile, userId: string, projectId: string, bomItemId: string): Promise<StoredModel> {
    if (convertibleFormatOf(file.originalname)) {
      // The part keeps the STEP made from the file: what it shows and what it is analysed from are then the same solid.
      const step = await this.asStep(file);
      const stored = await this.files.uploadFile(
        { ...file, originalname: step.name, mimetype: 'application/step', size: step.buffer.length, buffer: step.buffer }, '3d', userId, projectId, bomItemId,
      );
      this.cadAnalysis.prewarmCache(step.buffer, step.name);
      return { file3dPath: stored.storagePath, fileStepPath: stored.storagePath };
    }
    const original = await this.files.uploadFile(file, '3d', userId, projectId, bomItemId);
    if (!this.converter.isStepFile(file.originalname)) return { file3dPath: original.storagePath };
    // The geometry is measured now, while the person goes on: the analysis that follows then reads it from the engine's cache.
    this.cadAnalysis.prewarmCache(file.buffer, file.originalname);
    return { file3dPath: original.storagePath, fileStepPath: original.storagePath };
  }
}

/** The name the STEP made from a file goes under: the file's own, with .step. */
function stepNameOf(fileName: string): string {
  return `${fileName.replace(/\.[^./\\]+$/, '')}.step`;
}
