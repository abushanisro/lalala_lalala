import { castingWorkerAvailable } from '../../sand-casting/casting-config';
import { castingSourcePath } from '../../sand-casting/casting-source';
import { Injectable, InternalServerErrorException } from '@nestjs/common';

import { DatabaseService } from '../../../common/database/database.service';
import { isGeneratedProgram } from '../costing/cam/cam-time';
import { costingBuildId } from '../costing-build';
import { CUSTOM_ROUTE_NOTE } from '../dto/apply-route.dto';

import { SandCastingService } from '../../sand-casting/sand-casting.service';
import { AutoFillService } from './auto-fill.service';
import type { BOMItemResponseDto } from '../dto/bom-item-response.dto';
import {
  appliedCostStatusOf,
  castingStatusOf,
  costedFromFingerprint,
  currentFeatureGraphVersion,
  deriveAnalysisStatus,
  type AnalysisStatus,
  type StoredProgramRef,
} from '../analysis-status';

/** Reads what deriveAnalysisStatus needs beyond the item itself (the casting-analysis rows, the NC programs, the applied route) and answers for one item. */
@Injectable()
export class AnalysisStatusService {
  constructor(
    private readonly sandCasting: SandCastingService,
    private readonly autoFill: AutoFillService,
    private readonly database: DatabaseService,
  ) {}

  /** The part's NC programs, generated or uploaded: which they are, and what each generated one was planned from (camFingerprint). */
  async programs(itemId: string, token: string): Promise<StoredProgramRef[]> {
    const { data, error } = await this.database.getUserClient(token).from('bom_item_nc_programs')
      .select('id, file_name, fingerprint:result->generated->>fingerprint').eq('bom_item_id', itemId);
    if (error) throw new InternalServerErrorException(`The part's CAM programs could not be read: ${error.message}`);
    return ((data ?? []) as { id: string; file_name: string; fingerprint: string | null }[])
      .map((row) => ({ id: row.id, generated: isGeneratedProgram(row.file_name), fingerprint: row.fingerprint ?? null }));
  }

  /** What the part's saved cost would be worked out from now (costedFromFingerprint): Apply records it on the applied scenario. */
  async costedFrom(item: BOMItemResponseDto, token: string): Promise<string> {
    return costedFromFingerprint(item, (await this.programs(item.id, token)).map((p) => p.id), costingBuildId());
  }

  async forItem(item: BOMItemResponseDto, token: string): Promise<AnalysisStatus> {
    const sourcePath = castingSourcePath({ file_3d_path: item.file3dPath, file_step_path: item.fileStepPath });
    const statuses = sourcePath ? await this.sandCasting.currentStatuses(item.id, sourcePath, token) : [];
    const group = (item.scenarioOverrides as Record<string, unknown> | null | undefined)?.['processGroup'];
    const chosenFamilyHint = this.autoFill.familyHintForProcessGroup(typeof group === 'string' ? group : undefined) ?? null;
    const programs = await this.programs(item.id, token);
    let cost = appliedCostStatusOf(item.scenarioOverrides, costedFromFingerprint(item, programs.map((p) => p.id), costingBuildId()));
    // A route a person built in the Workflow Builder is theirs: applying the saved scenario again would put the engine's own route in its
    // place, so its cost is not brought up to date by itself (read only when it is out of date: most reads never need it).
    if (cost === 'stale' && await this.hasHandBuiltRoute(item.id, token)) cost = 'not_required';
    return deriveAnalysisStatus(
      { ...item, chosenFamilyHint, chosenProcessGroup: typeof group === 'string' ? group : null },
      castingStatusOf(statuses), currentFeatureGraphVersion(), castingWorkerAvailable(),
      programs.filter((p) => p.generated).map((p) => p.fingerprint), cost,
    );
  }

  /** Whether the part's active operations are a route built in the Workflow Builder (ScenarioApplicationService.appliedRoute). */
  private async hasHandBuiltRoute(itemId: string, token: string): Promise<boolean> {
    const { data, error } = await this.database.getUserClient(token).from('process_cost_records').select('id')
      .eq('bom_item_id', itemId).eq('is_active', true).like('notes', `${CUSTOM_ROUTE_NOTE}%`).limit(1);
    if (error) throw new InternalServerErrorException(`The part's applied route could not be read: ${error.message}`);
    return (data ?? []).length > 0;
  }
}
