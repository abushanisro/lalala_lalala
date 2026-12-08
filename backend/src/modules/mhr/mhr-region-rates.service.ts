import { Injectable, InternalServerErrorException, Logger } from '@nestjs/common';
import { DatabaseService } from '../../common/database/database.service';
import { readAllRows } from '../../common/database/read-all-rows';
import { CostRegionDto, MachineRegionRateDto } from './dto/region-rates.dto';
import {
  CostRegionRow,
  MachineRegionRateRow,
  RegionCostInputRow,
  toCostRegions,
  toMachineRegionRate,
} from './region-rates';

/**
 * The cost of machines by region of a location (migration 1225): India's states and Hosur. Read as the caller, so row-level
 * security decides what is seen. Costing itself reads mhr_records, which holds the default region's figures.
 */
@Injectable()
export class MhrRegionRatesService {
  private readonly logger = new Logger(MhrRegionRatesService.name);

  constructor(private readonly databaseService: DatabaseService) {}

  /** The regions of a location with their power price and rent. A location with no regions gives an empty list. */
  async regions(location: string, accessToken: string): Promise<CostRegionDto[]> {
    const client = this.databaseService.getUserClient(accessToken);
    const [regions, inputs] = await Promise.all([
      client.from('cost_regions').select('location, region, name, state, cluster, is_default').eq('location', location)
        .overrideTypes<CostRegionRow[], { merge: false }>(),
      client.from('region_cost_inputs').select('region, currency, electricity_per_kwh, rent_per_m2_month, as_of').eq('location', location)
        .overrideTypes<RegionCostInputRow[], { merge: false }>(),
    ]);
    const error = regions.error ?? inputs.error;
    if (error) {
      this.logger.error(`Error reading cost regions of ${location}: ${error.message}`);
      throw new InternalServerErrorException('Unable to retrieve the regions. Please try again later.');
    }
    return toCostRegions(regions.data ?? [], inputs.data ?? []);
  }

  /** Every machine's rate in one region of a location, in the region's currency. */
  async machineRates(location: string, region: string, accessToken: string): Promise<MachineRegionRateDto[]> {
    const { data, error } = await readAllRows<MachineRegionRateRow>((from, to) => this.databaseService
      .getUserClient(accessToken)
      .from('machine_region_rates')
      .select('machine_id, region, currency, machine_price, direct_rate, indirect_rate, machine_rate, labour_rate, components, machine:mhr_records!inner(location, rate_fx:specs->>rate_fx)')
      .eq('region', region)
      .eq('machine.location', location)
      .order('machine_id', { ascending: true })
      .range(from, to)
      .overrideTypes<MachineRegionRateRow[], { merge: false }>());
    if (error) {
      this.logger.error(`Error reading machine rates of ${region}, ${location}: ${error.message}`);
      throw new InternalServerErrorException('Unable to retrieve the machine rates of the region. Please try again later.');
    }
    return data.map(toMachineRegionRate).filter((rate): rate is MachineRegionRateDto => rate !== null);
  }
}
