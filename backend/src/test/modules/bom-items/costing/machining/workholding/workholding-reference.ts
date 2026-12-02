// What a machined part's workholding is chosen from, on the reference data as it is on file: the rules (memory/machining/tooling,
// migration 1188), the reference export's two workholder install tables, the vise limit and the ferromagnetic cut-code families.
import { join } from 'path';

import type { WorkholderInstall, WorkholdingReference, WorkholdingRule } from '../../../../../../modules/bom-items/costing/machining/workholding/workholding-selection';
import type { WorkholdingItemPrice } from '../../../../../../modules/bom-items/costing/machining/workholding/workholding-tooling';

// eslint-disable-next-line @typescript-eslint/no-require-imports
const { readCsv } = require('../../../../../../../migrations/scripts/lib/memory-machine-seed.js') as { readCsv: (path: string) => { rows: unknown[] } };

const MEMORY = join(__dirname, '../../../../../../../../memory');
const machining = (file: string) => readCsv(join(MEMORY, 'machining', file)).rows;

let reference: WorkholdingReference | null = null;

export function realWorkholdingReference(): WorkholdingReference {
  reference ??= {
    rules: machining('tooling/tblWorkholdingRules.csv') as WorkholdingRule[],
    installs: {
      tblInstallingMillingWorkholders: machining('lookup/tblInstallingMillingWorkholders.csv') as WorkholderInstall[],
      tblInstallingTurningWorkholders: machining('lookup/tblInstallingTurningWorkholders.csv') as WorkholderInstall[],
    },
    maxViseSizeMm: Number((machining('variables.csv') as { variableName: string; stringValue: unknown }[]).find((r) => r.variableName === 'maxViseSize')?.stringValue),
    ferromagneticFamilies: (readCsv(join(MEMORY, 'secondary process/lookup/ferromagneticMaterials.csv')).rows as { 'Cut Code Family': number }[]).map((r) => r['Cut Code Family']),
  };
  return reference;
}

let prices: WorkholdingItemPrice[] | null = null;

/** The published prices of the workholding items made for one part (memory/machining/tooling/tblWorkholdingItemPrices.csv, migration 1188). */
export function realWorkholdingItemPrices(): WorkholdingItemPrice[] {
  prices ??= machining('tooling/tblWorkholdingItemPrices.csv') as WorkholdingItemPrice[];
  return prices;
}
