import { Module } from '@nestjs/common';

import { ModelPreviewRunner } from './model-preview.runner';
import { ModelPreviewStore } from './model-preview.store';
import { ModelPreviewsController, ModelViewsController } from './model-previews.controller';
import { ModelPreviewsService } from './model-previews.service';
import { DatabaseModule } from '../../common/database/database.module';
import { BOMItemsModule } from '../bom-items/bom-items.module';

/**
 * Every stored 3D model, prepared for viewing by itself: the mesh a browser draws, the poster shown while it downloads and the
 * thumbnail the lists show (the queue of migration 1171 and its runner), and the routes a viewer reads the result from.
 * It reads parts and writes files; it changes a part only through the database's own sync (the part is pointed at its mesh).
 */
@Module({
  imports: [DatabaseModule, BOMItemsModule],
  controllers: [ModelPreviewsController, ModelViewsController],
  providers: [ModelPreviewStore, ModelPreviewRunner, ModelPreviewsService],
  // A solid built from a part's drawing is shown from the same queue while it is reviewed (modules/drawing-readings).
  exports: [ModelPreviewsService],
})
export class ModelPreviewsModule {}
