import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';

import {
  breakerFor,
  CAD_ENGINE,
  CircuitOpenError,
} from '../../../../../common/resilience/circuit-breaker';
import { PACKAGE_CLASS_LOOKUP } from './lookups/package-class-lookup.generated';
import { PLACEMENT_LAYERS } from './lookups/placement-layers.generated';

export type SuppliedFacts = Record<string, { value: number; note: string }>;

export interface EngineFile {
  name: string;
  bytes: Buffer;
  role: string | null;
}

export interface SceneComponent {
  designator: string;
  comment: string;
  footprint: string;
  side: 'top' | 'bottom';
  xMm: number;
  yMm: number;
  rotationDeg: number;
}

export interface SceneHole {
  xMm: number;
  yMm: number;
  diameterMm: number;
  plated: boolean;
}

export interface BoardPreview {
  bounds: { minXMm: number; minYMm: number; widthMm: number; heightMm: number };
  layers: { name: string; role: string; color: string; opacity: number; svg: string }[];
  components: SceneComponent[];
  componentsError: string | null;
  holes: SceneHole[];
}

export interface BoardExtraction {
  graph: unknown;
  documents: Record<string, unknown>;
  filesReport: { name: string; role: string; status: string; note: string }[];
}

export class ExtractionRejected extends Error {
  constructor(
    readonly code: string,
    message: string,
  ) {
    super(message);
  }
}

export class ExtractionUnavailable extends Error {
  constructor(
    message: string,
    readonly outage = true,
  ) {
    super(message);
  }
}

const TIMEOUT_MS = 120_000;

@Injectable()
export class BoardExtractionClient {
  private readonly logger = new Logger(BoardExtractionClient.name);

  constructor(private readonly config: ConfigService) {}

  async extractBoard(
    files: EngineFile[],
    supplied: SuppliedFacts,
    inputTier: string,
  ): Promise<BoardExtraction> {
    return this.post<BoardExtraction>('/extract/board', files, { supplied, inputTier });
  }

  async renderBoard(files: EngineFile[]): Promise<BoardPreview> {
    return this.post<BoardPreview>('/render/board', files, {});
  }

  private async post<T>(
    path: string,
    files: EngineFile[],
    extra: { supplied?: SuppliedFacts; inputTier?: string },
  ): Promise<T> {
    try {
      return await breakerFor(CAD_ENGINE).exec(
        () => this.send<T>(path, files, extra),
        (error) => error instanceof ExtractionUnavailable && error.outage,
      );
    } catch (error) {
      if (error instanceof CircuitOpenError)
        throw new ExtractionUnavailable(error.message);
      throw error;
    }
  }

  private async send<T>(
    path: string,
    files: EngineFile[],
    extra: { supplied?: SuppliedFacts; inputTier?: string },
  ): Promise<T> {
    const url = this.config.get<string>('CAD_ENGINE_URL', '');
    const key = this.config.get<string>('CAD_ENGINE_API_KEY', '');
    if (!url || !key)
      throw new ExtractionUnavailable(
        'The CAD engine is not configured: set CAD_ENGINE_URL and CAD_ENGINE_API_KEY.',
      );

    const manifest = {
      ...(extra.inputTier ? { inputTier: extra.inputTier } : {}),
      files: files.map((f) => ({ name: f.name, role: f.role })),
      lookups: {
        placementLayers: Object.fromEntries(
          PLACEMENT_LAYERS.map((l) => [l.layerName, l.side]),
        ),
        packages: Object.fromEntries(
          PACKAGE_CLASS_LOOKUP.map((p) => [
            p.footprintName,
            {
              packageClass: p.packageClass,
              mountType: p.mountType,
              pinCount: p.pinCount,
            },
          ]),
        ),
      },
      ...(extra.supplied ? { supplied: extra.supplied } : {}),
    };
    const form = new FormData();
    form.append('manifest', JSON.stringify(manifest));
    for (const f of files)
      form.append('files', new Blob([new Uint8Array(f.bytes)]), f.name);

    let response: Response;
    try {
      response = await fetch(`${url.replace(/\/$/, '')}${path}`, {
        method: 'POST',
        headers: { 'X-API-Key': key },
        body: form,
        signal: AbortSignal.timeout(TIMEOUT_MS),
      });
    } catch (error) {
      this.logger.warn(
        `extraction engine unreachable: ${error instanceof Error ? error.name : 'error'}`,
      );
      throw new ExtractionUnavailable('The extraction engine could not be reached.');
    }

    if (response.ok) return (await response.json()) as T;
    const body = (await response.json().catch(() => ({}))) as {
      code?: string;
      message?: string;
      detail?: string;
    };
    if (response.status === 413 || response.status === 422) {
      throw new ExtractionRejected(
        body.code ?? 'extraction_failed',
        body.message ?? 'The extraction engine rejected the files.',
      );
    }
    this.logger.warn(`extraction engine answered ${response.status}`);
    throw new ExtractionUnavailable(
      `The extraction engine answered ${response.status}${body.detail ? `: ${body.detail}` : ''}.`,
      [502, 503, 504].includes(response.status),
    );
  }
}
