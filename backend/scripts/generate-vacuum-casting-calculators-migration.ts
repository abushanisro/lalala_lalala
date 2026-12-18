import { writeFileSync } from 'fs';
import { join } from 'path';
import {
  buildVacuumCastingCalculatorsMigrationSql,
  VACUUM_CASTING_CALCULATORS_MIGRATION,
} from '../src/modules/bom-items/costing/plastic-molding/vacuum-casting/calculators/vacuum-casting-calculators-migration';

const OUT = join(
  __dirname,
  `../migrations/${VACUUM_CASTING_CALCULATORS_MIGRATION}_vacuum_casting_calculators.sql`,
);
writeFileSync(OUT, buildVacuumCastingCalculatorsMigrationSql());
console.log(`wrote ${OUT}`);
