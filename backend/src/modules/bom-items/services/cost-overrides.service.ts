import {
  Injectable,
  InternalServerErrorException,
  BadRequestException,
} from '@nestjs/common';
import { DatabaseService } from '../../../common/database/database.service';

import { MACHINE_REGISTRY } from '../costing/shared/core/default-rates.constants';
import type { CostSummaryDto } from '../dto/cost-breakdown.dto';
import { RateResolutionService } from './rate-resolution.service';

import { BOMItemsService } from '../bom-items.service';
import { r2 } from '../costing/shared/core/engine-kernel';

@Injectable()
export class CostOverridesService {
  constructor(
    private readonly items: BOMItemsService,
    private readonly databaseService: DatabaseService,
    private readonly rateResolutionService: RateResolutionService,
  ) {}

  async fetchMachineOverrides(bomItemId: string, accessToken: string, location: string) {
    return this.rateResolutionService.fetchMachineOverrides(
      bomItemId,
      accessToken,
      location,
    );
  }

  async setMachineOverride(
    bomItemId: string,
    userId: string,
    accessToken: string,
    processKey: string,
    mhrRecordId: string | null,
    location: string,
  ): Promise<{ processKey: string; mhrRecordId: string | null; location: string }> {
    await this.items.findOne(bomItemId, userId, accessToken);
    const client = this.databaseService.getClient(accessToken);

    if (mhrRecordId === null) {
      const { error } = await client
        .from('bom_item_machine_overrides')
        .delete()
        .eq('bom_item_id', bomItemId)
        .eq('process_key', processKey)
        .eq('location', location);
      if (error)
        throw new InternalServerErrorException(
          `Failed to clear machine override: ${error.message}`,
        );
      return { processKey, mhrRecordId: null, location };
    }

    const { data: machine, error: mhrError } = await client
      .from('mhr_records')
      .select('id, location, machine_class')
      .eq('id', mhrRecordId)
      .maybeSingle();
    if (mhrError || !machine)
      throw new BadRequestException(`MHR record ${mhrRecordId} not found`);

    const pickedClass = (machine as { machine_class?: string | null }).machine_class;
    if (!(processKey in MACHINE_REGISTRY) && pickedClass !== processKey) {
      throw new BadRequestException(
        `Unknown process key: ${processKey}` +
          (pickedClass ? ` (the machine is a ${pickedClass})` : ''),
      );
    }

    const machineLocation = (machine as { location?: string | null }).location;
    if (machineLocation && machineLocation !== location) {
      throw new BadRequestException(
        `Machine ${mhrRecordId} belongs to ${machineLocation} — it cannot be forced into a ${location} costing. ` +
          `Switch the Digital Factory to ${machineLocation} or pick a ${location} machine.`,
      );
    }

    const { error } = await client.from('bom_item_machine_overrides').upsert(
      {
        bom_item_id: bomItemId,
        process_key: processKey,
        location,
        mhr_record_id: mhrRecordId,
        overridden_by: userId,
        overridden_at: new Date().toISOString(),
      },
      { onConflict: 'bom_item_id,process_key,location' },
    );
    if (error)
      throw new InternalServerErrorException(
        `Failed to save machine override: ${error.message}`,
      );
    return { processKey, mhrRecordId, location };
  }

  async fetchCostOverrides(bomItemId: string, accessToken: string, location: string) {
    return this.rateResolutionService.fetchCostOverrides(
      bomItemId,
      accessToken,
      location,
    );
  }

  applyCostOverrides(result: CostSummaryDto, overrides: Map<string, number>): void {
    if (overrides.size === 0) return;

    const matRateOv = overrides.get('mat_rate');
    if (matRateOv != null && result.materialCostPerKg > 0) {
      const scale = matRateOv / result.materialCostPerKg;
      result.materialCost = r2(result.materialCost * scale);
      result.materialCostPerKg = matRateOv;
      result.materialSource = 'db';
    }

    for (const line of result.processLines) {
      const rateOv = overrides.get(`${line.process}::rate`);
      const cycleOv = overrides.get(`${line.process}::cycleMin`);
      if (rateOv == null && cycleOv == null) continue;
      line.hourlyRate = rateOv ?? line.hourlyRate;
      line.cycleTimeMin = cycleOv ?? line.cycleTimeMin;
      line.runCost = r2((line.hourlyRate / 60) * line.cycleTimeMin);
      line.totalCost = r2(line.setupCost + line.runCost);
    }

    result.totalProcessCost = r2(
      result.processLines.reduce((s, l) => s + l.totalCost, 0),
    );
    result.totalCost = r2(result.materialCost + result.totalProcessCost);
  }

  async setCostOverride(
    bomItemId: string,
    userId: string,
    accessToken: string,
    fieldKey: string,
    value: number | null,
    location: string,
  ): Promise<{ fieldKey: string; value: number | null; location: string }> {
    await this.items.findOne(bomItemId, userId, accessToken);
    const client = this.databaseService.getClient(accessToken);

    if (value === null) {
      const { error } = await client
        .from('bom_item_cost_overrides')
        .delete()
        .eq('bom_item_id', bomItemId)
        .eq('field_key', fieldKey)
        .eq('location', location);
      if (error)
        throw new InternalServerErrorException(
          `Failed to clear cost override: ${error.message}`,
        );
      return { fieldKey, value: null, location };
    }

    if (!Number.isFinite(value) || value <= 0) {
      throw new BadRequestException(
        `Cost override value must be a positive number: ${value}`,
      );
    }

    const { error } = await client.from('bom_item_cost_overrides').upsert(
      {
        bom_item_id: bomItemId,
        location,
        field_key: fieldKey,
        value,
        overridden_by: userId,
        overridden_at: new Date().toISOString(),
      },
      { onConflict: 'bom_item_id,location,field_key' },
    );
    if (error)
      throw new InternalServerErrorException(
        `Failed to save cost override: ${error.message}`,
      );
    return { fieldKey, value, location };
  }
}
