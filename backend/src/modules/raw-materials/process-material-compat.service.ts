import { Injectable } from '@nestjs/common';

import { compatRules, type CompatRules, type MaterialRow } from './process-material-compat';
import { DatabaseService } from '../../common/database/database.service';
import { readAllRows } from '../../common/database/read-all-rows';
import { Logger } from '../../common/logger/logger.service';

/** Master Data changes rarely, and the two facts are read before every pick and every written plan: one reading serves this long. */
const KEEP_MS = 5 * 60_000;
const NOTHING_KNOWN: CompatRules = { kinds: new Map(), classesOf: new Map() };

/**
 * Reads the two facts process-material-compat.ts decides from: every material's type, class and group, and which material groups
 * each process group can be given. Read as the person, so an organization sees its own materials; kept per organization, never
 * across them. A reading that fails knows nothing: then no process is ruled out, which is how things stood before this existed.
 */
@Injectable()
export class ProcessMaterialCompatService {
  private readonly kept = new Map<string, { until: number; rules: CompatRules }>();

  constructor(private readonly database: DatabaseService, private readonly logger: Logger) {}

  async rules(caller: { organizationId: string; accessToken: string }, now: number = Date.now()): Promise<CompatRules> {
    const held = this.kept.get(caller.organizationId);
    if (held && held.until > now) return held.rules;
    try {
      const client = this.database.getUserClient(caller.accessToken);
      const [materials, links] = await Promise.all([
        readAllRows<MaterialRow>((from, to) => client.from('raw_materials').select('material_type, material_class, material_group').order('id', { ascending: true }).range(from, to)),
        client.from('process_material_groups').select('process_group, material_group'),
      ]);
      const failed = materials.error ?? links.error;
      if (failed) throw new Error(failed.message);
      const rules = compatRules(materials.data, ((links.data ?? []) as { process_group: string; material_group: string }[])
        .map(link => ({ processGroup: link.process_group, materialGroup: link.material_group })));
      this.kept.set(caller.organizationId, { until: now + KEEP_MS, rules });
      return rules;
    } catch (error) {
      this.logger.warn(`Materials and their process groups were not read, so no process is ruled out by material: ${error instanceof Error ? error.message : String(error)}`, 'ProcessMaterialCompatService');
      return NOTHING_KNOWN;
    }
  }
}
