import spec from './assembly-plastic-molding-calculators.json';
import {
  domainCalculatorsByName,
  validateDomainCalculatorSpec,
  type DomainCalculatorSpec,
} from '../../../shared/calculators/domain-calculator-spec';

import type { ReferenceCalculatorDef } from '../../../shared/calculators/reference-calculator';

export function loadAssemblyPlasticMoldingCalculatorSpec(): DomainCalculatorSpec {
  return validateDomainCalculatorSpec(spec);
}

export function assemblyPlasticMoldingCalculatorsByName(): Record<
  string,
  ReferenceCalculatorDef
> {
  return domainCalculatorsByName(loadAssemblyPlasticMoldingCalculatorSpec());
}
