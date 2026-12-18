import { Module } from '@nestjs/common';

import { DatabaseModule } from '../../common/database/database.module';
import { BOMItemsModule } from '../bom-items/bom-items.module';
import { CadUploadRunner } from './cad-upload-runner';
import { CadUploadsController } from './cad-uploads.controller';
import { CadUploadsService } from './cad-uploads.service';
import { PackDrawingReadingsService } from './pack-drawing-readings.service';
import { PackDrawingsService } from './pack-drawings.service';
import { DrawingReadingsModule } from '../drawing-readings/drawing-readings.module';

@Module({
  imports: [DatabaseModule, BOMItemsModule, DrawingReadingsModule],
  controllers: [CadUploadsController],
  providers: [
    CadUploadsService,
    CadUploadRunner,
    PackDrawingsService,
    PackDrawingReadingsService,
  ],
})
export class CadUploadsModule {}
