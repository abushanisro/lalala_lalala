import spec from './sand-casting-calculators.json';
import {
  domainCalculatorsAsReference,
  domainCalculatorsByName,
  validateDomainCalculatorSpec,
  type DomainCalculatorSpec,
} from '../../../shared/calculators/domain-calculator-spec';
import type {
  ReferenceCalculatorDef,
  ReferenceCalculators,
} from '../../../shared/calculators/reference-calculator';

export function loadSandCastingCalculatorSpec(
  opts: { includeSuperseded?: boolean } = {},
): DomainCalculatorSpec {
  const raw = spec as DomainCalculatorSpec;
  validateDomainCalculatorSpec({
    ...raw,
    calculators: raw.calculators.filter((c) => c.supersededBy == null),
  });
  return {
    ...raw,
    calculators: raw.calculators.filter(
      (c) => opts.includeSuperseded === true || c.supersededBy == null,
    ),
  };
}

export function sandCastingCalculatorsFromSpec(): ReferenceCalculators {
  return domainCalculatorsAsReference(loadSandCastingCalculatorSpec());
}

export function sandCastingCalculatorsByName(): Record<string, ReferenceCalculatorDef> {
  return domainCalculatorsByName(loadSandCastingCalculatorSpec());
}
