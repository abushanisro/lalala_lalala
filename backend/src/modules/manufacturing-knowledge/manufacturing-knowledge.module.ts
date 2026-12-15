import { Module } from '@nestjs/common';
import { ManufacturingKnowledgeController } from './manufacturing-knowledge.controller';
import { ManufacturingKnowledgeService } from './manufacturing-knowledge.service';
import { InspectionKnowledgeService } from './services/inspection-knowledge.service';
import { DatabaseModule } from '../../common/database/database.module';
import { LoggerModule } from '../../common/logger/logger.module';

@Module({
  imports: [DatabaseModule, LoggerModule],
  controllers: [ManufacturingKnowledgeController],
  providers: [ManufacturingKnowledgeService, InspectionKnowledgeService],
  exports: [ManufacturingKnowledgeService, InspectionKnowledgeService],
})
export class ManufacturingKnowledgeModule {}
