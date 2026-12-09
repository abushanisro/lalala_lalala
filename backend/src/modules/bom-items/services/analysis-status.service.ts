import { castingWorkerAvailable } from '../../sand-casting/casting-config';
import { castingSourcePath } from '../../sand-casting/casting-source';
import { Injectable, InternalServerErrorException } from '@nestjs/common';

import { DatabaseService } from '../../../common/database/database.service';
import { isGeneratedProgram } from '../costing/cam/cam-time';

import { SandCastingService } from '../../sand-casting/sand-casting.service';
import { AutoFillService } from './auto-fill.service';
import type { BOMItemResponseDto } from '../dto/bom-item-response.dto';
import {
  castingStatusOf,
  currentFeatureGraphVersion,
  deriveAnalysisStatus,
  type AnalysisStatus,
} from '../analysis-status';

/** Reads what deriveAnalysisStatus needs beyond the item itself (the casting-analysis rows) and answers for one item. */
@Injectable()
export class AnalysisStatusService {
  constructor(
    private readonly sandCasting: SandCastingService,
    private readonly autoFill: AutoFillService,
    private readonly database: DatabaseService,
  ) {}

  /** What each of the part's generated CAM programs was generated from (camFingerprint; null: kept before it was recorded). */
  async camPrograms(itemId: string, token: string): Promise<(string | null)[]> {
    const { data, error } = await this.database.getUserClient(token).from('bom_item_nc_programs')
      .select('file_name, fingerprint:result->generated->>fingerprint').eq('bom_item_id', itemId);
    if (error) throw new InternalServerErrorException(`The part's CAM programs could not be read: ${error.message}`);
    return ((data ?? []) as { file_name: string; fingerprint: string | null }[])
      .filter((row) => isGeneratedProgram(row.file_name))
      .map((row) => row.fingerprint ?? null);
  }

  async forItem(item: BOMItemResponseDto, token: string): Promise<AnalysisStatus> {
    const sourcePath = castingSourcePath({ file_3d_path: item.file3dPath, file_step_path: item.fileStepPath });
    const statuses = sourcePath ? await this.sandCasting.currentStatuses(item.id, sourcePath, token) : [];
    const group = (item.scenarioOverrides as Record<string, unknown> | null | undefined)?.['processGroup'];
    const chosenFamilyHint = this.autoFill.familyHintForProcessGroup(typeof group === 'string' ? group : undefined) ?? null;
    return deriveAnalysisStatus(
      { ...item, chosenFamilyHint, chosenProcessGroup: typeof group === 'string' ? group : null },
      castingStatusOf(statuses), currentFeatureGraphVersion(), castingWorkerAvailable(), await this.camPrograms(item.id, token),
    );
  }
}
