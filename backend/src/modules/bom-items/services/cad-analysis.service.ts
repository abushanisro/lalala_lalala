import { Injectable, Logger, InternalServerErrorException } from '@nestjs/common';
import { nesterEnabled, runNester, type NestBody } from '../../../common/nesting/nester';
import { DatabaseService } from '../../../common/database/database.service';
import { TryAgainLaterException } from '../../../common/http/try-again-later.exception';
import { cadEngineHttp } from '../../../common/resilience/engine-http';
import { DEFAULT_CAD_ENGINE_URL } from '../../../common/engine-urls';

/**
 * Renders FastAPI's 422 `detail` as something a person can act on.
 *
 * `detail` is an array of `{ loc, msg, type }` validation errors. Each is
 * rendered as "field: message" using the real `loc` path the engine reported,
 * so the warning names exactly which request field it rejected and why. A
 * string detail is passed through unchanged; anything else is JSON-serialised
 * rather than coerced, because "[object Object]" is what this exists to remove.
 */
function describeValidationDetail(detail: unknown): string {
  if (detail == null) return 'cad-engine returned 422 with no detail';
  if (typeof detail === 'string') return detail;

  if (Array.isArray(detail)) {
    const parts = detail.map((e) => {
      if (typeof e === 'string') return e;
      const err = e as { loc?: unknown[]; msg?: string; type?: string };
      // Drop the leading 'body'/'query' segment — it is the same for every
      // error and adds nothing to the diagnosis.
      const path = Array.isArray(err.loc)
        ? err.loc.filter((seg) => seg !== 'body' && seg !== 'query').join('.')
        : '';
      const msg = err.msg ?? err.type ?? JSON.stringify(e);
      return path ? `${path}: ${msg}` : msg;
    });
    // Identical errors across many array elements (e.g. every outline point)
    // collapse to one entry with a count, so the warning stays readable.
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

  constructor(
    private readonly databaseService: DatabaseService,
  ) {
    this.cadEngineUrl = process.env.CAD_ENGINE_URL || DEFAULT_CAD_ENGINE_URL;
    this.cadEngineApiKey = process.env.CAD_ENGINE_API_KEY || '';
    this.logger.log(`CAD Analysis Service initialized with engine URL: ${this.cadEngineUrl}`);
  }


  /**
   * Get detailed analysis for a specific BOM item
   */
  async getBOMItemAnalysis(bomItemId: string, accessToken: string): Promise<any> {
    try {
      const client = this.databaseService.getClient(accessToken);

      const { data, error } = await client
        .from('bom_items_with_cad_analysis')
        .select('*')
        .eq('id', bomItemId)
        .maybeSingle();

      if (error) {
        throw new InternalServerErrorException(`Failed to get BOM item analysis: ${error.message}`);
      }

      return data;

    } catch (error) {
      this.logger.error(`Failed to get BOM item analysis: ${error.message}`, error.stack);
      throw new InternalServerErrorException(`Failed to get BOM item analysis: ${error.message}`);
    }
  }


  // Private helper methods

  /**
   * Fire-and-forget: send the STEP buffer to /analyze/geometry so the GCD-adj
   * result lands in the CAD engine disk cache BEFORE the user clicks "Analyze".
   * Called immediately after file upload — no await, never throws to the caller.
   */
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
        // Kept in sync with auto-fill.service.ts's analyze/geometry timeout —
        // large/complex STEP files can spend minutes in OCC's own STEP
        // transfer step alone, independent of this codebase.
        timeout: 600_000,
        maxContentLength: 150 * 1024 * 1024,
      })
      .then(() => this.logger.log(`[prewarm] geometry cache warmed for ${originalFilename}`))
      .catch((e: Error) => this.logger.warn(`[prewarm] background analysis failed for ${originalFilename}: ${e.message}`));
  }


  
  private sanitizeNumericData(data: any): any {
    if (data === null || data === undefined) {
      return data;
    }
    
    if (typeof data === 'number') {
      // Handle invalid numbers (NaN, Infinity)
      if (!Number.isFinite(data)) {
        this.logger.warn(`Invalid numeric value detected: ${data}, setting to 0`);
        return 0;
      }
      
      // Handle extremely large finite values that exceed database limits
      // Based on migration analysis, numeric columns have different precision requirements
      // Don't cap values that should be larger like file sizes, triangle counts, etc.
      const MAX_SAFE_VALUE = 999999; // Allow reasonable large values 
      const MIN_SAFE_VALUE = -999999;
      
      if (data > MAX_SAFE_VALUE) {
        this.logger.warn(`Extremely large numeric value detected: ${data}, capping at ${MAX_SAFE_VALUE}`);
        return MAX_SAFE_VALUE;
      }
      
      if (data < MIN_SAFE_VALUE) {
        this.logger.warn(`Extremely large negative value detected: ${data}, capping at ${MIN_SAFE_VALUE}`);
        return MIN_SAFE_VALUE;
      }
      
      return data;
    }
    
    if (Array.isArray(data)) {
      return data.map(item => this.sanitizeNumericData(item));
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

  /**
   * True (real polygon) 2D nesting placement -- visualization only, NOT a
   * material-cost source (that remains sheet-metal-nesting.engine.ts's
   * rectangle-grid computeNesting(), unchanged by this feature). Calls
   * cad-engine's /nest endpoint with already-extracted outline/hole
   * geometry (never re-uploads or re-parses the original CAD file --
   * sheet size/quantity/kerf/margin are order-time parameters, the outline
   * itself is CAD-static and was already resolved by /analyze/geometry).
   *
   * Returns { result: null, reason } (never a fabricated layout) when
   * cad-engine reports it couldn't compute a nest for this outline/sheet
   * combination (its own disclosed 422, whose `detail` is cad-engine's
   * specific diagnostic -- degenerate outline, doesn't fit any rotation,
   * etc.) or the call otherwise fails -- callers must surface `reason`,
   * not collapse it into a generic message.
   */
  async computeTrueNest(request: TrueNestRequest): Promise<{ result: TrueNestCadEngineResult | null; reason: string }> {
    const body: NestBody = {
      outline_points_mm: request.outlinePointsMm,
      holes_mm: request.holesMm.map((h) => ({ cx_mm: h.cxMm, cy_mm: h.cyMm, diameter_mm: h.diameterMm })),
      sheet_width_mm: request.sheetWidthMm,
      sheet_length_mm: request.sheetLengthMm,
      quantity: request.quantity,
      kerf_mm: request.kerfMm ?? 0,
      edge_margin_mm: request.edgeMarginMm ?? 2,
    };

    // NESTING_ENGINE=rust: the Rust nester (same algorithm and request, differentially tested placement for placement against the
    // Python one below). Temporary: while it has not run in production, a nester that is unavailable (missing binary, crash,
    // timeout) falls back to the Python engine; a refusal about the part itself is final, exactly like the Python 422.
    if (nesterEnabled()) {
      try {
        const answer = await runNester(body);
        if (answer.ok) return { result: toTrueNestResult(answer.result), reason: '' };
        this.logger.warn(`True-nest could not be computed (rust nester): ${answer.reason}`);
        return { result: null, reason: `Could not compute a true nest: ${answer.reason}` };
      } catch (error) {
        if (error instanceof TryAgainLaterException) throw error; // the nester line is full: tell the caller to retry, not move the load to the Python engine
        this.logger.warn(`Rust nester unavailable (${error instanceof Error ? error.message : String(error)}); using the Python engine`);
      }
    }

    try {
      const response = await cadEngineHttp.post(
        `${this.cadEngineUrl}/nest`,
        body,
        {
          // 30s was too tight for parts small relative to the sheet -- a
          // ~53x123mm part on a 2500x5000mm sheet needs ~1,800 placements,
          // and even after nesting.py's grid-indexed collision test (see
          // that module for the O(n^2)->O(n) fix) that many real shapely
          // placements can still legitimately take longer than 30s.
          timeout: 90000,
          headers: {
            'Content-Type': 'application/json',
            ...(this.cadEngineApiKey && { 'X-API-Key': this.cadEngineApiKey }),
          },
        },
      );
      return { result: toTrueNestResult(response.data), reason: '' };
    } catch (error: any) {
      if (error?.response?.status === 422) {
        // FastAPI returns 422 `detail` as an ARRAY of structured validation
        // errors, not a string. Interpolating it into a string-typed field
        // produced "[object Object],[object Object],..." — confirmed live, nine
        // per candidate sheet — which destroyed the only explanation of why
        // true-shape nesting failed for EVERY standard sheet and silently fell
        // back to rectangle-grid nesting. The utilisation and material cost that
        // fallback produces are real, but the reason it was needed was
        // unreadable, so nobody could act on it.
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

/** The nester's (or the engine's) snake_case answer in the camelCase shape the costing code reads. */
function toTrueNestResult(data: any): TrueNestCadEngineResult {
  return {
    sheetWidthMm: data.sheet_width_mm,
    sheetLengthMm: data.sheet_length_mm,
    partsPerSheet: data.parts_per_sheet,
    placements: (data.placements || []).map((p: any) => ({ xMm: p.x_mm, yMm: p.y_mm, rotationDeg: p.rotation_deg })),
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
