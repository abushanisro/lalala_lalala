import { Module } from '@nestjs/common';

import { InspectionPlanController } from './inspection-plan.controller';
import { InspectionPlanService } from './inspection-plan.service';
import { BOMItemsModule } from '../bom-items/bom-items.module';

/**
 * A part's inspection plan: the measuring instrument for every tolerance of its features. It reads the part's tolerances through the
 * service that owns them (FeatureToleranceService, exported by the BOM items module) and the staged instrument catalogue.
 */
@Module({
  imports: [BOMItemsModule],
  controllers: [InspectionPlanController],
  providers: [InspectionPlanService],
  // The chats (modules/cost-studio, modules/copilot) read a part's plan from the service its own page asks.
  exports: [InspectionPlanService],
})
export class InspectionPlanModule {}
