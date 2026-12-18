import { writeFileSync } from 'fs';
import { join } from 'path';
import {
  buildMultiSpindleCalculatorsMigrationSql,
  MULTI_SPINDLE_CALCULATORS_MIGRATION,
} from '../src/modules/bom-items/costing/multi-spindle/calculators/multi-spindle-calculators-migration';

const OUT = join(
  __dirname,
  `../migrations/${MULTI_SPINDLE_CALCULATORS_MIGRATION}_multi_spindle_calculators.sql`,
);
writeFileSync(OUT, buildMultiSpindleCalculatorsMigrationSql());
console.log(`wrote ${OUT}`);
