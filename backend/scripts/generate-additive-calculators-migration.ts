import { writeFileSync } from 'fs';
import { join } from 'path';
import {
  buildAdditiveCalculatorsMigrationSql,
  ADDITIVE_CALCULATORS_MIGRATION,
} from '../src/modules/bom-items/costing/additive/calculators/additive-calculators-migration';

const OUT = join(
  __dirname,
  `../migrations/${ADDITIVE_CALCULATORS_MIGRATION}_additive_calculators.sql`,
);
writeFileSync(OUT, buildAdditiveCalculatorsMigrationSql());
console.log(`wrote ${OUT}`);
