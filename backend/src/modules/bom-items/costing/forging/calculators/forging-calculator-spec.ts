import spec from './forging-calculators.json';
import {
  domainCalculatorsByName,
  validateDomainCalculatorSpec,
  type DomainCalculatorSpec,
} from '../../shared/calculators/domain-calculator-spec';
import type { ReferenceCalculatorDef } from '../../shared/calculators/reference-calculator';

export function loadForgingCalculatorSpec(
  opts: { includeSuperseded?: boolean } = {},
): DomainCalculatorSpec {
  const raw = spec as DomainCalculatorSpec;
  const current = {
    ...raw,
    calculators: raw.calculators.filter(
      (c) => opts.includeSuperseded || c.supersededBy == null,
    ),
  };
  validateDomainCalculatorSpec({
    ...raw,
    calculators: raw.calculators.filter((c) => c.supersededBy == null),
  });
  return current;
}

export function forgingCalculatorsByName(): Record<string, ReferenceCalculatorDef> {
  return domainCalculatorsByName(loadForgingCalculatorSpec());
}
