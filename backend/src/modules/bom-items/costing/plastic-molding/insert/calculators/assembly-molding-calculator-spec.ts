import spec from './assembly-molding-calculators.json';
import {
  domainCalculatorsByName,
  validateDomainCalculatorSpec,
  type DomainCalculatorSpec,
} from '../../../shared/calculators/domain-calculator-spec';

import type { ReferenceCalculatorDef } from '../../../shared/calculators/reference-calculator';

export function loadAssemblyMoldingCalculatorSpec(): DomainCalculatorSpec {
  return validateDomainCalculatorSpec(spec);
}

export function assemblyMoldingCalculatorsByName(): Record<
  string,
  ReferenceCalculatorDef
> {
  return domainCalculatorsByName(loadAssemblyMoldingCalculatorSpec());
}
