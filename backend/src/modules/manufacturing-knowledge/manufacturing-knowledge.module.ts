import { Module } from '@nestjs/common';
import { InspectionKnowledgeService } from './services/inspection-knowledge.service';
import { DatabaseModule } from '../../common/database/database.module';
import { LoggerModule } from '../../common/logger/logger.module';

@Module({
  imports: [DatabaseModule, LoggerModule],
  providers: [InspectionKnowledgeService],
  exports: [InspectionKnowledgeService],
})
export class ManufacturingKnowledgeModule {}
