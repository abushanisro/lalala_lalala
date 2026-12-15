import { Module } from '@nestjs/common';

import { DfmController } from './dfm.controller';
import { DfmService } from './dfm.service';
import { BOMItemsModule } from '../bom-items/bom-items.module';
import { RawMaterialsModule } from '../raw-materials/raw-materials.module';

@Module({
  imports: [BOMItemsModule, RawMaterialsModule],
  controllers: [DfmController],
  providers: [DfmService],
  exports: [DfmService],
})
export class DfmModule {}
