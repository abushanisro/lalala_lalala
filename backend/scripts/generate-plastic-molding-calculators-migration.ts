import { writeFileSync } from 'fs';
import { join } from 'path';
import {
  PLASTIC_MOLDING_CALCULATOR_MIGRATIONS,
  PLASTIC_MOLDING_CALCULATOR_MIGRATION_FILES,
  buildPlasticMoldingCalculatorsMigrationSql,
} from '../src/modules/bom-items/costing/plastic-molding/calculators/plastic-molding-calculators-migration';

for (const number of PLASTIC_MOLDING_CALCULATOR_MIGRATIONS) {
  const out = join(
    __dirname,
    '../migrations',
    PLASTIC_MOLDING_CALCULATOR_MIGRATION_FILES[number],
  );
  writeFileSync(out, buildPlasticMoldingCalculatorsMigrationSql(number));
  console.log(`wrote ${out}`);
}
