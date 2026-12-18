import { writeFileSync } from 'fs';
import { join } from 'path';
import {
  buildRapidPrototypingCalculatorsMigrationSql,
  RAPID_PROTOTYPING_CALCULATORS_MIGRATION,
} from '../src/modules/bom-items/costing/additive/calculators/rapid-prototyping-calculators-migration';

const OUT = join(
  __dirname,
  `../migrations/${RAPID_PROTOTYPING_CALCULATORS_MIGRATION}_rapid_prototyping_calculators.sql`,
);
writeFileSync(OUT, buildRapidPrototypingCalculatorsMigrationSql());
console.log(`wrote ${OUT}`);
