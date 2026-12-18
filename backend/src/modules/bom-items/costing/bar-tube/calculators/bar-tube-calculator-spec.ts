import spec from './bar-tube-calculators.json';
import {
  domainCalculatorsByName,
  validateDomainCalculatorSpec,
  type DomainCalculatorSpec,
} from '../../shared/calculators/domain-calculator-spec';
import type { ReferenceCalculatorDef } from '../../shared/calculators/reference-calculator';

export function loadBarTubeCalculatorSpec(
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
      (c) => opts.includeSuperseded || c.supersededBy == null,
    ),
  };
}

export function barTubeCalculatorsByName(): Record<string, ReferenceCalculatorDef> {
  return domainCalculatorsByName(loadBarTubeCalculatorSpec());
}
