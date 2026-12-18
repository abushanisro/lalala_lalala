import spec from './additive-calculators.json';
import {
  domainCalculatorsByName,
  validateDomainCalculatorSpec,
  type DomainCalculatorSpec,
} from '../../shared/calculators/domain-calculator-spec';
import type { ReferenceCalculatorDef } from '../../shared/calculators/reference-calculator';

export function loadAdditiveCalculatorSpec(): DomainCalculatorSpec {
  return validateDomainCalculatorSpec(spec as DomainCalculatorSpec);
}

export function additiveCalculatorsByName(): Record<string, ReferenceCalculatorDef> {
  return domainCalculatorsByName(loadAdditiveCalculatorSpec());
}
