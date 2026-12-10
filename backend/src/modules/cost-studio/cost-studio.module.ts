import { Module } from '@nestjs/common';

import { CheckpointStore } from './checkpoint.store';
import { CostChangeService } from './cost-change.service';
import { CostStudioChangesController, CostStudioCheckpointsController, CostStudioFeaturesController, CostStudioTurnsController } from './cost-studio.controller';
import { CostStudioService } from './cost-studio.service';
import { PartAnalysisService } from './part-analysis.service';
import { PartDfmService } from './part-dfm.service';
import { DatabaseModule } from '../../common/database/database.module';
import { FxModule } from '../../common/fx/fx.module';
import { QuoteRatesModule } from '../../common/quote-rates/quote-rates.module';
import { BOMItemsModule } from '../bom-items/bom-items.module';
import { CalculatorsModule } from '../calculators/calculators.module';
import { InspectionPlanModule } from '../inspection-plan/inspection-plan.module';
import { MHRModule } from '../mhr/mhr.module';
import { ProcessesModule } from '../processes/processes.module';
import { RawMaterialsModule } from '../raw-materials/raw-materials.module';
import { VendorsModule } from '../vendors/vendors.module';

/**
 * The cost workspace beside a chat: changing the inputs of a part's cost through the services that own them, undoing a change, and
 * the chat's own turns. AiBudgetService comes from the global AiModule; the Master Data modules are what the chat looks things up in,
 * and the inspection plan module what it reads a part's measuring instruments from.
 */
@Module({
  imports: [DatabaseModule, BOMItemsModule, RawMaterialsModule, MHRModule, VendorsModule, ProcessesModule, CalculatorsModule, QuoteRatesModule, FxModule, InspectionPlanModule],
  controllers: [CostStudioChangesController, CostStudioCheckpointsController, CostStudioFeaturesController, CostStudioTurnsController],
  providers: [CostChangeService, CheckpointStore, CostStudioService, PartAnalysisService, PartDfmService],
  exports: [CostChangeService],
})
export class CostStudioModule {}
