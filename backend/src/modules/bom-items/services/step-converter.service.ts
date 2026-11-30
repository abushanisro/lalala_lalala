import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { isAxiosError } from 'axios';
import FormData from 'form-data';

import { DEFAULT_CAD_ENGINE_URL } from '../../../common/engine-urls';
import { cadEngineHttp } from '../../../common/resilience/engine-http';

/** The largest mesh kept for a model: beyond it a browser cannot draw the part anyway, and the bytes pass through this process's memory. */
export const MAX_MESH_BYTES = 100 * 1024 * 1024;
/** Reading and meshing a large model takes minutes; past this the attempt is counted as too slow (the caller decides what follows). */
const CONVERSION_TIMEOUT_MS = 300_000;

/** The engine made a mesh larger than MAX_MESH_BYTES. */
export class MeshTooLargeError extends Error {}

/**
 * Makes the triangle mesh (binary STL) a browser shows from a CAD file, in the Python CAD engine (OpenCascade).
 *
 * It only converts. Whether the engine is up is not asked first: the call goes through the engine's circuit breaker
 * (cadEngineHttp), and an engine that is down, busy or restarting simply fails the call. A separate health probe used to decide
 * that, with a 5 second limit and a remembered "down" for a minute; the engine answered nothing while it converted another file,
 * so one conversion made the next ones fail without being tried. Who retries, and when, is the caller's: modules/model-previews.
 */
@Injectable()
export class StepConverterService {
  private readonly logger = new Logger(StepConverterService.name);
  private readonly cadEngineUrl: string;
  private readonly cadEngineApiKey: string;

  constructor(private configService: ConfigService) {
    this.cadEngineUrl = this.configService.get<string>('CAD_ENGINE_URL', DEFAULT_CAD_ENGINE_URL);
    this.cadEngineApiKey = this.configService.get<string>('CAD_ENGINE_API_KEY', '');
  }

  /**
   * The mesh of a STEP or IGES file. `filename` carries the extension the engine reads the file by.
   * Throws the HTTP error as it is (the caller tells a verdict on the file from an outage by its status), or MeshTooLargeError.
   */
  async convertStepToStl(stepFileBuffer: Buffer, filename: string): Promise<Buffer> {
    const formData = new FormData();
    formData.append('file', stepFileBuffer, { filename, contentType: 'application/octet-stream' });
    try {
      const response = await cadEngineHttp.post(`${this.cadEngineUrl}/convert/step-to-stl`, formData, {
        headers: { ...formData.getHeaders(), ...(this.cadEngineApiKey && { 'X-API-Key': this.cadEngineApiKey }) },
        responseType: 'arraybuffer',
        timeout: CONVERSION_TIMEOUT_MS,
        maxContentLength: MAX_MESH_BYTES,
        maxBodyLength: Infinity,
      });
      const mesh = Buffer.from(response.data);
      this.logger.log(`Converted ${filename} to a mesh of ${(mesh.length / 1024 / 1024).toFixed(2)} MB`);
      return mesh;
    } catch (error) {
      if (isAxiosError(error) && !error.response && /maxContentLength/i.test(error.message)) {
        throw new MeshTooLargeError(`The mesh of ${filename} is larger than ${MAX_MESH_BYTES / 1024 / 1024} MB.`);
      }
      throw error;
    }
  }

  /**
   * The only 3D formats the CAD engine can actually analyse (STEPControl_Reader).
   *
   * IGES is not one: an IGES file carries surfaces, often not sewn into a solid, so the engine reads it only to make the mesh a
   * browser shows. SLDPRT needs SolidWorks or FreeCAD on the engine host; the Docker image has neither, so it always failed
   * there. STL/OBJ are meshes with no B-Rep topology: nothing can be recognised from them.
   */
  static readonly ANALYSABLE_EXTENSIONS: readonly string[] = ['step', 'stp'];

  isStepFile(filename: string): boolean {
    const ext = filename.toLowerCase().split('.').pop();
    return StepConverterService.ANALYSABLE_EXTENSIONS.includes(ext ?? '');
  }

  getSupportedExtensions(): string[] {
    return [...StepConverterService.ANALYSABLE_EXTENSIONS];
  }
}
