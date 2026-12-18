import { Module } from '@nestjs/common';

import { InspectionPlanController } from './inspection-plan.controller';
import { InspectionPlanService } from './inspection-plan.service';
import { BOMItemsModule } from '../bom-items/bom-items.module';

@Module({
  imports: [BOMItemsModule],
  controllers: [InspectionPlanController],
  providers: [InspectionPlanService],
  exports: [InspectionPlanService],
})
export class InspectionPlanModule {}
