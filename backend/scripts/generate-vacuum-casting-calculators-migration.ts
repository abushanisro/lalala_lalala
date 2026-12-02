/**
 * Writes migration 1182 (the vacuum casting calculators) from the calculator spec
 * (src/modules/bom-items/costing/plastic-molding/vacuum-casting/calculators/vacuum-casting-calculators.json). Re-run after editing the spec,
 * until the migration is applied anywhere; after that a changed calculator ships in a new migration:
 *   npx ts-node --transpile-only scripts/generate-vacuum-casting-calculators-migration.ts
 */
import { writeFileSync } from 'fs';
import { join } from 'path';
import {
  buildVacuumCastingCalculatorsMigrationSql, VACUUM_CASTING_CALCULATORS_MIGRATION,
} from '../src/modules/bom-items/costing/plastic-molding/vacuum-casting/calculators/vacuum-casting-calculators-migration';

const OUT = join(__dirname, `../migrations/${VACUUM_CASTING_CALCULATORS_MIGRATION}_vacuum_casting_calculators.sql`);
writeFileSync(OUT, buildVacuumCastingCalculatorsMigrationSql());
console.log(`wrote ${OUT}`);
