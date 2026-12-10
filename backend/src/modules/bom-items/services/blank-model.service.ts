import { BadRequestException, Injectable, InternalServerErrorException, Logger, NotFoundException, ServiceUnavailableException, UnprocessableEntityException } from '@nestjs/common';

import { DatabaseService } from '../../../common/database/database.service';
import { DEFAULT_CAD_ENGINE_URL } from '../../../common/engine-urls';
import { cadEngineHttp } from '../../../common/resilience/engine-http';
import { BOMItemsService } from '../bom-items.service';
import { FileStorageService } from './file-storage.service';

/** Two STEP files are read and cut against each other: as long as an analysis of a large model. */
const ENGINE_TIMEOUT_MS = 600_000;

/** One face of the finished part as the comparison read it (cad-engine/near_net/compare.py). */
export interface BlankFace {
  face_id: number;
  stable_face_id: string | null;
  surface: string;
  area_mm2: number;
  /** as_supplied: the blank's own surface; allowance: stock on it; cut_from_solid: a cut the blank does not have; not_read: no mesh. */
  state: 'as_supplied' | 'allowance' | 'cut_from_solid' | 'not_read';
  allowance_mm: { min: number; mean: number; max: number } | null;
  stock_mm: number | null;
}

/** The engine's comparison of a finished part with the blank it is machined from. */
export interface BlankComparison {
  comparison_version: string;
  aligned: boolean;
  misalignment: string | null;
  target_volume_mm3: number;
  source_volume_mm3: number;
  /** Each model's box in the one frame they share: [xmin, ymin, zmin, xmax, ymax, zmax] (mm). */
  target_bbox?: number[];
  source_bbox?: number[];
  /** The stock a face must carry before it counts as machined (mm). */
  face_tolerance_mm?: number;
  removed_volume_mm3?: number;
  faces?: BlankFace[];
  as_supplied_area_mm2?: number;
  machined_area_mm2?: number;
  allowance_mm?: { min: number; mean: number | null; max: number } | null;
  allowance_volume_mm3?: number;
  other_removed_volume_mm3?: number;
}

/** What the app shows of a part's blank: the file, when it was compared, and the comparison with the faces counted by state. */
export interface BlankModelView {
  fileName: string | null;
  comparedAt: string | null;
  comparison: BlankComparison | null;
  faces: { asSupplied: number; allowance: number; cutFromSolid: number; notRead: number } | null;
}

/** An empty setting is no setting. */
const setting = (value: string | undefined, fallback: string): string => (value === undefined || value === '' ? fallback : value);

/**
 * A comparison is usable only when it says what it measured: both volumes read, as positive numbers. One that claims to be aligned without them (a
 * solid the engine could not measure) is said not to be, with why, so the page never shows a blank it cannot size and nothing is costed from it.
 */
export function trustedComparison(comparison: BlankComparison | null): BlankComparison | null {
  if (!comparison || !comparison.aligned) return comparison;
  const read = (v: unknown) => typeof v === 'number' && Number.isFinite(v) && v > 0;
  if (read(comparison.source_volume_mm3) && read(comparison.target_volume_mm3)) return comparison;
  return { ...comparison, aligned: false, misalignment: "The volume of the blank or of the part could not be read: each must be one closed solid." };
}

const NONE: BlankModelView = { fileName: null, comparedAt: null, comparison: null, faces: null };

function view(row: { blank_model_name: string | null; blank_compared_at: string | null; blank_comparison: BlankComparison | null }): BlankModelView {
  const comparison = trustedComparison(row.blank_comparison);
  const count = (state: BlankFace['state']) => comparison?.faces?.filter((f) => f.state === state).length ?? 0;
  return {
    fileName: row.blank_model_name,
    comparedAt: row.blank_compared_at,
    comparison,
    faces: comparison?.faces
      ? { asSupplied: count('as_supplied'), allowance: count('allowance'), cutFromSolid: count('cut_from_solid'), notRead: count('not_read') }
      : null,
  };
}

/**
 * The blank a part is machined from, as its own CAD model: a near-net forging or a casting. The blank's STEP file is kept beside the
 * part's, and the CAD engine compares the two solids (POST /analyze/near-net): the volume really machined off, and every face of the
 * finished part as left as supplied, carrying stock (with the allowance on it, which differs from surface to surface on a forging)
 * or cut from solid metal. A block or a bar cannot say any of that.
 *
 * This service keeps the model and the comparison with the part (migration 1202). It decides nothing about cost.
 */
@Injectable()
export class BlankModelService {
  private readonly logger = new Logger(BlankModelService.name);
  private readonly cadEngineUrl = setting(process.env.CAD_ENGINE_URL, DEFAULT_CAD_ENGINE_URL);
  private readonly cadEngineApiKey = setting(process.env.CAD_ENGINE_API_KEY, '');

  constructor(
    private readonly bomItems: BOMItemsService,
    private readonly files: FileStorageService,
    private readonly database: DatabaseService,
  ) {}

  async get(id: string, userId: string, token: string): Promise<BlankModelView> {
    await this.bomItems.findOne(id, userId, token); // read as the user: a part of another organization is "not found"
    const row = await this.read(id, token);
    return row.blank_model_path ? view(row) : NONE;
  }

  /**
   * Keeps `file` as the part's blank and compares it with the part's own model. The part must already have its STEP model: the
   * comparison is solid against solid. A blank that is not this part's (the two models are not in one frame) is kept and the
   * comparison says so, so the person sees why and can upload the right export; nothing is costed from a comparison that is not aligned.
   */
  async attach(id: string, file: Express.Multer.File, userId: string, token: string): Promise<BlankModelView> {
    const item = await this.bomItems.findOne(id, userId, token);
    const partPath = item.fileStepPath;
    if (!partPath) throw new BadRequestException("This part has no STEP model of its own yet. Upload the finished part's STEP file first: the blank is compared with it.");

    const part = await this.download(partPath, "this part's 3D model");
    const comparison = await this.compare(part, partPath.split('/').pop() ?? 'part.step', file.buffer, file.originalname);

    const projectId = await this.bomItems.getProjectIdForBOM(item.bomId, token);
    const previous = (await this.read(id, token)).blank_model_path;
    // The store keeps the bytes and the name; the transfer encoding of the upload means nothing to it.
    const stored = await this.files.uploadFile(
      { fieldname: file.fieldname, originalname: file.originalname, encoding: '', mimetype: file.mimetype, size: file.size, buffer: file.buffer },
      'blank', userId, projectId, id,
    );
    const row = { blank_model_path: stored.storagePath, blank_model_name: file.originalname, blank_comparison: comparison, blank_compared_at: new Date().toISOString() };
    const { error } = await this.database.getUserClient(token).from('bom_items').update(row).eq('id', id);
    if (error) {
      await this.files.deleteFile(stored.storagePath).catch(() => undefined); // the row does not name it: do not leave it behind
      throw new InternalServerErrorException(`The blank model could not be kept with the part: ${error.message}`);
    }
    if (previous && previous !== stored.storagePath) await this.discard(previous);
    return view(row);
  }

  /** Takes the blank away from the part: the comparison with it, and its file. */
  async remove(id: string, userId: string, token: string): Promise<void> {
    await this.bomItems.findOne(id, userId, token);
    const previous = (await this.read(id, token)).blank_model_path;
    const { error } = await this.database.getUserClient(token).from('bom_items')
      .update({ blank_model_path: null, blank_model_name: null, blank_comparison: null, blank_compared_at: null }).eq('id', id);
    if (error) throw new InternalServerErrorException(`The blank model could not be removed from the part: ${error.message}`);
    if (previous) await this.discard(previous);
  }

  private async read(id: string, token: string): Promise<{ blank_model_path: string | null; blank_model_name: string | null; blank_comparison: BlankComparison | null; blank_compared_at: string | null }> {
    const { data, error } = await this.database.getUserClient(token).from('bom_items')
      .select('blank_model_path, blank_model_name, blank_comparison, blank_compared_at').eq('id', id).maybeSingle();
    if (error) throw new InternalServerErrorException(`The part's blank could not be read: ${error.message}`);
    if (!data) throw new NotFoundException('BOM item not found');
    return data;
  }

  private async download(path: string, what: string): Promise<Buffer> {
    let bytes: Buffer | null;
    try {
      bytes = await this.files.download(path);
    } catch (err: unknown) {
      this.logger.error(`could not read ${path} from storage: ${err instanceof Error ? err.message : String(err)}`);
      throw new ServiceUnavailableException(`The file storage could not be reached to read ${what}. Try again in a moment.`);
    }
    if (bytes === null) throw new NotFoundException(`${what.charAt(0).toUpperCase()}${what.slice(1)} is not in file storage. Upload the file again on the part.`);
    return bytes;
  }

  /** A file the part no longer names is removed from the store; a failure there is logged and does not undo what the person did. */
  private async discard(path: string): Promise<void> {
    await this.files.deleteFile(path).catch((err: unknown) => {
      this.logger.warn(`a replaced blank model was not removed from storage (${path}): ${err instanceof Error ? err.message : String(err)}`);
    });
  }

  private async compare(part: Buffer, partName: string, blank: Buffer, blankName: string): Promise<BlankComparison> {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const FormData = require('form-data') as new () => { append(name: string, value: unknown, options?: unknown): void; getHeaders(): Record<string, string> };
    const form = new FormData();
    form.append('target', part, { filename: partName, contentType: 'application/octet-stream' });
    form.append('source', blank, { filename: blankName, contentType: 'application/octet-stream' });
    try {
      const response = await cadEngineHttp.post<BlankComparison>(`${this.cadEngineUrl}/analyze/near-net`, form, {
        headers: { ...form.getHeaders(), ...(this.cadEngineApiKey && { 'X-API-Key': this.cadEngineApiKey }) },
        timeout: ENGINE_TIMEOUT_MS,
        maxContentLength: 150 * 1024 * 1024,
      });
      return trustedComparison(response.data) as BlankComparison;
    } catch (e: unknown) {
      const failure = e as { response?: { status?: number; data?: { detail?: unknown } }; message?: string };
      const status = failure.response?.status;
      const detail = typeof failure.response?.data?.detail === 'string' ? failure.response.data.detail : (failure.message ?? 'no answer');
      // No answer or busy: not something another file can fix.
      if (!status || status === 429 || status >= 500) {
        this.logger.warn(`blank comparison not run: ${detail}`);
        throw new ServiceUnavailableException(status === 429 ? detail : `The CAD engine did not answer, so the blank was not compared with the part (${detail}).`);
      }
      throw new UnprocessableEntityException(`The blank could not be compared with the part: ${detail}`);
    }
  }
}
