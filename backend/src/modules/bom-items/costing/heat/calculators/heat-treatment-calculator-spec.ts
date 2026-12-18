import spec from './heat-treatment-calculators.json';
import {
  validateDomainCalculatorSpec,
  domainCalculatorsAsReference,
  type DomainCalculatorSpec,
} from '../../shared/calculators/domain-calculator-spec';
import type { ReferenceCalculators } from '../../shared/calculators/reference-calculator';

export function loadHeatTreatmentCalculatorSpec(): DomainCalculatorSpec {
  return validateDomainCalculatorSpec(spec as DomainCalculatorSpec);
}

export function heatTreatmentCalculatorsFromSpec(): ReferenceCalculators {
  return domainCalculatorsAsReference(loadHeatTreatmentCalculatorSpec());
}
