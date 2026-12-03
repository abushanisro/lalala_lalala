import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import { IsIn, IsInt, IsISO8601, IsNumber, IsOptional, IsString, Max, MaxLength, Min, MinLength } from 'class-validator';

import { TIME_SOURCES, type TimeSource } from '../costing/shared/actuals/time-accuracy';

/** One measured cycle time of one operation of a part, as a person records it. The estimate it is compared with is the server's own. */
export class RecordTimeActualDto {
  @ApiProperty({ description: "The applied cost line the time belongs to, by its name (as the part's cost lists it)." })
  @IsString() @MinLength(1) @MaxLength(200)
  operation!: string;

  @ApiPropertyOptional({ description: 'The machine class of that line. Needed only when the part has the operation on two machines.' })
  @IsOptional() @IsString() @MaxLength(100)
  machineClass?: string;

  @ApiProperty({ description: 'The measured cycle time, in seconds for one part.', minimum: 0.01, maximum: 604800 })
  @Type(() => Number) @IsNumber({ maxDecimalPlaces: 4 }) @Min(0.01) @Max(604_800)
  actualCycleSec!: number;

  @ApiProperty({ enum: TIME_SOURCES, description: 'How the time was measured.' })
  @IsIn(TIME_SOURCES)
  source!: TimeSource;

  @ApiProperty({ format: 'date', description: 'The day it was measured (YYYY-MM-DD).' })
  @IsISO8601({ strict: true })
  measuredOn!: string;

  @ApiPropertyOptional({ description: 'How many parts the time is the mean of.', minimum: 1 })
  @IsOptional() @Type(() => Number) @IsInt() @Min(1) @Max(10_000_000)
  partsMeasured?: number;

  @ApiPropertyOptional({ description: "The shop's own machine the time was measured on." })
  @IsOptional() @IsString() @MaxLength(200)
  shopMachine?: string;

  @ApiPropertyOptional()
  @IsOptional() @IsString() @MaxLength(1000)
  note?: string;
}
