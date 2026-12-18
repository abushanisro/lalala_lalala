import { Module } from '@nestjs/common';

import { AssemblyInterferenceService } from './assembly-interference.service';
import { PartDfmReportsController } from './dfm.controller';
import { DfmService } from './dfm.service';
import { DatabaseModule } from '../../common/database/database.module';
import { BOMItemsModule } from '../bom-items/bom-items.module';
import { PartDfmService } from '../cost-studio/part-dfm.service';
import { RawMaterialsModule } from '../raw-materials/raw-materials.module';

@Module({
  imports: [DatabaseModule, BOMItemsModule, RawMaterialsModule],
  controllers: [PartDfmReportsController],
  providers: [DfmService, PartDfmService, AssemblyInterferenceService],
  exports: [DfmService, PartDfmService],
})
export class DfmModule {}
