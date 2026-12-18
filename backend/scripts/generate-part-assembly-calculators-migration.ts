import { writeFileSync } from 'fs';
import { join } from 'path';
import {
  buildPartAssemblyCalculatorsMigrationSql,
  PART_ASSEMBLY_CALCULATORS_MIGRATION,
} from '../src/modules/bom-items/costing/part-assembly/calculators/part-assembly-calculators-migration';

const OUT = join(
  __dirname,
  `../migrations/${PART_ASSEMBLY_CALCULATORS_MIGRATION}_part_assembly_calculators.sql`,
);
writeFileSync(OUT, buildPartAssemblyCalculatorsMigrationSql());
console.log(`wrote ${OUT}`);
