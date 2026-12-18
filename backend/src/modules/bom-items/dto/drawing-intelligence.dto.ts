import { Type } from 'class-transformer';
import {
  IsString,
  IsNumber,
  IsArray,
  IsOptional,
  ValidateNested,
  Min,
  Max,
  Matches,
  IsBoolean,
  IsIn,
} from 'class-validator';

export class ThreadCalloutDto {
  @IsString()
  size!: string;

  @IsOptional()
  @IsNumber()
  pitch?: number;

  @IsNumber()
  @Min(1)
  count!: number;

  @IsOptional()
  @IsBoolean()
  countStated?: boolean;

  @IsOptional()
  @IsBoolean()
  pitchStated?: boolean;

  @IsOptional()
  @IsString()
  toleranceClass?: string | null;

  @IsOptional()
  @IsIn(['internal', 'external'])
  threadKind?: 'internal' | 'external' | null;

  @IsOptional()
  @IsNumber()
  @Min(0)
  lengthMm?: number | null;

  @IsString()
  standard!: string;

  @IsNumber()
  @Min(0)
  @Max(1)
  extractionConfidence!: number;

  @IsString()
  extractionSource!: string;
}

export class KnurlCalloutDto {
  @IsOptional()
  @IsIn(['diamond', 'straight', 'diagonal', 'crossed'])
  pattern?: string | null;

  @IsOptional()
  @IsIn(['fine', 'medium', 'coarse'])
  grade?: string | null;

  @IsOptional()
  @IsNumber()
  @Min(0)
  pitchMm?: number | null;

  @IsOptional()
  @IsNumber()
  @Min(0)
  tpi?: number | null;

  @IsOptional()
  @IsNumber()
  @Min(0)
  diameterMm?: number | null;

  @IsOptional()
  @IsNumber()
  @Min(0)
  lengthMm?: number | null;

  @IsString()
  text!: string;

  @IsString()
  extractionSource!: string;
}

export class MachiningAllowanceCalloutDto {
  @IsString()
  text!: string;

  @IsOptional()
  @IsNumber()
  @Min(0)
  allowance_mm!: number | null;

  @IsOptional()
  @Matches(/^[A-K]$/)
  rmag!: string | null;

  @IsOptional()
  @IsNumber()
  @Min(1)
  @Max(16)
  dctg!: number | null;
}

class DrawingDimensionsDto {
  @IsNumber()
  L!: number;

  @IsNumber()
  W!: number;

  @IsNumber()
  H!: number;
}

export class DrawingIntelligenceDto {
  @IsString()
  material!: string;

  @IsNumber()
  @Min(0)
  @Max(1)
  material_confidence!: number;

  @IsString()
  process!: string;

  @ValidateNested()
  @Type(() => DrawingDimensionsDto)
  dimensions_mm!: DrawingDimensionsDto;

  @IsNumber()
  tightest_tolerance_mm!: number;

  @IsNumber()
  @Min(0)
  @Max(1)
  tolerance_confidence!: number;

  @IsNumber()
  surface_finish_ra!: number;

  @IsNumber()
  @Min(0)
  @Max(1)
  surface_finish_confidence!: number;

  @IsNumber()
  sheet_thickness_mm!: number;

  @IsNumber()
  @Min(0)
  @Max(1)
  sheet_thickness_confidence!: number;

  @IsNumber()
  bend_count!: number;

  @IsString()
  heat_treatment!: string;

  @IsString()
  coating!: string;

  @IsOptional()
  @IsString()
  chemical_milling?: string;

  @IsOptional()
  @IsString()
  gear_quality?: string;

  @IsOptional()
  @IsString()
  gear_shaving?: string;

  @IsOptional()
  @IsString()
  gear_shaping?: string;

  @IsOptional()
  @IsString()
  polygon_callout?: string;

  @IsOptional()
  @ValidateNested()
  @Type(() => MachiningAllowanceCalloutDto)
  machining_allowance?: MachiningAllowanceCalloutDto | null;

  @IsString()
  complexity!: string;

  @IsArray()
  @ValidateNested({ each: true })
  @Type(() => ThreadCalloutDto)
  threads!: ThreadCalloutDto[];

  @IsOptional()
  @IsArray()
  @ValidateNested({ each: true })
  @Type(() => KnurlCalloutDto)
  knurls?: KnurlCalloutDto[];

  @IsArray()
  gdt_callouts!: unknown[];

  @IsArray()
  clearanceHoles!: unknown[];

  @IsString()
  general_tolerances!: string;

  @IsString()
  drawing_revision!: string;

  @IsString()
  drawing_number!: string;

  @IsString()
  drawing_notes!: string;

  @IsNumber()
  @Min(0)
  @Max(1)
  drawing_intelligence_confidence!: number;

  @IsString()
  analyzedAt!: string;

  @IsString()
  parserVersion!: string;
}
