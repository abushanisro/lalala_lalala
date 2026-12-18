import { writeFileSync } from 'fs';
import { join } from 'path';
import {
  ASSEMBLY_PLASTIC_MOLDING_CALCULATORS_MIGRATION,
  buildAssemblyPlasticMoldingCalculatorsMigrationSql,
} from '../src/modules/bom-items/costing/plastic-molding/multi-shot/calculators/assembly-plastic-molding-calculators-migration';

const OUT = join(
  __dirname,
  `../migrations/${ASSEMBLY_PLASTIC_MOLDING_CALCULATORS_MIGRATION}_assembly_plastic_molding_calculators.sql`,
);
writeFileSync(OUT, buildAssemblyPlasticMoldingCalculatorsMigrationSql());
console.log(`wrote ${OUT}`);
