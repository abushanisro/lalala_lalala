import { Module } from '@nestjs/common';

import { CheckpointStore } from './checkpoint.store';
import { CostChangeService } from './cost-change.service';
import { CostStudioChangesController, CostStudioCheckpointsController } from './cost-studio.controller';
import { BOMItemsModule } from '../bom-items/bom-items.module';

/** The cost workspace beside a chat: changing the inputs of a part's cost through the services that own them, and undoing a change. */
@Module({
  imports: [BOMItemsModule],
  controllers: [CostStudioChangesController, CostStudioCheckpointsController],
  providers: [CostChangeService, CheckpointStore],
  exports: [CostChangeService],
})
export class CostStudioModule {}
