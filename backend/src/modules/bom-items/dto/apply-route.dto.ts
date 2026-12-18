import { SAND_CASTING_ROUTE_ID } from '../costing/casting/sand/sand-route-comparison';
import { INVESTMENT_CASTING_ROUTE_ID } from '../costing/casting/investment/investment-route-comparison';
import { HYDROFORMING_ROUTE_IDS } from '../costing/hydroforming/hydroforming-route-comparison';
import { ROLL_FORMING_ROUTE_IDS } from '../costing/roll-forming/roll-forming-route-comparison';
import { POWDER_METAL_ROUTE_ID } from '../costing/powder-metal/powder-metal-route-comparison';
import { TWO_MODEL_ROUTE_ID } from '../costing/two-model/two-model-route-comparison';
import { OTHER_MOLDING_ROUTE_IDS } from '../costing/plastic-molding/molding-route-projection';
import {
  IsString,
  IsOptional,
  IsInt,
  Min,
  IsIn,
  IsArray,
  ArrayMinSize,
  ArrayMaxSize,
  ValidateNested,
} from 'class-validator';
import { Type } from 'class-transformer';
import type { RouteId } from './route-comparison.dto';
import {
  getCuttingRouteIds,
  getFormingRouteIds,
  getMachiningRouteIds,
} from '../costing/shared/core/manufacturing-process-registry';
import { LOCATION_INFO } from '../costing/shared/core/default-rates.constants';
import {
  DIE_CASTING_PROCESSES,
  dieCastingRouteId,
} from '../costing/casting/die-casting-process-choice';
import { FORGING_ROUTE_IDS } from '../costing/forging/forging-route-comparison';
import { COMPOSITES_ROUTE_IDS } from '../costing/composites/composites-route-comparison';
import { ADDITIVE_ROUTE_IDS } from '../costing/additive/additive-route-comparison';
import { BAR_TUBE_ROUTE_IDS } from '../costing/bar-tube/bar-tube-route-comparison';
import { ROTO_BLOW_ROUTE_IDS } from '../costing/roto-blow/roto-blow-route-comparison';
import { PCB_ROUTE_IDS } from '../costing/pcb/pcb-route-comparison';
import { ASSEMBLY_ROUTE_IDS } from '../costing/assembly/assembly-route-comparison';
import { PART_ASSEMBLY_ROUTE_IDS } from '../costing/part-assembly/part-assembly-route-comparison';
import { INSERT_MOLDING_ROUTE_IDS } from '../costing/plastic-molding/insert/insert-molding';
import { MULTI_SHOT_ROUTE_IDS } from '../costing/plastic-molding/multi-shot/multi-shot';
import { MULTI_SPINDLE_ROUTE_IDS } from '../costing/multi-spindle/multi-spindle-route-comparison';

const SUPPORTED_LOCATIONS = Object.keys(LOCATION_INFO);

export const VALID_ROUTE_IDS: RouteId[] = [
  ...getCuttingRouteIds(),
  ...getFormingRouteIds(),
  ...getMachiningRouteIds(),
  'injection-molding',
  'im-small-50t',
  'im-standard-200t',
  'im-large-500t',
  ...OTHER_MOLDING_ROUTE_IDS,
  ...DIE_CASTING_PROCESSES.map(dieCastingRouteId),
  ...FORGING_ROUTE_IDS,
  ...COMPOSITES_ROUTE_IDS,
  ...ADDITIVE_ROUTE_IDS,
  ...BAR_TUBE_ROUTE_IDS,
  ...ROTO_BLOW_ROUTE_IDS,
  ...PCB_ROUTE_IDS,
  ...HYDROFORMING_ROUTE_IDS,
  ...ROLL_FORMING_ROUTE_IDS,
  ...ASSEMBLY_ROUTE_IDS,
  ...PART_ASSEMBLY_ROUTE_IDS,
  ...INSERT_MOLDING_ROUTE_IDS,
  ...MULTI_SHOT_ROUTE_IDS,
  ...MULTI_SPINDLE_ROUTE_IDS,
  SAND_CASTING_ROUTE_ID,
  INVESTMENT_CASTING_ROUTE_ID,
  POWDER_METAL_ROUTE_ID,
  TWO_MODEL_ROUTE_ID,
];

export const AUTO_ROUTE_ID = 'auto';

export const CUSTOM_ROUTE_NOTE = 'auto_fill_from_custom_route:';

export class ApplyRouteDto {
  @IsString()
  @IsIn([...VALID_ROUTE_IDS, AUTO_ROUTE_ID])
  routeId!: string;

  @IsOptional()
  @IsInt()
  @Min(1)
  @Type(() => Number)
  batchSize?: number;

  @IsString()
  @IsIn(SUPPORTED_LOCATIONS)
  location!: string;
}

export interface ApplyRouteResult {
  created: number;
  operations: string[];
  routeLabel: string;
  routeId: string;
  replacedRouteId?: string;
  replacedBecause?: string;
  noCostFeatures?: string[];
}

const VALID_BASE_CUTTING_ROUTE_IDS = getCuttingRouteIds();

export class ApplyCustomRouteStepDto {
  @IsString()
  process!: string;

  @IsOptional()
  @IsString()
  processGroup?: string;

  @IsOptional()
  @IsString()
  processRoute?: string;

  @IsOptional()
  @IsString()
  machineClass?: string;
}

export const MAX_CUSTOM_ROUTE_STEPS = 50;

export class ApplyCustomRouteDto {
  @IsString()
  @IsIn(VALID_BASE_CUTTING_ROUTE_IDS)
  baseCuttingRouteId!: string;

  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(MAX_CUSTOM_ROUTE_STEPS)
  @ValidateNested({ each: true })
  @Type(() => ApplyCustomRouteStepDto)
  steps!: ApplyCustomRouteStepDto[];

  @IsOptional()
  @IsInt()
  @Min(1)
  @Type(() => Number)
  batchSize?: number;

  @IsString()
  @IsIn(SUPPORTED_LOCATIONS)
  location!: string;
}

export interface ApplyCustomRouteResult {
  created: number;
  operations: string[];
  routeLabel: string;
  needsManualCycleTime: string[];
}
