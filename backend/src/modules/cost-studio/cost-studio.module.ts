import { Module } from '@nestjs/common';

import { CheckpointStore } from './checkpoint.store';
import { CostChangeService } from './cost-change.service';
import {
  CostStudioChangesController,
  CostStudioCheckpointsController,
  CostStudioFeaturesController,
  CostStudioTurnsController,
} from './cost-studio.controller';
import { CostStudioService } from './cost-studio.service';
import { PartAnalysisService } from './part-analysis.service';
import { DatabaseModule } from '../../common/database/database.module';
import { FxModule } from '../../common/fx/fx.module';
import { QuoteRatesModule } from '../../common/quote-rates/quote-rates.module';
import { BOMItemsModule } from '../bom-items/bom-items.module';
import { CalculatorsModule } from '../calculators/calculators.module';
import { DfmModule } from '../dfm/dfm.module';
import { InspectionPlanModule } from '../inspection-plan/inspection-plan.module';
import { MHRModule } from '../mhr/mhr.module';
import { ProcessesModule } from '../processes/processes.module';
import { RawMaterialsModule } from '../raw-materials/raw-materials.module';
import { VendorsModule } from '../vendors/vendors.module';

@Module({
  imports: [
    DatabaseModule,
    BOMItemsModule,
    RawMaterialsModule,
    MHRModule,
    VendorsModule,
    ProcessesModule,
    CalculatorsModule,
    QuoteRatesModule,
    FxModule,
    InspectionPlanModule,
    DfmModule,
  ],
  controllers: [
    CostStudioChangesController,
    CostStudioCheckpointsController,
    CostStudioFeaturesController,
    CostStudioTurnsController,
  ],
  providers: [CostChangeService, CheckpointStore, CostStudioService, PartAnalysisService],
  exports: [CostChangeService],
})
export class CostStudioModule {}
