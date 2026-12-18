import { Injectable, Logger, InternalServerErrorException } from '@nestjs/common';
import { nesterEnabled, runNester, type NestBody } from '../../../common/nesting/nester';
import { DatabaseService } from '../../../common/database/database.service';
import { TryAgainLaterException } from '../../../common/http/try-again-later.exception';
import { cadEngineHttp } from '../../../common/resilience/engine-http';
import { DEFAULT_CAD_ENGINE_URL } from '../../../common/engine-urls';

function describeValidationDetail(detail: unknown): string {
  if (detail == null) return 'cad-engine returned 422 with no detail';
  if (typeof detail === 'string') return detail;

  if (Array.isArray(detail)) {
    const parts = detail.map((e) => {
      if (typeof e === 'string') return e;
      const err = e as { loc?: unknown[]; msg?: string; type?: string };
      const path = Array.isArray(err.loc)
        ? err.loc.filter((seg) => seg !== 'body' && seg !== 'query').join('.')
        : '';
      const msg = err.msg ?? err.type ?? JSON.stringify(e);
      return path ? `${path}: ${msg}` : msg;
    });
    const counts = new Map<string, number>();
    for (const part of parts) counts.set(part, (counts.get(part) ?? 0) + 1);
    return [...counts.entries()]
      .map(([part, n]) => (n > 1 ? `${part} (x${String(n)})` : part))
      .join('; ');
  }

  return JSON.stringify(detail);
}

@Injectable()
export class CADAnalysisService {
  private readonly logger = new Logger(CADAnalysisService.name);
  private readonly cadEngineUrl: string;
  private readonly cadEngineApiKey: string;

  constructor(private readonly databaseService: DatabaseService) {
    this.cadEngineUrl = process.env.CAD_ENGINE_URL || DEFAULT_CAD_ENGINE_URL;
    this.cadEngineApiKey = process.env.CAD_ENGINE_API_KEY || '';
    this.logger.log(
      `CAD Analysis Service initialized with engine URL: ${this.cadEngineUrl}`,
    );
  }

  async getBOMItemAnalysis(bomItemId: string, accessToken: string): Promise<any> {
    try {
      const client = this.databaseService.getClient(accessToken);

      const { data, error } = await client
        .from('bom_items_with_cad_analysis')
        .select('*')
        .eq('id', bomItemId)
        .maybeSingle();

      if (error) {
        throw new InternalServerErrorException(
          `Failed to get BOM item analysis: ${error.message}`,
        );
      }

      return data;
    } catch (error) {
      this.logger.error(`Failed to get BOM item analysis: ${error.message}`, error.stack);
      throw new InternalServerErrorException(
        `Failed to get BOM item analysis: ${error.message}`,
      );
    }
  }

  prewarmCache(buffer: Buffer, originalFilename: string): void {
    const FormData = require('form-data');
    const ext = originalFilename.split('.').pop()?.toLowerCase() ?? 'stp';
    const form = new FormData();
    form.append('file', buffer, {
      filename: `model.${ext}`,
      contentType: 'application/step',
    });
    form.append('strategy', 'balanced');
    form.append('bypass_format_check', 'true');

    cadEngineHttp
      .post(`${this.cadEngineUrl}/analyze/geometry`, form, {
        headers: {
          ...form.getHeaders(),
          ...(this.cadEngineApiKey && { 'X-API-Key': this.cadEngineApiKey }),
        },
        timeout: 600_000,
        maxContentLength: 150 * 1024 * 1024,
      })
      .then(() =>
        this.logger.log(`[prewarm] geometry cache warmed for ${originalFilename}`),
      )
      .catch((e: Error) =>
        this.logger.warn(
          `[prewarm] background analysis failed for ${originalFilename}: ${e.message}`,
        ),
      );
  }

  private sanitizeNumericData(data: any): any {
    if (data === null || data === undefined) {
      return data;
    }

    if (typeof data === 'number') {
      if (!Number.isFinite(data)) {
        this.logger.warn(`Invalid numeric value detected: ${data}, setting to 0`);
        return 0;
      }

      const MAX_SAFE_VALUE = 999999;
      const MIN_SAFE_VALUE = -999999;

      if (data > MAX_SAFE_VALUE) {
        this.logger.warn(
          `Extremely large numeric value detected: ${data}, capping at ${MAX_SAFE_VALUE}`,
        );
        return MAX_SAFE_VALUE;
      }

      if (data < MIN_SAFE_VALUE) {
        this.logger.warn(
          `Extremely large negative value detected: ${data}, capping at ${MIN_SAFE_VALUE}`,
        );
        return MIN_SAFE_VALUE;
      }

      return data;
    }

    if (Array.isArray(data)) {
      return data.map((item) => this.sanitizeNumericData(item));
    }

    if (typeof data === 'object') {
      const sanitized: any = {};
      for (const key in data) {
        if (data.hasOwnProperty(key)) {
          sanitized[key] = this.sanitizeNumericData(data[key]);
        }
      }
      return sanitized;
    }

    return data;
  }

  async computeTrueNest(
    request: TrueNestRequest,
  ): Promise<{ result: TrueNestCadEngineResult | null; reason: string }> {
    const body: NestBody = {
      outline_points_mm: request.outlinePointsMm,
      holes_mm: request.holesMm.map((h) => ({
        cx_mm: h.cxMm,
        cy_mm: h.cyMm,
        diameter_mm: h.diameterMm,
      })),
      sheet_width_mm: request.sheetWidthMm,
      sheet_length_mm: request.sheetLengthMm,
      quantity: request.quantity,
      kerf_mm: request.kerfMm ?? 0,
      edge_margin_mm: request.edgeMarginMm ?? 2,
    };

    if (nesterEnabled()) {
      try {
        const answer = await runNester(body);
        if (answer.ok) return { result: toTrueNestResult(answer.result), reason: '' };
        this.logger.warn(
          `True-nest could not be computed (rust nester): ${answer.reason}`,
        );
        return {
          result: null,
          reason: `Could not compute a true nest: ${answer.reason}`,
        };
      } catch (error) {
        if (error instanceof TryAgainLaterException) throw error;
        this.logger.warn(
          `Rust nester unavailable (${error instanceof Error ? error.message : String(error)}); using the Python engine`,
        );
      }
    }

    try {
      const response = await cadEngineHttp.post(`${this.cadEngineUrl}/nest`, body, {
        timeout: 90000,
        headers: {
          'Content-Type': 'application/json',
          ...(this.cadEngineApiKey && { 'X-API-Key': this.cadEngineApiKey }),
        },
      });
      return { result: toTrueNestResult(response.data), reason: '' };
    } catch (error: any) {
      if (error?.response?.status === 422) {
        const reason = describeValidationDetail(error.response.data?.detail);
        this.logger.warn(`True-nest could not be computed (cad-engine 422): ${reason}`);
        return { result: null, reason };
      }
      const reason = `cad-engine /nest request failed: ${error.message}`;
      this.logger.warn(reason);
      return { result: null, reason };
    }
  }
}

function toTrueNestResult(data: any): TrueNestCadEngineResult {
  return {
    sheetWidthMm: data.sheet_width_mm,
    sheetLengthMm: data.sheet_length_mm,
    partsPerSheet: data.parts_per_sheet,
    placements: (data.placements || []).map((p: any) => ({
      xMm: p.x_mm,
      yMm: p.y_mm,
      rotationDeg: p.rotation_deg,
    })),
    utilizationPct: data.utilization_pct,
    sheetsRequired: data.sheets_required ?? null,
    capped: !!data.capped,
  };
}

interface TrueNestRequest {
  outlinePointsMm: number[][];
  holesMm: Array<{ cxMm: number; cyMm: number; diameterMm: number }>;
  sheetWidthMm: number;
  sheetLengthMm: number;
  quantity: number;
  kerfMm?: number;
  edgeMarginMm?: number;
}

interface TrueNestCadEngineResult {
  sheetWidthMm: number;
  sheetLengthMm: number;
  partsPerSheet: number;
  placements: Array<{ xMm: number; yMm: number; rotationDeg: number }>;
  utilizationPct: number;
  sheetsRequired: number | null;
  capped: boolean;
}
