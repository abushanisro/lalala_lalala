import { createHash } from "node:crypto";

export const CASTING_WORKER_VERSION = "0.19.0";
export const CASTING_SCHEMA_VERSION = 1;
export const CASTING_SOURCE_BUCKET = "bom-files";

export type CastingAnalysisStatus =
  | "queued"
  | "running"
  | "succeeded"
  | "partial"
  | "failed";

export const DRAW_DIRECTIONS = ["auto", "x", "y", "z"] as const;
export type DrawDirection = (typeof DRAW_DIRECTIONS)[number];
export type DrawAxis = Exclude<DrawDirection, "auto">;
export const isDrawAxis = (v: unknown): v is DrawAxis => v === "x" || v === "y" || v === "z";

export interface CastingAnalysisConfig {
  drawDirection: DrawDirection;
}
export const DEFAULT_CASTING_CONFIG: CastingAnalysisConfig = { drawDirection: "auto" };

export function parseCastingConfig(raw: unknown): CastingAnalysisConfig | null {
  const d = (raw as { drawDirection?: unknown } | null)?.drawDirection;
  return d === "auto" || isDrawAxis(d) ? { drawDirection: d } : null;
}

export const configForAxis = (axis: DrawAxis | null): CastingAnalysisConfig => ({ drawDirection: axis ?? "auto" });

export function configHash(config: CastingAnalysisConfig): string {
  const sorted = Object.fromEntries(
    Object.entries(config).sort(([a], [b]) => a.localeCompare(b)),
  );
  return createHash("sha256").update(JSON.stringify(sorted)).digest("hex").slice(0, 16);
}

export interface CastingAnalysisRow {
  id: string;
  organization_id: string;
  bom_item_id: string;
  requested_by: string;
  input_sha256: string;
  source_path: string | null;
  worker_version: string;
  schema_version: number;
  config_hash: string;
  config: CastingAnalysisConfig;
  status: CastingAnalysisStatus;
  attempts: number;
  error_code: string | null;
  error_detail: string | null;
  result: unknown;
  output_prefix: string | null;
  created_at: string;
  started_at: string | null;
  finished_at: string | null;
}
