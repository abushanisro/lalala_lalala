import { Module } from '@nestjs/common';
import { QualityControlController } from './quality-control.controller';
import { QualityInspectionService } from './services/quality-inspection.service';
import { PDFProcessorService } from './services/pdf-processor.service';
import { PDFProcessingController } from './controllers/pdf-processing.controller';
import { DatabaseModule } from '@/common/database/database.module';

@Module({
  imports: [DatabaseModule],
  controllers: [
    QualityControlController,
    PDFProcessingController,
  ],
  providers: [
    QualityInspectionService,
    PDFProcessorService,
  ],
  exports: [
    QualityInspectionService,
    PDFProcessorService,
  ],
})
export class QualityControlModule {}