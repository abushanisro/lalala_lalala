import { writeFileSync } from 'fs';
import { join } from 'path';
import {
  buildRotoBlowCalculatorsMigrationSql,
  ROTO_BLOW_CALCULATORS_MIGRATION,
} from '../src/modules/bom-items/costing/roto-blow/calculators/roto-blow-calculators-migration';

const OUT = join(
  __dirname,
  `../migrations/${ROTO_BLOW_CALCULATORS_MIGRATION}_roto_blow_calculators.sql`,
);
writeFileSync(OUT, buildRotoBlowCalculatorsMigrationSql());
console.log(`wrote ${OUT}`);
