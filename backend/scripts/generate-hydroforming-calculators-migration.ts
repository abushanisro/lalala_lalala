import { writeFileSync } from 'fs';
import { join } from 'path';
import {
  buildHydroformingCalculatorsMigrationSql,
  HYDROFORMING_CALCULATORS_MIGRATION,
} from '../src/modules/bom-items/costing/hydroforming/calculators/hydroforming-calculators-migration';

const OUT = join(
  __dirname,
  `../migrations/${HYDROFORMING_CALCULATORS_MIGRATION}_hydroforming_calculators.sql`,
);
writeFileSync(OUT, buildHydroformingCalculatorsMigrationSql());
console.log(`wrote ${OUT}`);
