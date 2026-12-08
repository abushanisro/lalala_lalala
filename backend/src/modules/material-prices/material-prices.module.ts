import { Module } from '@nestjs/common';

import { MaterialPriceRunner } from './material-price.runner';
import { MaterialPriceStore } from './material-price.store';
import { PriceIndexReader } from './price-index-reader';
import { DatabaseModule } from '../../common/database/database.module';

/**
 * Material price intelligence: the catalog's material prices follow public price indices by themselves (migration 1223 and its
 * runner). It has no routes: a price, its date, its source and its stale date are read on the material itself.
 */
@Module({
  imports: [DatabaseModule],
  providers: [MaterialPriceStore, PriceIndexReader, MaterialPriceRunner],
})
export class MaterialPricesModule {}
