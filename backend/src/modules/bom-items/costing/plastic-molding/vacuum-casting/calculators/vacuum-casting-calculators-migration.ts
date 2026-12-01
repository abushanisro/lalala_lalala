import { loadVacuumCastingCalculatorSpec } from './vacuum-casting-calculator-spec';
import { buildDomainCalculatorsMigrationSql } from '../../../shared/calculators/domain-calculators-migration';

export const VACUUM_CASTING_CALCULATORS_MIGRATION = 1182;

/** The SQL of migrations/1182_vacuum_casting_calculators.sql, built from the spec. */
export function buildVacuumCastingCalculatorsMigrationSql(): string {
  return buildDomainCalculatorsMigrationSql(loadVacuumCastingCalculatorSpec(), {
    number: VACUUM_CASTING_CALCULATORS_MIGRATION,
    title: 'Vacuum Casting calculators -- the master pattern, the silicone mould, the resin, the casting, the oven cure, demoulding and trimming, and insert placing as real database calculators.',
    generator: 'scripts/generate-vacuum-casting-calculators-migration.ts',
    specPath: 'src/modules/bom-items/costing/plastic-molding/vacuum-casting/calculators/vacuum-casting-calculators.json',
    rootCause: [
      'Vacuum casting had its published reference data (migration 1179) and its machines, time standards and catalogue rows (migration 1181)',
      'but no calculator, so a part asked for as a vacuum casting could not be costed as one. These are its seven calculators. Four compute a',
      'catalogue operation of Plastic Molding -> Vacuum Casting (the casting, the oven cure, demoulding and trimming, insert placing); the',
      'master pattern, the silicone mould and the resin are helpers the engine runs for the part, which no operation maps to.',
    ].join('\n'),
  });
}
