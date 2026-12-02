import { TOOL_WEAR_CALCULATOR } from './tool-wear-operations';
import { loadMachiningCalculatorSpec, specFieldToRow, type MachiningCalculatorSpec } from '../calculators/machining-calculator-spec';

import type { MachiningCalculators } from '../calculators/machining-calculator';

/**
 * The Tool Wear calculators as the spec states them, keyed by their own name (the key toolWearOf runs them by). The running engine reads
 * them from the database (CalculatorCatalogService.loadMachiningToolWearCalculators); this is the same set for the migration's tests and
 * the worked examples, each field with its note.
 */
export function specToolWearCalculators(spec: MachiningCalculatorSpec = loadMachiningCalculatorSpec()): MachiningCalculators {
  return Object.fromEntries(spec.calculators.filter((c) => c.name.startsWith(TOOL_WEAR_CALCULATOR)).map((c) => [c.name, {
    calculatorId: c.name, name: c.name, version: 1,
    fields: c.fields.map((f, i) => ({ ...specFieldToRow(f, i + 1), ...(f.note ? { note: f.note } : {}) })),
  }]));
}
