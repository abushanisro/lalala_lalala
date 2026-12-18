import type { NestOutlineSource } from '../costing/sheet-metal/machine/nest-blank-source';

interface NestPlacementDto {
  xMm: number;
  yMm: number;
  rotationDeg: number;
}

export interface TrueNestResultDto {
  outlinePointsMm: number[][];
  holesMm: Array<{ cxMm: number; cyMm: number; diameterMm: number }>;
  outlineSource: NestOutlineSource;
  outlineNote: string | null;
  placementSource: 'cad_engine' | 'rectangle_grid';

  sheetWidthMm: number;
  sheetLengthMm: number;
  partsPerSheet: number;
  placements: NestPlacementDto[];
  utilizationPct: number;
  sheetsRequired: number | null;
  capped: boolean;
  blankIndex: number;
  blankCount: number;
}
