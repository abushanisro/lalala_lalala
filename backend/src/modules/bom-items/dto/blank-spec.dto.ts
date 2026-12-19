import type { CalculationTraceStep, ConfidenceLevel } from './cost-breakdown.dto';

export interface BlankSpecDto {
  form:
    | 'sheet'
    | 'round_bar'
    | 'hex_bar'
    | 'rectangular_bar'
    | 'square_bar'
    | 'plate'
    | 'round_tube'
    | 'billet'
    | 'extrusion'
    | 'casting'
    | 'granules'
    | 'forging';
  sizeLabel: string;
  forgedWeightKg?: number;
  grossWeightKg: number;
  netWeightKg: number;
  utilizationPct: number;
  wasteKg: number;
  wasteCost: number;
  nestingDimensionSource?:
    | 'cad_flat_pattern_bounding_rect'
    | 'drawing_flat_pattern_bounding_rect'
    | 'folded_3d_bounding_box';
  nestingDimensionConfidence?: 'verified' | 'fallback';
  sheetWidthMm?: number;
  sheetLengthMm?: number;
  partsPerSheet?: number;
  sheetSource?: string;
  kerfMm?: number;
  kerfSource?: string;
  edgeMarginMm?: number;
  candidateSheets?: Array<{ widthMm: number; lengthMm: number; source: string }>;
  sheetWeightKg?: number;
  sheetsRequired?: number;
  plannedParts?: number;
  excessPositions?: number;
  actualBatchGrossMaterialKg?: number;
  nestingMethod?: 'true_shape' | 'rectangle_grid_fallback';
  nestingFallbackReason?: string;
  calculatorId?: string;
  calculatorVersion?: number;
  calculationTrace?: CalculationTraceStep[];
  confidence?: ConfidenceLevel;
  stockFormOverrideNote?: string;
  stockVolumeMm3?: number;
  densityKgM3?: number;
}
