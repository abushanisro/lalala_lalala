import { Injectable } from '@nestjs/common';

import { AnalysisRunService } from '../bom-items/services/analysis-run.service';
import { BomItemReanalysisService } from '../bom-items/services/bom-item-reanalysis.service';

export interface AnalysisCaller {
  userId: string;
  organizationId: string;
  token: string;
}

@Injectable()
export class PartAnalysisService {
  constructor(
    private readonly reanalysis: BomItemReanalysisService,
    private readonly analyses: AnalysisRunService,
  ) {}

  async analyse(bomItemId: string, caller: AnalysisCaller): Promise<void> {
    await this.reanalysis.reanalyze(bomItemId, caller.userId, caller.token);
    await this.analyses.ensureCurrent({
      bomItemId,
      userId: caller.userId,
      organizationId: caller.organizationId,
      token: caller.token,
      leaveCostToCaller: true,
    });
  }
}
