import { writeFileSync } from 'fs';
import { join } from 'path';
import {
  buildAssemblyCalculatorsMigrationSql,
  ASSEMBLY_CALCULATORS_MIGRATION,
} from '../src/modules/bom-items/costing/assembly/calculators/assembly-calculators-migration';

const OUT = join(
  __dirname,
  `../migrations/${ASSEMBLY_CALCULATORS_MIGRATION}_assembly_calculators.sql`,
);
writeFileSync(OUT, buildAssemblyCalculatorsMigrationSql());
console.log(`wrote ${OUT}`);
