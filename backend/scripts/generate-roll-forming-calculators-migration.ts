import { writeFileSync } from 'fs';
import { join } from 'path';
import {
  buildRollFormingCalculatorsMigrationSql,
  ROLL_FORMING_CALCULATORS_MIGRATION,
} from '../src/modules/bom-items/costing/roll-forming/calculators/roll-forming-calculators-migration';

const OUT = join(
  __dirname,
  `../migrations/${ROLL_FORMING_CALCULATORS_MIGRATION}_roll_forming_calculators.sql`,
);
writeFileSync(OUT, buildRollFormingCalculatorsMigrationSql());
console.log(`wrote ${OUT}`);
