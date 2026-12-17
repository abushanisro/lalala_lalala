import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import {
  ArrayMaxSize, IsArray, IsBoolean, IsIn, IsInt, IsNumber, IsOptional, IsPositive, IsString, IsUUID, Matches, Max, MaxLength, Min, MinLength, ValidateIf, ValidateNested,
} from 'class-validator';

import { LOCATION_INFO } from '../../bom-items/costing/shared/core/default-rates.constants';
import { costedProcessGroups } from '../../bom-items/costing/shared/core/part-family-process-group';
import { GTOL_CATEGORIES } from '../../bom-items/costing/shared/tolerance/process-capability';
import { MAX_EXCLUDED_OPERATIONS, MAX_OPERATION_NAME } from '../../bom-items/excluded-operations';
import { CHANGE_SETTINGS, type ChangeSetting, type SettingValue } from '../cost-change';

const SUPPORTED_LOCATIONS = Object.keys(LOCATION_INFO);
/** The most tolerances one change enters: a requirement on every feature of a kind, of a part with many. */
export const MAX_TOLERANCE_CHANGES = 200;

/** The scenario fields a change may set. Each is an input of the cost; none is a cost. */
export class ScenarioChangeDto {
  @ApiPropertyOptional() @IsOptional() @IsString() @MinLength(1) @MaxLength(300)
  materialGrade?: string;

  @ApiPropertyOptional() @IsOptional() @IsNumber() @Min(1) @Type(() => Number)
  annualVolume?: number;

  @ApiPropertyOptional() @IsOptional() @IsNumber() @Min(0.1) @Max(100) @Type(() => Number)
  productionLifeYears?: number;

  @ApiPropertyOptional({ nullable: true, description: 'A number fixes the batch size; null returns it to the one derived from the annual volume.' })
  @IsOptional() @ValidateIf((_o, v) => v !== null) @IsInt() @Min(1) @Type(() => Number)
  batchSize?: number | null;

  @ApiPropertyOptional() @IsOptional() @IsIn(SUPPORTED_LOCATIONS)
  location?: string;

  @ApiPropertyOptional({ nullable: true, description: "The region of the factory's country the part is costed in, by its key (GET /machine-rates/regions); null returns it to the country's default region." })
  @IsOptional() @ValidateIf((_o, v) => v !== null) @IsString() @MinLength(1) @MaxLength(80)
  region?: string | null;
}

export class SettingChangeDto {
  @ApiProperty({ enum: CHANGE_SETTINGS }) @IsIn(CHANGE_SETTINGS)
  key!: ChangeSetting;

  @ApiProperty({ nullable: true, description: 'A number, a word or true / false; null returns the setting to the engine\'s own.' })
  @ValidateIf((_o, v) => v !== null && typeof v !== 'boolean' && typeof v !== 'number') @IsString() @MaxLength(100)
  value!: SettingValue;
}

export class CalculatorInputChangeDto {
  @ApiProperty() @IsString() @MinLength(1) @MaxLength(200)
  calculator!: string;

  @ApiProperty() @IsString() @MinLength(1) @MaxLength(200)
  field!: string;

  @ApiProperty({ nullable: true, description: 'The part\'s own value for the field; null returns the field to its calculator.' })
  @ValidateIf((_o, v) => v !== null) @IsNumber() @IsPositive()
  value!: number | null;
}

export class ToleranceChangeDto {
  @ApiProperty({ description: "The feature, by its key in the part's tolerances (GET /bom-items/:id/feature-tolerances)." }) @IsString() @MinLength(1) @MaxLength(200)
  featureKey!: string;

  @ApiProperty({ enum: GTOL_CATEGORIES }) @IsIn(GTOL_CATEGORIES)
  category!: string;

  @ApiProperty({ nullable: true, description: 'The required value (mm; µm for a roughness; degrees for a bend angle); null returns it to what the drawing or the model states.' })
  @ValidateIf((_o, v) => v !== null) @IsNumber() @IsPositive()
  value!: number | null;
}

/** What a change sets: inputs of a part's cost, and why. It has no cost, price or rate in it. Also what the chat's change tool takes. */
export class OperationChangeDto {
  @ApiProperty({ description: 'The operation, by the name it has in the part\'s cost ("Tapping").' }) @IsString() @MinLength(1) @MaxLength(MAX_OPERATION_NAME)
  operation!: string;

  @ApiProperty({ description: 'true removes the operation from the part\'s cost until it is put back; false puts it back.' }) @IsBoolean()
  excluded!: boolean;
}

export class CostChangeBodyDto {
  @ApiProperty({ description: 'Why, in the person\'s words.' }) @IsString() @MinLength(3) @MaxLength(300)
  reason!: string;

  @ApiPropertyOptional({ type: ScenarioChangeDto }) @IsOptional() @ValidateNested() @Type(() => ScenarioChangeDto)
  scenario?: ScenarioChangeDto;

  @ApiPropertyOptional({ type: [SettingChangeDto] }) @IsOptional() @IsArray() @ArrayMaxSize(CHANGE_SETTINGS.length) @ValidateNested({ each: true }) @Type(() => SettingChangeDto)
  settings?: SettingChangeDto[];

  @ApiPropertyOptional({ type: [CalculatorInputChangeDto] }) @IsOptional() @IsArray() @ArrayMaxSize(20) @ValidateNested({ each: true }) @Type(() => CalculatorInputChangeDto)
  calculatorInputs?: CalculatorInputChangeDto[];

  @ApiPropertyOptional({ description: 'The process the part is made by: a process group with a cost model. The part is analysed for it and costed on the route its engine recommends.' })
  @IsOptional() @IsIn(costedProcessGroups())
  processGroup?: string;

  @ApiPropertyOptional({ description: "One of the routes the part's process offers: the part is costed on it." })
  @IsOptional() @IsString() @MaxLength(80) @Matches(/^[a-z0-9][a-z0-9_-]*$/i)
  routeId?: string;

  @ApiPropertyOptional({ type: [ToleranceChangeDto], description: "What is required of features of the part, as the Tolerance Editor enters it." })
  @IsOptional() @IsArray() @ArrayMaxSize(MAX_TOLERANCE_CHANGES) @ValidateNested({ each: true }) @Type(() => ToleranceChangeDto)
  tolerances?: ToleranceChangeDto[];

  @ApiPropertyOptional({ description: 'Cost the part again with its inputs as they are, on the route applied: no input changes.' })
  @IsOptional() @IsBoolean()
  recalculate?: boolean;

  @ApiPropertyOptional({ type: [OperationChangeDto], description: "Operations to remove from the part's cost, or to put back. A removed operation stays out of every later Apply." })
  @IsOptional() @IsArray() @ArrayMaxSize(MAX_EXCLUDED_OPERATIONS) @ValidateNested({ each: true }) @Type(() => OperationChangeDto)
  operations?: OperationChangeDto[];
}

/** A change to the inputs of one part's cost, as the route takes it. */
export class CostChangeDto extends CostChangeBodyDto {
  @ApiProperty() @IsUUID()
  bomItemId!: string;

  @ApiPropertyOptional({ description: 'The revision of the applied cost the caller read. When it has moved since, the change is refused (409 scenario_revision_conflict).' })
  @IsOptional() @IsInt() @Min(0)
  expectedRevision?: number;
}

export class RestoreCheckpointDto {
  @ApiPropertyOptional({ description: 'Restore although the part was changed since the checkpoint\'s own change: that later change is discarded too.' })
  @IsOptional() @IsBoolean()
  force?: boolean;
}
