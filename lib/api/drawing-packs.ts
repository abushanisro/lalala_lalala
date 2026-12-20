import { apiClient } from '@/lib/api/client';
import { apiConfig } from '@/lib/api/config';

export interface PackOperation {
  process: string;
  machine: string;
  cycleSec: number;
  setupMin: number;
  machineCost: number;
  labourCost: number;
  setupCost: number;
  otherCost: number;
  totalCost: number;
}

export type PackBlankSource =
  | 'dxf'
  | 'drawing_flat_view'
  | 'drawing_view'
  | 'drawing_bends'
  | 'drawing_weight'
  | 'drawing_size';

export interface PackRow {
  itemId: string;
  name: string;
  partNumber: string;
  drawing: string | null;
  costed: boolean;
  notes: string[];
  materialStated: string | null;
  materialGrade: string | null;
  stock: string | null;
  thicknessMm: number | null;
  blankSource: PackBlankSource | null;
  blankLengthMm: number | null;
  blankWidthMm: number | null;
  netAreaMm2: number | null;
  weightAgrees: boolean | null;
  statedWeightG: number | null;
  hasDxf: boolean;
  sheetLengthMm: number | null;
  sheetWidthMm: number | null;
  kerfMm: number | null;
  edgeMarginMm: number | null;
  partsPerSheet: number | null;
  sheetWeightG: number | null;
  utilisationPct: number | null;
  scrapRecoveryPct: number;
  nestingMethod: string | null;
  cutLengthMm: number | null;
  pierces: number | null;
  bends: number | null;
  cuttingProcess: string | null;
  cuttingMin: number | null;
  cycleSec: number;
  netWeightG: number | null;
  scrapWeightG: number | null;
  grossWeightG: number | null;
  grossMaterialCost: number | null;
  scrapRecoveryCost: number | null;
  materialCost: number | null;
  operations: PackOperation[];
  machineCost: number;
  labourCost: number;
  processCost: number;
  partCost: number | null;
  quote: PackQuote | null;
  currency: string;
  currencySymbol: string;
}

export type PackQuoteLineKey =
  'materialOverhead' | 'processOverhead' | 'rejection' | 'sga' | 'profit' | 'packing';

export interface PackQuote {
  factory: string;
  ratesFrom: 'organization' | 'default';
  lines: { key: PackQuoteLineKey; label: string; pct: number; amount: number }[];
  additions: number;
  total: number;
}

export interface PackAiStep {
  useCase: string;
  runKind: 'production' | 'test';
  model: string;
  calls: number;
  inputTokens: number;
  cacheReadTokens: number;
  cacheWriteTokens: number;
  outputTokens: number;
  webSearches: number;
  costUsd: number;
}

async function blobOf(path: string, params?: Record<string, string>): Promise<Blob> {
  const qs = params ? new URLSearchParams(params).toString() : '';
  const res = await fetch(`${apiConfig.endpoints.api.v1}${path}${qs ? `?${qs}` : ''}`);
  if (!res.ok) throw new Error(`${path} answered ${res.status}`);
  return res.blob();
}

export const drawingPacksApi = {
  row: (itemId: string, location?: string) =>
    apiClient.get<PackRow>(`/drawing-packs/items/${itemId}/row`, {
      ...(location ? { params: { location } } : {}),
      timeout: 120_000,
    }),
  aiSpend: (bomId: string) =>
    apiClient.get<PackAiStep[]>(`/drawing-packs/${bomId}/ai-spend`),
  dxf: (itemId: string) => blobOf(`/drawing-packs/items/${itemId}/dxf`),
  costReport: (itemId: string, location?: string) =>
    blobOf(
      `/cost-analysis/bom-item/${itemId}/excel`,
      location ? { location } : undefined,
    ),
};
