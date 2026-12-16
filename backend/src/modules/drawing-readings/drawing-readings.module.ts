import { Module } from '@nestjs/common';

import {
  DrawingReadingsController, IntakeAnswersController, IntakeBriefsController, IntakePicksController, IntakePlansController, IntakeProcessOptionsController,
  IntakeTitlesController,
} from './drawing-readings.controller';
import { DrawingInterpretationService } from './drawing-interpretation.service';
import { DrawingModelsService } from './drawing-models.service';
import { PartDrawingReadService } from './part-drawing-read.service';
import { DrawingReadingsService } from './drawing-readings.service';
import { IntakeAnswersService } from './intake-answers.service';
import { IntakeBriefsService } from './intake-briefs.service';
import { IntakePicksService } from './intake-picks.service';
import { IntakePlansService } from './intake-plans.service';
import { IntakeProcessOptionsService } from './intake-process-options.service';
import { IntakeTitlesService } from './intake-titles.service';
import { DatabaseModule } from '../../common/database/database.module';
import { DfmModule } from '../dfm/dfm.module';
import { BOMItemsModule } from '../bom-items/bom-items.module';
import { BOMsModule } from '../boms/boms.module';
import { CalculatorsModule } from '../calculators/calculators.module';
import { MHRModule } from '../mhr/mhr.module';
import { ModelPreviewsModule } from '../model-previews/model-previews.module';
import { ProcessesModule } from '../processes/processes.module';
import { RawMaterialsModule } from '../raw-materials/raw-materials.module';
import { VendorsModule } from '../vendors/vendors.module';

/**
 * AiBudgetService comes from the global AiModule; the organization guard reads memberships through DatabaseModule. The five Master
 * Data modules are what "Ask" and the planner look things up in (intake-tools.ts).
 */
@Module({
  imports: [DatabaseModule, RawMaterialsModule, MHRModule, VendorsModule, ProcessesModule, CalculatorsModule, BOMsModule, BOMItemsModule, ModelPreviewsModule, DfmModule],
  controllers: [DrawingReadingsController, IntakeAnswersController, IntakeBriefsController, IntakePicksController, IntakePlansController, IntakeProcessOptionsController, IntakeTitlesController],
  providers: [DrawingReadingsService, DrawingInterpretationService, DrawingModelsService, PartDrawingReadService, IntakeAnswersService, IntakeBriefsService, IntakePicksService, IntakePlansService, IntakeProcessOptionsService, IntakeTitlesService],
  // The drawings a CAD pack holds are read by the same reader (modules/cad-uploads).
  exports: [DrawingReadingsService],
})
export class DrawingReadingsModule {}
