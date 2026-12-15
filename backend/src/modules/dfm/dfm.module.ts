import { Module } from '@nestjs/common';

import { AssemblyInterferenceService } from './assembly-interference.service';
import { DfmController, PartDfmReportsController } from './dfm.controller';
import { DfmService } from './dfm.service';
import { DatabaseModule } from '../../common/database/database.module';
import { BOMItemsModule } from '../bom-items/bom-items.module';
import { PartDfmService } from '../cost-studio/part-dfm.service';
import { RawMaterialsModule } from '../raw-materials/raw-materials.module';

/**
 * The DFM reports: a drawing's (2D path), a part's from everything it has (2D and 3D paths). PartDfmService, the 3D path's engine choice,
 * is provided here and used by the chat beside a part too (CostStudioModule imports this module).
 */
@Module({
  imports: [DatabaseModule, BOMItemsModule, RawMaterialsModule],
  controllers: [DfmController, PartDfmReportsController],
  providers: [DfmService, PartDfmService, AssemblyInterferenceService],
  exports: [DfmService, PartDfmService],
})
export class DfmModule {}
