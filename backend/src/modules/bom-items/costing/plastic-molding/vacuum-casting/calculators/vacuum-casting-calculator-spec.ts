import spec from './vacuum-casting-calculators.json';
import { domainCalculatorsByName, validateDomainCalculatorSpec, type DomainCalculatorSpec } from '../../../shared/calculators/domain-calculator-spec';

import type { ReferenceCalculatorDef } from '../../../shared/calculators/reference-calculator';

/** The vacuum casting calculator spec (vacuum-casting-calculators.json), validated. */
export function loadVacuumCastingCalculatorSpec(): DomainCalculatorSpec {
  return validateDomainCalculatorSpec(spec);
}

/** Every vacuum casting calculator by name, as the spec has it (tests; the engine reads the database). */
export function vacuumCastingCalculatorsByName(): Record<string, ReferenceCalculatorDef> {
  return domainCalculatorsByName(loadVacuumCastingCalculatorSpec());
}
