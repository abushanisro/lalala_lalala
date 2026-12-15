import { Injectable, Logger } from '@nestjs/common';

import { drawingDfm, type MaterialMatch } from './drawing-dfm';
import { isMachiningFamily } from '../../domain/part-family';
import { MachiningDfmService } from '../bom-items/costing/machining/dfm/machining-dfm.service';
import { familiesOfProcessGroup } from '../bom-items/costing/shared/core/part-family-process-group';
import { ToleranceReferenceService } from '../bom-items/costing/shared/tolerance/tolerance-reference.service';
import { RawMaterialsService } from '../raw-materials/raw-materials.service';

import type { DfmReport } from './dfm-report';
import type { DrawingFactsInput } from './drawing-facts';

export interface DfmCaller { userId: string; token: string }

/** A process group is a machining process when the families it is costed as are machining families (Stock Machining: milled, turned, mill-turn). */
export const isMachinedProcess = (processGroup: string | null): boolean =>
  !!processGroup && familiesOfProcessGroup(processGroup).some((family) => isMachiningFamily(family));

/**
 * The DFM reports. Each is worked when asked from the staged reference tables (memory/), so a change to a table shows at once; nothing is
 * stored. The 2D path needs only a drawing reading: no part, no model.
 */
@Injectable()
export class DfmService {
  private readonly logger = new Logger(DfmService.name);

  constructor(
    private readonly tolerances: ToleranceReferenceService,
    private readonly machining: MachiningDfmService,
    private readonly materials: RawMaterialsService,
  ) {}

  /** The 2D report of a drawing reading for each process group (one per process the person is choosing among). */
  /** `options.material` false: the material is not matched against each process's materials (a quick screen of many processes; the check then says so). */
  async drawingReports(reading: DrawingFactsInput, processGroups: readonly (string | null)[], caller: DfmCaller, location?: string | null, options: { material?: boolean } = {}): Promise<DfmReport[]> {
    const [capability, machining] = await Promise.all([
      this.tolerances.get(location).catch((e: unknown) => ({ reference: null, missing: [e instanceof Error ? e.message : String(e)] })),
      processGroups.some(isMachinedProcess) ? this.machining.reference(reading.material ?? null).catch(() => null) : Promise.resolve(null),
    ]);
    return Promise.all(processGroups.map(async (process) => drawingDfm({
      reading, process, machined: isMachinedProcess(process),
      capability: capability.reference, capabilityMissing: capability.missing,
      machining, material: options.material === false ? null : await this.material(reading.material ?? null, process, caller),
    })));
  }

  /** How the material database holds the stated material for the process; null when it cannot be read (the check then says so). */
  private async material(stated: string | null, process: string | null, caller: DfmCaller): Promise<MaterialMatch | null> {
    if (!stated || !process) return null;
    try {
      const m = await this.materials.matchStated(stated, process, caller.userId, caller.token);
      return { found: m.found, reason: m.reason, options: m.options.map((o) => o.material.materialGrade || o.material.material) };
    } catch (e) {
      this.logger.warn(`material match for DFM failed: ${e instanceof Error ? e.message : String(e)}`);
      return null;
    }
  }
}
