import { BadRequestException, Injectable, Logger, ServiceUnavailableException, UnprocessableEntityException } from '@nestjs/common';

import { holesFrom, shapeFrom, type DrawingHole, type DrawingShape } from './drawing-reading';
import { flatTopped, hollowBuilt, measuresAsStated, outerFormFrom, programFromForm, stageNotes, type EnginePartProgram, type EngineStage } from './part-program';
import { programFromSketch, sketchFrom } from './part-sketch';
import { DEFAULT_CAD_ENGINE_URL } from '../../common/engine-urls';
import { cadEngineHttp } from '../../common/resilience/engine-http';

export interface DrawingSolid {
  fileName: string;
  /** The solid as a STEP file, to upload as the part's 3D model like any other. */
  stepBase64: string;
  volumeMm3: number;
  surfaceAreaMm2: number;
  boundingBox: { length: number; width: number; height: number; diagonal: number };
  holesPlaced: number;
  /** Holes the form has no room for: they are not in the model, so not in its cost. */
  holesLeftOut: number;
  /**
   * Set when the body was built from what the picture shows and not as a plain box: put together from the bodies and cuts that
   * were seen, or rounded, domed and tapered as it looks. Everything that was assumed for it, and what could not be built as asked.
   * Absent: the plain form.
   */
  form?: { assumptions: string[]; notes: string[] };
}

/** What the CAD engine's /build/drawing-solid takes (cad-engine/shared/drawing_solid.py). */
export function engineSolidRequest(shape: DrawingShape, holes: readonly DrawingHole[]) {
  const form = shape.kind === 'turned'
    ? { kind: 'turned', segments: shape.segments.map(s => ({ diameter_mm: s.diameterMm, length_mm: s.lengthMm })), bore_diameter_mm: shape.boreDiameterMm }
    : shape.kind === 'block'
      ? { kind: 'block', length_mm: shape.lengthMm, width_mm: shape.widthMm, height_mm: shape.heightMm }
      : shape.kind === 'shell'
        ? { kind: 'shell', length_mm: shape.lengthMm, width_mm: shape.widthMm, height_mm: shape.heightMm, wall_mm: shape.wallMm }
        : { kind: 'sheet', length_mm: shape.lengthMm, width_mm: shape.widthMm, thickness_mm: shape.thicknessMm };
  return { shape: form, holes: holes.map(h => ({ diameter_mm: h.diameterMm, depth_mm: h.depthMm, count: h.count })) };
}

/** What the CAD engine answers. */
interface EngineSolid {
  step_base64: string; volume_mm3: number; surface_area_mm2: number; holes_placed: number; holes_left_out: number;
  bounding_box: DrawingSolid['boundingBox'];
}

/** An environment setting, or its default when it is unset or empty. */
const fromEnv = (name: string, fallback: string): string => { const value = process.env[name]; return value === undefined || value === '' ? fallback : value; };

/** The HTTP status and the engine's own words of a failed engine call (no status: the engine did not answer). */
function engineFailure(error: unknown): { status: number | undefined; detail: string } {
  const failure = error as { message?: unknown; response?: { status?: unknown; data?: { detail?: unknown } } };
  const detail = failure.response?.data?.detail;
  return {
    status: typeof failure.response?.status === 'number' ? failure.response.status : undefined,
    detail: typeof detail === 'string' ? detail : typeof failure.message === 'string' ? failure.message : 'no answer',
  };
}

/** A file name the part's 3D model is stored under: it says where the model came from. */
export const solidFileName = (name: unknown): string =>
  `${(typeof name === 'string' ? name : '').replace(/[^\w .()-]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 80) || 'part'} (from drawing).step`;

/**
 * The simple solid of a part that has a drawing and no model: built by the CAD engine from the form and holes a drawing reading
 * gives. Nothing is saved here; the caller uploads the STEP as the part's 3D model, and analysis and costing take it from there.
 */
@Injectable()
export class DrawingSolidsService {
  private readonly logger = new Logger(DrawingSolidsService.name);
  private readonly cadEngineUrl = fromEnv('CAD_ENGINE_URL', DEFAULT_CAD_ENGINE_URL);
  private readonly cadEngineApiKey = fromEnv('CAD_ENGINE_API_KEY', '');

  async build(body: { shape?: unknown; holes?: unknown; name?: unknown; form?: unknown; sketch?: unknown }): Promise<DrawingSolid> {
    const shape = shapeFrom(body.shape);
    if (!shape) throw new BadRequestException({ code: 'no_shape', message: 'A solid needs the overall form of the part: a block, a sheet, a turned part or a shell, with every size given.' });
    const { holes, dropped } = holesFrom(body.holes);
    if (dropped > 0) throw new BadRequestException({ code: 'bad_holes', message: `${dropped} of the holes are not holes: each needs a diameter and a whole count.` });
    const headers: Record<string, string> = this.cadEngineApiKey ? { 'X-API-Key': this.cadEngineApiKey } : {};
    const options = { headers, timeout: 60_000 };
    // A part that was seen to be put together from bodies and cuts (a plate, a boss on it, holes, a channel) is built that way: as a
    // plain block it would hold several times its material. When the engine cannot build it at the stated size, the forms below are.
    const sketch = sketchFrom(body.sketch);
    const composed = sketch ? programFromSketch(shape, sketch, holes) : null;
    const pieces = composed ? await this.shaped(composed.program, options) : null;
    if (composed && pieces) {
      const drilled = (composed.program.solids ?? []).filter((solid, index) => solid.op === 'cut' && solid.kind === 'cylinder' && pieces.stages.some(s => s.id === `cut:${index}` && s.status === 'applied')).length;
      const stated = holes.reduce((sum, h) => sum + h.count, 0);
      return {
        fileName: solidFileName(body.name), stepBase64: pieces.step_base64, volumeMm3: pieces.volume_mm3, surfaceAreaMm2: pieces.surface_area_mm2,
        boundingBox: pieces.bounding_box, holesPlaced: drilled, holesLeftOut: Math.max(stated - drilled, 0),
        form: { assumptions: composed.assumptions, notes: [...composed.notes, ...stageNotes(pieces.stages)] },
      };
    }
    // A body whose picture shows more than a box is built from that look. A block with holes stays plain: the recipe places no holes
    // yet, and a hole costs more than a rounded corner saves. The body is tried as the picture shows it, then with a flat top, and
    // when neither can be used the plain form is built, as before.
    const recipe = shape.kind === 'block' && holes.length > 0 ? null : programFromForm(shape, outerFormFrom(body.form));
    for (const attempt of recipe ? [recipe, flatTopped(recipe)] : []) {
      const shaped = attempt ? await this.shaped(attempt.program, options) : null;
      if (attempt && shaped) {
        return {
          fileName: solidFileName(body.name), stepBase64: shaped.step_base64, volumeMm3: shaped.volume_mm3, surfaceAreaMm2: shaped.surface_area_mm2,
          boundingBox: shaped.bounding_box, holesPlaced: 0, holesLeftOut: holes.reduce((sum, h) => sum + h.count, 0),
          form: { assumptions: attempt.assumptions, notes: [...attempt.notes, ...stageNotes(shaped.stages)] },
        };
      }
    }
    try {
      const { data } = await cadEngineHttp.post<EngineSolid>(`${this.cadEngineUrl}/build/drawing-solid`, engineSolidRequest(shape, holes), options);
      return {
        fileName: solidFileName(body.name), stepBase64: data.step_base64, volumeMm3: data.volume_mm3, surfaceAreaMm2: data.surface_area_mm2,
        boundingBox: data.bounding_box, holesPlaced: data.holes_placed, holesLeftOut: data.holes_left_out,
      };
    } catch (error) {
      const { status, detail } = engineFailure(error);
      if (!status || status === 404 || status === 429 || status >= 500) {
        this.logger.warn(`drawing solid not built: ${detail}`);
        throw new ServiceUnavailableException('The CAD engine did not answer, so the model was not built. Try again in a moment.');
      }
      throw new UnprocessableEntityException(`The model could not be built from these sizes: ${detail}`);
    }
  }

  /**
   * The body built from its recipe, or null when it is not to be used: the engine did not answer or refused the recipe, it could not
   * make the hollow that was asked for (a solid body in place of a shell would be costed many times too heavy), or the cost analysis
   * would not measure the body as its stated size.
   */
  private async shaped(program: EnginePartProgram, options: { headers: Record<string, string>; timeout: number }): Promise<(EngineSolid & { stages: EngineStage[] }) | null> {
    try {
      const { data } = await cadEngineHttp.post<EngineSolid & { stages?: EngineStage[] }>(`${this.cadEngineUrl}/build/part-program`, program, options);
      const stages = Array.isArray(data.stages) ? data.stages : [];
      if (!hollowBuilt(program, stages)) {
        this.logger.warn(`part program built without its hollow: ${stageNotes(stages).join(' ')}`);
        return null;
      }
      if (!measuresAsStated(program, data.bounding_box)) {
        this.logger.warn(`part program measures ${data.bounding_box.length} x ${data.bounding_box.width} x ${data.bounding_box.height}, stated ${program.envelope_mm.join(' x ')}: not used`);
        return null;
      }
      return { ...data, stages };
    } catch (error) {
      this.logger.warn(`part program not built, the plain form is built instead: ${engineFailure(error).detail}`);
      return null;
    }
  }
}
