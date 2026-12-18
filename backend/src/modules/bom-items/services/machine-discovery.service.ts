import { Injectable } from '@nestjs/common';
import { DatabaseService } from '../../../common/database/database.service';
import { cachedRead } from '../costing/shared/core/request-cache';

export type MachiningRouteRole =
  | 'primary_milling'
  | 'primary_turning'
  | 'primary_routing'
  | 'secondary_operation'
  | 'inspection';

@Injectable()
export class MachineDiscoveryService {
  constructor(private readonly databaseService: DatabaseService) {}

  async getEligibleClasses(
    role: MachiningRouteRole,
    location: string,
    accessToken: string,
  ): Promise<string[]> {
    const client = this.databaseService.getClient(accessToken);

    const rows = await cachedRead(
      `machining-eligible-classes:${role}:${location}`,
      async () => {
        const { data } = await client
          .from('mhr_records')
          .select(
            'machine_class, process_taxonomy!inner(process_group, machining_route_role)',
          )
          .eq('location', location)
          .eq('process_taxonomy.process_group', 'Machining')
          .eq('process_taxonomy.machining_route_role', role)
          .not('total_machine_hour_rate', 'is', null);
        return data;
      },
    );

    const classes = new Set<string>();
    for (const row of rows ?? []) {
      const machineClass = (row as { machine_class?: string | null }).machine_class;
      if (machineClass) classes.add(machineClass);
    }
    return [...classes].sort();
  }
}
