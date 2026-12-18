import { writeFileSync } from 'fs';
import { join } from 'path';
import {
  buildCompositesCalculatorsMigrationSql,
  COMPOSITES_CALCULATORS_MIGRATION,
} from '../src/modules/bom-items/costing/composites/calculators/composites-calculators-migration';

const OUT = join(
  __dirname,
  `../migrations/${COMPOSITES_CALCULATORS_MIGRATION}_composites_calculators.sql`,
);
writeFileSync(OUT, buildCompositesCalculatorsMigrationSql());
console.log(`wrote ${OUT}`);
