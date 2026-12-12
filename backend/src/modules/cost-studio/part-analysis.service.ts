import { Injectable } from '@nestjs/common';

import { AnalysisRunService } from '../bom-items/services/analysis-run.service';
import { BomItemReanalysisService } from '../bom-items/services/bom-item-reanalysis.service';

export interface AnalysisCaller { userId: string; organizationId: string; token: string }

/**
 * A part's analysis as the chat beside the part needs it made current: its features are those of its 3D model, read for the process
 * it is made by now. The model itself is the person's own CAD file and is never changed here.
 */
@Injectable()
export class PartAnalysisService {
  constructor(
    private readonly reanalysis: BomItemReanalysisService,
    private readonly analyses: AnalysisRunService,
  ) {}

  /**
   * Analyses the part again for the process it is made by now, then makes whatever else that process needs (a casting analysis)
   * current. Run after the process changed, before the Apply.
   */
  async analyse(bomItemId: string, caller: AnalysisCaller): Promise<void> {
    await this.reanalysis.reanalyze(bomItemId, caller.userId, caller.token);
    // The caller applies the part next, for its new process: the run does not apply the old scenario first.
    await this.analyses.ensureCurrent({ bomItemId, userId: caller.userId, organizationId: caller.organizationId, token: caller.token, leaveCostToCaller: true });
  }
}
