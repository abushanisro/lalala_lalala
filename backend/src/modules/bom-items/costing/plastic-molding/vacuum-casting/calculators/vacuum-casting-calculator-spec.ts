import spec from './vacuum-casting-calculators.json';
import {
  domainCalculatorsByName,
  validateDomainCalculatorSpec,
  type DomainCalculatorSpec,
} from '../../../shared/calculators/domain-calculator-spec';

import type { ReferenceCalculatorDef } from '../../../shared/calculators/reference-calculator';

export function loadVacuumCastingCalculatorSpec(): DomainCalculatorSpec {
  return validateDomainCalculatorSpec(spec);
}

export function vacuumCastingCalculatorsByName(): Record<string, ReferenceCalculatorDef> {
  return domainCalculatorsByName(loadVacuumCastingCalculatorSpec());
}
