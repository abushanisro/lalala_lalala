import { buildDomainCalculatorsMigrationSql } from '../../../shared/calculators/domain-calculators-migration';
import { loadSandCastingCalculatorSpec } from './sand-casting-calculator-spec';

export const SAND_CASTING_CALCULATORS_MIGRATION = 956;

export function buildSandCastingCalculatorsMigrationSql(): string {
  return buildDomainCalculatorsMigrationSql(
    loadSandCastingCalculatorSpec({ includeSuperseded: true }),
    {
      number: SAND_CASTING_CALCULATORS_MIGRATION,
      title:
        'Sand casting calculators -- every sand step time and sizing rule as a real database calculator.',
      generator: 'scripts/generate-sand-casting-calculators-migration.ts',
      specPath:
        'src/modules/bom-items/costing/casting/sand/calculators/sand-casting-calculators.json',
      rootCause: [
        'The sand-casting process catalog (migration 851) was seeded with calculator_id NULL and is_active false ("no cost',
        'engine built"), and no calculator held a sand formula. This creates the calculators; the mappings stay inactive',
        'until the route that uses them exists. Sizing steps (risers, gating, metal, core sand, core box) and the machine',
        'variants (manual shakeout, cleaning room) are helper calculators: no catalog operation maps to them.',
      ].join('\n'),
    },
    (c) => c.migration == null,
  );
}

export const SAND_HOT_BOX_PHYSICS_MIGRATION = 958;

export function buildSandHotBoxPhysicsMigrationSql(): string {
  const spec = loadSandCastingCalculatorSpec();
  return buildDomainCalculatorsMigrationSql(
    {
      ...spec,
      calculators: spec.calculators.filter(
        (c) => c.name === 'Sand Casting - Hot box coremaking',
      ),
    },
    {
      number: SAND_HOT_BOX_PHYSICS_MIGRATION,
      title:
        'Sand casting hot box calculator -- the cure time from heat conduction, the strip time from the handling table.',
      generator: 'scripts/generate-sand-casting-calculators-migration.ts',
      specPath:
        'src/modules/bom-items/costing/casting/sand/calculators/sand-casting-calculators.json',
      rootCause: [
        'Migration 956 gave the hot box calculator a cure time of 30 s and a strip time of 10 s written into its formulas (D143), the same for a',
        "0.1 kg and a 60 kg core. The cure time is the time for a depth of sand to reach the binder's cure temperature by conduction from the heated",
        "box (t = d^2 / (4 alpha erfinv(theta)^2)), the depth the smaller of the plant's strip criterion and half the core's smallest section; the",
        "strip and handling time is read from the handling table by the core's weight. The box temperature, the cure temperature and the depth are the",
        "plant's own settings and are set in the Cost Guide; none is assumed.",
        "The sand's sensible heat to the cure temperature (a lower bound) is priced with the energy price set in the Cost Guide.",
      ].join('\n'),
    },
  );
}

export const SAND_GATING_VELOCITY_MIGRATION = 959;

export function buildSandGatingVelocityMigrationSql(): string {
  const spec = loadSandCastingCalculatorSpec({ includeSuperseded: true });
  return buildDomainCalculatorsMigrationSql(
    {
      ...spec,
      calculators: spec.calculators.filter(
        (c) =>
          (c.name === 'Sand Casting - Gating system' ||
            c.name === 'Sand Casting - Risers') &&
          c.migration == null,
      ),
    },
    {
      number: SAND_GATING_VELOCITY_MIGRATION,
      title:
        'Sand casting gating and riser calculators -- the velocity of the metal in the gating; the riser feeding efficiency named as unverified.',
      generator: 'scripts/generate-sand-casting-calculators-migration.ts',
      specPath:
        'src/modules/bom-items/costing/casting/sand/calculators/sand-casting-calculators.json',
      rootCause: [
        "The gating calculator sized the choke, sprue, runner and ingates but never said how fast the metal moves through them. The velocity is the mould's metal",
        'over its pouring time (the flow) over the area it passes through; at the choke it equals the efficiency times sqrt(2 g H) by construction. The riser',
        "calculator's 14 % feeding efficiency was labelled a standard rule; a research pass found a source for the modulus factor 1.2 and the height-to-diameter",
        'ratio 1.5 but none for the 14 %, so the field is now named an unverified rule and the route says so.',
      ].join('\n'),
    },
  );
}

export const SAND_REFRACTORY_MIGRATION = 964;

export function buildSandRefractoryMigrationSql(): string {
  const names = new Set([
    'Sand Casting - Refractory coat',
    'Sand Casting - Refractory drying',
    'Sand Casting - Core assembly',
  ]);
  const spec = loadSandCastingCalculatorSpec();
  return buildDomainCalculatorsMigrationSql(
    { ...spec, calculators: spec.calculators.filter((c) => names.has(c.name)) },
    {
      number: SAND_REFRACTORY_MIGRATION,
      title:
        'Sand casting refractory coat, refractory drying and core assembly calculators.',
      generator: 'scripts/generate-sand-casting-calculators-migration.ts',
      specPath:
        'src/modules/bom-items/costing/casting/sand/calculators/sand-casting-calculators.json',
      rootCause: [
        'The route said "core coating is not costed" and left out the gluing of cores: the plant data names the coating methods (application rate and output),',
        'the coating densities, the preparation times, the oven beds and singleCoreAssemblyTime, but no calculator used them. The coat time is the surface times',
        "the number of coats over the application rate; the coating used is the surface times the method's output over its rate, times the density; drying is",
        "the plant's time for a load shared by the castings a load holds (the bed less racking, over the item's volume); the gluing is one singleCoreAssemblyTime",
        "for each core after the first. The drying time and the coating price are the plant's own settings, set in the Cost Guide; none is assumed.",
      ].join('\n'),
    },
  );
}

export const SAND_RISER_FEED_EFFICIENCY_MIGRATION = 1160;

export function buildSandRiserFeedEfficiencyMigrationSql(): string {
  return buildDomainCalculatorsMigrationSql(
    loadSandCastingCalculatorSpec(),
    {
      number: SAND_RISER_FEED_EFFICIENCY_MIGRATION,
      title:
        'Sand casting riser calculator, version 2 -- the feed efficiency of a natural feeder, 10 % (Foseco).',
      generator: 'scripts/generate-sand-casting-calculators-migration.ts',
      specPath:
        'src/modules/bom-items/costing/casting/sand/calculators/sand-casting-calculators.json',
      rootCause: [
        "Migration 959 named the riser calculator's 14 % feed efficiency an unverified rule: no source for it had been found. The Foseco Ferrous",
        "Foundryman's Handbook (2000, pp. 296-297 and 309-310) gives it: a natural feeder holds about 14 % of its volume, of which it uses some to feed",
        'itself, so about 10 % is available; its safe values are 33-50 % with a sleeve, 14-16 % for a live natural feeder and 10 % for other natural',
        'feeders. The risers this calculator sizes are natural (no sleeve is costed) top risers, not live, so the efficiency is 10 %: a riser is larger',
        'and the casting yield lower. The field is renamed Feed Efficiency (natural feeder). Replaced under version 2 (a calculator in use is not edited',
        'in place); the modulus factor 1.2 (Foseco) and the height-to-diameter ratio 1.5 (SFSA) are unchanged.',
      ].join('\n'),
    },
    (c) => c.migration === SAND_RISER_FEED_EFFICIENCY_MIGRATION,
  );
}
