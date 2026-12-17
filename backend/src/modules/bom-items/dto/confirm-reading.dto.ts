import { ApiProperty } from '@nestjs/swagger';
import { ArrayMaxSize, ArrayMinSize, ArrayUnique, IsArray, IsIn, IsNumber, IsPositive, IsString, MaxLength, MinLength, ValidateIf } from 'class-validator';

import { GTOL_CATEGORIES } from '../costing/shared/tolerance/process-capability';

/** A person's confirmation of a callout of the drawing's reading (PUT /bom-items/:id/drawing-reading/confirmations). */
export class ConfirmReadingDto {
  @ApiProperty({ description: "The callout as the drawing's reading states it (GET /bom-items/:id/feature-tolerances, detection.detected[].stated)." })
  @IsString() @MinLength(1) @MaxLength(300)
  stated!: string;

  @ApiProperty({ enum: GTOL_CATEGORIES, description: 'What it is a requirement of.' })
  @IsIn(GTOL_CATEGORIES)
  category!: string;

  @ApiProperty({ nullable: true, description: 'The value confirmed or corrected (mm; µm for a roughness; degrees for a bend angle; +/- for a size). null withdraws the confirmation.' })
  @ValidateIf((_o, v) => v !== null) @IsNumber() @IsPositive()
  value!: number | null;

  @ApiProperty({ type: [String], description: "The features it is on, by their keys in the part's tolerances." })
  @IsArray() @ArrayMinSize(0) @ArrayMaxSize(200) @ArrayUnique() @IsString({ each: true }) @MaxLength(200, { each: true })
  featureKeys!: string[];
}
