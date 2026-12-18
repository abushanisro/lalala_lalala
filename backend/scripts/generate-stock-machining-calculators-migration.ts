import { writeFileSync } from 'fs';
import { join } from 'path';

import {
  buildStockMachiningCalculatorsMigrationSql,
  buildStockMachiningPerimeterCutMigrationSql,
  buildStockMachiningScrapRecoveryMigrationSql,
  STOCK_MACHINING_CALCULATORS_MIGRATION,
  STOCK_MACHINING_PERIMETER_CUT_MIGRATION,
  STOCK_MACHINING_SCRAP_RECOVERY_MIGRATION,
} from '../src/modules/bom-items/costing/stock-machining/calculators/stock-machining-calculators-migration';

const OUT = join(
  __dirname,
  `../migrations/${STOCK_MACHINING_CALCULATORS_MIGRATION}_stock_machining_calculators.sql`,
);
writeFileSync(OUT, buildStockMachiningCalculatorsMigrationSql());
console.log(`wrote ${OUT}`);

const PERIMETER = join(
  __dirname,
  `../migrations/${STOCK_MACHINING_PERIMETER_CUT_MIGRATION}_stock_machining_perimeter_cut.sql`,
);
writeFileSync(PERIMETER, buildStockMachiningPerimeterCutMigrationSql());
console.log(`wrote ${PERIMETER}`);

const RECOVERY = join(
  __dirname,
  `../migrations/${STOCK_MACHINING_SCRAP_RECOVERY_MIGRATION}_stock_machining_scrap_recovery.sql`,
);
writeFileSync(RECOVERY, buildStockMachiningScrapRecoveryMigrationSql());
console.log(`wrote ${RECOVERY}`);
