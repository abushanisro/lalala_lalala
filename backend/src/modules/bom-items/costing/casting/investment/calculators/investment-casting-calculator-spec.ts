import spec from './investment-casting-calculators.json';
import {
  domainCalculatorsByName,
  validateDomainCalculatorSpec,
  type DomainCalculatorSpec,
} from '../../../shared/calculators/domain-calculator-spec';
import type { ReferenceCalculatorDef } from '../../../shared/calculators/reference-calculator';

export function loadInvestmentCastingCalculatorSpec(): DomainCalculatorSpec {
  return validateDomainCalculatorSpec(spec as DomainCalculatorSpec);
}

export function investmentCastingCalculatorsByName(): Record<
  string,
  ReferenceCalculatorDef
> {
  return domainCalculatorsByName(loadInvestmentCastingCalculatorSpec());
}
