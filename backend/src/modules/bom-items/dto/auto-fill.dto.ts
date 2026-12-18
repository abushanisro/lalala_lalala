export class AutoFillGeometryDto {
  volume: number;
  surfaceArea: number;
  boundingBox: { length: number; width: number; height: number };
  holeCount: number;
  pocketCount: number;
  thinWallCount: number;
  weight: number;
  bendCount: number;
  cutLengthMm: number;
  sheetThicknessMm: number;
  pierceCount: number;
  flatPatternAreaMm2: number;
  holeDiameters: number[];
  bendRadii: number[];
}

export class AutoFillSuggestionsDto {
  name: string;
  partNumber: string;
  materialGrade: string;
  materialId: string | null;
  density: number | null;
  processType: string | null;
  suggestedMachine: string | null;
  familyClassification: string | null;
  familyConfidence: number | null;
}

export class AutoFillResponseDto {
  fileName: string;
  geometry: AutoFillGeometryDto;
  suggestions: AutoFillSuggestionsDto;
  featureGraph: object;
}
