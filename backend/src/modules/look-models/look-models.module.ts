import { Logger, Module } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';

import { IMAGE_TO_3D, type ImageTo3dProvider } from './image-to-3d.provider';
import { LookEngineImageTo3d } from './look-engine.client';
import { LookModelStore } from './look-model.store';
import { LookModelsController, LookSetupController, LookSolidsController } from './look-models.controller';
import { LookModelsService } from './look-models.service';
import { LookSolidsService } from './look-solids.service';
import { DatabaseModule } from '../../common/database/database.module';
import { BOMItemsModule } from '../bom-items/bom-items.module';

/**
 * The generator this server is set up with: our own look engine when LOOK_ENGINE_URL names its workers (and LOOK_ENGINE_API_KEY is
 * their key), none otherwise. With none, a look cannot be asked for (503) and everything else works as before; AI_DISABLED=true
 * switches it off with every other AI feature.
 */
export function imageTo3dFrom(config: ConfigService): ImageTo3dProvider | null {
  if (config.get<string>('AI_DISABLED') === 'true') return null;
  const addresses = (config.get<string>('LOOK_ENGINE_URL') ?? '').split(',').map(one => one.trim()).filter(Boolean);
  const apiKey = (config.get<string>('LOOK_ENGINE_API_KEY') ?? '').trim();
  if (addresses.length === 0) return null;
  if (!apiKey) {
    new Logger('LookModels').warn('LOOK_ENGINE_URL is set but LOOK_ENGINE_API_KEY is not: the 3D look stays off');
    return null;
  }
  return new LookEngineImageTo3d(addresses, apiKey);
}

/**
 * A part's look model: a mesh an open image-to-3D model makes from the part's picture, kept with the part and shown beside its cost.
 * It reads the part and stores a file; it never writes the part's record and no cost engine reads what it makes.
 */
@Module({
  imports: [DatabaseModule, BOMItemsModule],
  controllers: [LookModelsController, LookSolidsController, LookSetupController],
  providers: [LookModelStore, LookModelsService, LookSolidsService, { provide: IMAGE_TO_3D, inject: [ConfigService], useFactory: imageTo3dFrom }],
})
export class LookModelsModule {}
