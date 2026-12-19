import { Injectable } from '@nestjs/common';
import type { DbClient } from '../../../../../common/db/postgrest-client';
import { MHRService } from '../../../../mhr/mhr.service';
import { cachedRead } from '../../shared/core/request-cache';
import { sandMachineFromRow, type SandMachine } from './sand-machines';
import {
  currentCostRegion,
  regionRateOverlay,
  rowAtRegionRates,
} from '../../shared/region/cost-region';

const SLIM =
  'id, machine_name, machine_class, location, mhr_usd_per_hour, usd_labor_rate_per_hr, operators, setup_time_hr, machine_power_kw, manufacturer_country, specs';

@Injectable()
export class SandMachineService {
  constructor(private readonly mhr: MHRService) {}

  getMachinesByClass(
    client: DbClient,
    machineClasses: readonly string[],
    location: string,
    typedColumns: readonly string[] = [],
  ): Promise<Record<string, SandMachine[]>> {
    const columns = [SLIM, ...typedColumns].join(', ');
    const region = currentCostRegion(location)?.region ?? '';
    return cachedRead(
      `sand-machines:${location}:${region}:${machineClasses.join(',')}:${typedColumns.join(',')}`,
      async () => {
        const { data, error } = await client
          .from('mhr_records')
          .select(columns)
          .in('machine_class', [...machineClasses])
          .eq('location', location)
          .order('id');
        const out: Record<string, SandMachine[]> = Object.fromEntries(
          machineClasses.map((c) => [c, []]),
        );
        if (error) return out;
        const overlay = await regionRateOverlay(client, location);
        const rows = ((data ?? []) as Array<Record<string, any>>).map((r) =>
          rowAtRegionRates(r, overlay),
        );
        const unpriced = rows
          .filter((r) => !(Number(r.mhr_usd_per_hour) > 0))
          .map((r) => r.id);
        const full = new Map<string, Record<string, any>>();
        if (unpriced.length) {
          const { data: fullRows } = await client
            .from('mhr_records')
            .select('*')
            .in('id', unpriced);
          for (const r of (fullRows ?? []) as Array<Record<string, any>>)
            full.set(String(r.id), r);
        }
        for (const row of rows) {
          const machine = sandMachineFromRow(
            row,
            (r) => {
              try {
                return this.mhr.engineHourRate(full.get(String(r.id)) ?? r);
              } catch {
                return null;
              }
            },
            typedColumns,
          );
          (out[machine.machineClass] ??= []).push(machine);
        }
        return out;
      },
    );
  }

  async getMachines(
    client: DbClient,
    machineClass: string,
    location: string,
  ): Promise<SandMachine[]> {
    return (
      (await this.getMachinesByClass(client, [machineClass], location))[machineClass] ??
      []
    );
  }
}
