import { ConflictException, Injectable, Logger, ServiceUnavailableException, UnprocessableEntityException } from '@nestjs/common';
import FormData from 'form-data';

import { isLookFileOf, shownLook } from './look-model';
import { LookModelStore } from './look-model.store';
import { DEFAULT_CAD_ENGINE_URL } from '../../common/engine-urls';
import { cadEngineHttp } from '../../common/resilience/engine-http';
import { FileStorageService } from '../bom-items/services/file-storage.service';

import type { LookCaller } from './look-models.service';

/** A round hole the rebuild found in the model: where it is, how wide, and between which heights. */
export interface LookHole { xMm: number; yMm: number; diameterMm: number; fromMm: number; toMm: number }

/** A part's 3D model rebuilt as a solid with true faces, at the stated size. */
export interface LookSolid {
  fileName: string;
  /** The solid as a STEP file, to upload as the part's 3D model like any other. */
  stepBase64: string;
  volumeMm3: number;
  surfaceAreaMm2: number;
  boundingBox: { length: number; width: number; height: number; diagonal: number };
  /** The size the solid has: the stated length, width and height. A model whose width is more than 15% off the stated one keeps the width its own proportions give it. */
  sizeMm: [number, number, number];
  holes: LookHole[];
  /** What the solid holds against what the model's mesh holds: near 1 when the rebuild kept the part. */
  kept: number;
  /** The look it was rebuilt from. */
  lookId: string;
}

/** What the CAD engine's /build/mesh-solid answers (cad-engine/main.py). */
interface EngineMeshSolid {
  step_base64: string; volume_mm3: number; surface_area_mm2: number; bounding_box: LookSolid['boundingBox']; size_mm: number[]; kept: number;
  holes: { x_mm: number; y_mm: number; diameter_mm: number; from_mm: number; to_mm: number }[];
}

const fromEnv = (name: string, fallback: string): string => { const value = process.env[name]; return value === undefined || value === '' ? fallback : value; };

/** A file name the part's 3D model is stored under: it says where the model came from. */
export const lookSolidFileName = (name: unknown): string =>
  `${(typeof name === 'string' ? name : '').replace(/[^\w .()-]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 80) || 'part'} (from 3D model).step`;

const NOT_A_STACK = 'This part is not made of levels along one axis (it is domed, hollow in a way the model cannot show, or free-form), so its 3D model cannot be rebuilt as a solid.';

/**
 * A part's look (the mesh an open model made from its picture) rebuilt as a solid the analysis can read: the CAD engine stands the
 * mesh up, brings it to the stated size and draws it again with true planes and cylinders (cad-engine/shared/mesh_solid.py). Nothing
 * is saved here and nothing of the part is changed: the caller uploads the STEP as the part's 3D model, and analysis and costing
 * take it from there, as for any model.
 *
 * It is exact only as far as the model is. The engine refuses a part that is not a stack of levels; the caller decides which parts
 * are asked for at all (a thin-walled part's wall and a hollow underside are not in a generated model).
 */
@Injectable()
export class LookSolidsService {
  private readonly logger = new Logger(LookSolidsService.name);
  private readonly cadEngineUrl = fromEnv('CAD_ENGINE_URL', DEFAULT_CAD_ENGINE_URL);
  private readonly cadEngineApiKey = fromEnv('CAD_ENGINE_API_KEY', '');

  constructor(private readonly store: LookModelStore, private readonly files: FileStorageService) {}

  async build(bomItemId: string, sizeMm: readonly number[], name: string | undefined, caller: LookCaller): Promise<LookSolid> {
    const part = await this.store.part(bomItemId, caller.token);
    const look = shownLook(await this.store.list(bomItemId, caller.token));
    // Only a mesh in the part's own look folder is read, whatever a row says.
    if (!look?.filePath || !isLookFileOf(part.id, look.filePath)) throw new ConflictException({ code: 'look_not_ready', message: 'This part has no 3D model to build a solid from yet.' });
    const mesh = await this.files.download(look.filePath);
    if (!mesh) throw new ConflictException({ code: 'look_not_ready', message: "The part's 3D model is not stored on this server." });

    const form = new FormData();
    form.append('file', mesh, { filename: 'look.glb', contentType: 'model/gltf-binary' });
    form.append('size_mm', JSON.stringify([...sizeMm]));
    let built: EngineMeshSolid;
    try {
      const headers: Record<string, string> = this.cadEngineApiKey ? { 'X-API-Key': this.cadEngineApiKey } : {};
      built = (await cadEngineHttp.post<EngineMeshSolid>(`${this.cadEngineUrl}/build/mesh-solid`, form, { headers, timeout: 180_000, maxBodyLength: Infinity, maxContentLength: Infinity })).data;
    } catch (error) {
      const failure = error as { message?: unknown; response?: { status?: unknown; data?: { detail?: unknown } } };
      const detail = failure.response?.data?.detail;
      const code = typeof detail === 'object' && detail !== null ? (detail as { code?: unknown }).code : undefined;
      if (failure.response?.status === 422 && code === 'not_a_stack') throw new UnprocessableEntityException({ code: 'not_a_stack', message: NOT_A_STACK });
      // What the engine said goes to the log; the person is told what it means.
      this.logger.warn(`look ${look.id} of part ${bomItemId} was not rebuilt: ${String(failure.response?.status ?? 'no answer')} ${typeof detail === 'string' ? detail : typeof failure.message === 'string' ? failure.message : ''}`);
      if (failure.response?.status === 422) throw new UnprocessableEntityException({ code: 'look_not_rebuilt', message: "The part's 3D model could not be rebuilt as a solid." });
      throw new ServiceUnavailableException({ code: 'cad_engine_unavailable', message: 'The CAD engine is not available just now. Try again in a moment.' });
    }
    const [length = 0, width = 0, height = 0] = built.size_mm;
    return {
      fileName: lookSolidFileName(name), stepBase64: built.step_base64, volumeMm3: built.volume_mm3, surfaceAreaMm2: built.surface_area_mm2, boundingBox: built.bounding_box,
      sizeMm: [length, width, height], kept: built.kept, lookId: look.id,
      holes: (Array.isArray(built.holes) ? built.holes : []).map(hole => ({ xMm: hole.x_mm, yMm: hole.y_mm, diameterMm: hole.diameter_mm, fromMm: hole.from_mm, toMm: hole.to_mm })),
    };
  }
}
