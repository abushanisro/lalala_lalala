import { Module } from '@nestjs/common';

import { DrawingPacksController } from './drawing-packs.controller';
import { DrawingPacksService } from './drawing-packs.service';
import { DatabaseModule } from '../../common/database/database.module';
import { QuoteRatesModule } from '../../common/quote-rates/quote-rates.module';
import { BOMItemsModule } from '../bom-items/bom-items.module';

@Module({
  imports: [DatabaseModule, QuoteRatesModule, BOMItemsModule],
  controllers: [DrawingPacksController],
  providers: [DrawingPacksService],
})
export class DrawingPacksModule {}
