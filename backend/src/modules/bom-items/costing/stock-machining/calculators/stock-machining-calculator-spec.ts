import spec from './stock-machining-calculators.json';
import {
  domainCalculatorsByName,
  validateDomainCalculatorSpec,
  type DomainCalculatorSpec,
} from '../../shared/calculators/domain-calculator-spec';

import type { ReferenceCalculatorDef } from '../../shared/calculators/reference-calculator';

export function loadStockMachiningCalculatorSpec(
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

export function stockMachiningCalculatorsByName(): Record<
  string,
  ReferenceCalculatorDef
> {
  return domainCalculatorsByName(loadStockMachiningCalculatorSpec());
}
