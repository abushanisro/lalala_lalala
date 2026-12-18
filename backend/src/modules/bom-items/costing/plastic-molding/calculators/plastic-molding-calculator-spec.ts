import spec from './plastic-molding-calculators.json';
import {
  validateDomainCalculatorSpec,
  domainCalculatorsAsReference,
  domainCalculatorsByName,
  type DomainCalculatorSpec,
} from '../../shared/calculators/domain-calculator-spec';
import type {
  ReferenceCalculatorDef,
  ReferenceCalculators,
} from '../../shared/calculators/reference-calculator';

export function loadPlasticMoldingCalculatorSpec(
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

export function plasticMoldingCalculatorsFromSpec(): ReferenceCalculators {
  return domainCalculatorsAsReference(loadPlasticMoldingCalculatorSpec());
}

export function plasticLookupTableNames(): string[] {
  const names = new Set<string>();
  for (const c of loadPlasticMoldingCalculatorSpec().calculators)
    for (const f of c.fields) if (f.sourceTable) names.add(f.sourceTable);
  return [...names].sort();
}

export function plasticMoldingCalculatorsByName(): Record<
  string,
  ReferenceCalculatorDef
> {
  return domainCalculatorsByName(loadPlasticMoldingCalculatorSpec());
}
