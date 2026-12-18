import { writeFileSync } from 'fs';
import { join } from 'path';
import { buildDieCastingCalculatorsMigrationSql } from '../src/modules/bom-items/costing/casting/calculators/die-casting-calculators-migration';

const OUT = join(__dirname, '../migrations/893_die_casting_calculators.sql');
writeFileSync(OUT, buildDieCastingCalculatorsMigrationSql());
console.log(`wrote ${OUT}`);
