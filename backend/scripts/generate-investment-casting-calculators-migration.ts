import { writeFileSync } from 'fs';
import { join } from 'path';
import {
  buildInvestmentCastingCalculatorsMigrationSql,
  INVESTMENT_CASTING_CALCULATORS_MIGRATION,
} from '../src/modules/bom-items/costing/casting/investment/calculators/investment-casting-calculators-migration';

const OUT = join(
  __dirname,
  `../migrations/${INVESTMENT_CASTING_CALCULATORS_MIGRATION}_investment_casting_calculators.sql`,
);
writeFileSync(OUT, buildInvestmentCastingCalculatorsMigrationSql());
console.log(`wrote ${OUT}`);
