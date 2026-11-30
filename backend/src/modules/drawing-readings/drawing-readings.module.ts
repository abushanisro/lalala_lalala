import { Module } from '@nestjs/common';

import {
  DrawingReadingsController, DrawingSolidsController, IntakeAnswersController, IntakeBriefsController, IntakePicksController, IntakePlansController, IntakeTitlesController,
} from './drawing-readings.controller';
import { DrawingReadingsService } from './drawing-readings.service';
import { DrawingSolidsService } from './drawing-solids.service';
import { IntakeAnswersService } from './intake-answers.service';
import { IntakeBriefsService } from './intake-briefs.service';
import { IntakePicksService } from './intake-picks.service';
import { IntakePlansService } from './intake-plans.service';
import { IntakeTitlesService } from './intake-titles.service';
import { DatabaseModule } from '../../common/database/database.module';
import { BOMItemsModule } from '../bom-items/bom-items.module';
import { BOMsModule } from '../boms/boms.module';
import { CalculatorsModule } from '../calculators/calculators.module';
import { MHRModule } from '../mhr/mhr.module';
import { ProcessesModule } from '../processes/processes.module';
import { RawMaterialsModule } from '../raw-materials/raw-materials.module';
import { VendorsModule } from '../vendors/vendors.module';

/**
 * AiBudgetService comes from the global AiModule; the organization guard reads memberships through DatabaseModule. The five Master
 * Data modules are what "Ask" and the planner look things up in (intake-tools.ts).
 */
@Module({
  imports: [DatabaseModule, RawMaterialsModule, MHRModule, VendorsModule, ProcessesModule, CalculatorsModule, BOMsModule, BOMItemsModule],
  controllers: [DrawingReadingsController, DrawingSolidsController, IntakeAnswersController, IntakeBriefsController, IntakePicksController, IntakePlansController, IntakeTitlesController],
  providers: [DrawingReadingsService, DrawingSolidsService, IntakeAnswersService, IntakeBriefsService, IntakePicksService, IntakePlansService, IntakeTitlesService],
  // The chat beside a part rebuilds a model with the same builder (modules/cost-studio).
  exports: [DrawingSolidsService],
})
export class DrawingReadingsModule {}
