import { writeFileSync } from 'fs';
import { join } from 'path';
import {
  ASSEMBLY_MOLDING_CALCULATORS_MIGRATION,
  buildAssemblyMoldingCalculatorsMigrationSql,
} from '../src/modules/bom-items/costing/plastic-molding/insert/calculators/assembly-molding-calculators-migration';

const OUT = join(
  __dirname,
  `../migrations/${ASSEMBLY_MOLDING_CALCULATORS_MIGRATION}_assembly_molding_calculators.sql`,
);
writeFileSync(OUT, buildAssemblyMoldingCalculatorsMigrationSql());
console.log(`wrote ${OUT}`);
