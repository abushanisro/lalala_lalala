// The reference data machining tool wear is costed from, as the database holds it, for the worked examples: each tool table's staged
// document read out of the migration that staged it (739-751, 809-814), the researched price table from its CSV (migration 1184 stages
// that file's rows as they are), and the three tool variables from memory/machining/variables.csv.
import { readdirSync, readFileSync } from 'fs';
import { join } from 'path';

import { TOOL_PRICE_TABLE, type ToolPriceRow } from '../../../../../../modules/bom-items/costing/machining/tooling/tool-price';
import { toolRowsOf } from '../../../../../../modules/bom-items/costing/machining/tooling/tool-tables';
import { TOOL_WEAR_TABLES } from '../../../../../../modules/bom-items/costing/machining/tooling/tool-wear-operations';

import { machiningMaterialKey } from '../../../../../../modules/bom-items/costing/machining/tooling/material-key';
import { specToolWearCalculators } from '../../../../../../modules/bom-items/costing/machining/tooling/tool-wear-calculators';

import type { MachiningToolingInput, MaterialClass } from '../../../../../../modules/bom-items/costing/machining/process/cost-machining-engine';
import type { ToolDeclaration, ToolHolderRow, ToolSeriesMultiplier } from '../../../../../../modules/bom-items/costing/machining/tooling/tool-selection';
import type { ToolWearReference } from '../../../../../../modules/bom-items/costing/machining/tooling/tool-wear';


// eslint-disable-next-line @typescript-eslint/no-require-imports
const { readCsv } = require('../../../../../../../migrations/scripts/lib/memory-machine-seed.js') as { readCsv: (path: string) => { rows: unknown[] } };

const BACKEND = join(__dirname, '../../../../../../..');
const MIGRATIONS = join(BACKEND, 'migrations');
const MEMORY = join(BACKEND, '../memory/machining');
const JSON_MARK = ['$', 'jsonb', '$'].join('');
const STAGING = /^(7(39|4\d|5[01])|8(09|1[0-4]))_stage_/;

let staging: string[] | null = null;

/** A lookup table as a staging migration holds it: the JSON after its key. Null when no staging migration names the key. */
export function stagedTable(key: string): unknown {
  staging ??= readdirSync(MIGRATIONS).filter((f) => STAGING.test(f)).sort().map((f) => readFileSync(join(MIGRATIONS, f), 'utf8'));
  const name = ['$str$', key, '$str$'].join('');
  for (const sql of staging) {
    const at = sql.indexOf(name);
    if (at < 0) continue;
    const from = sql.indexOf(JSON_MARK, at) + JSON_MARK.length;
    return JSON.parse(sql.slice(from, sql.indexOf(JSON_MARK, from))) as unknown;
  }
  return null;
}

const rows = <T>(key: string): T[] => {
  const raw = stagedTable(key);
  return Array.isArray(raw) ? (raw as T[]) : [];
};

/** The researched tool prices (memory/machining/tooling/tblToolPrice.csv). */
export function toolPrices(): ToolPriceRow[] {
  return readCsv(join(MEMORY, 'tooling', `${TOOL_PRICE_TABLE}.csv`)).rows as ToolPriceRow[];
}

function toolVariables(): ToolWearReference['variables'] {
  const all = readCsv(join(MEMORY, 'variables.csv')).rows as { variableName: string; stringValue: unknown }[];
  const of = (name: string) => {
    const v = Number(all.find((r) => r.variableName === name)?.stringValue);
    return Number.isFinite(v) ? v : null;
  };
  return { toolLifeAdjustment: of('toolLifeAdjustment'), toolCostAdjustment: of('toolCostAdjustment'), toolReplacementTimeSwitch: of('toolReplacementTimeSwitch') };
}

let reference: ToolWearReference | null = null;

export function realToolWearReference(): ToolWearReference {
  reference ??= {
    tables: Object.fromEntries(TOOL_WEAR_TABLES.map((key) => [key, toolRowsOf(key, stagedTable(key))])),
    prices: toolPrices(),
    declarations: rows<ToolDeclaration>('tblSystemToolDeclarations'),
    multipliers: rows<ToolSeriesMultiplier>('tblToolSeriesMultipliers'),
    holders: rows<ToolHolderRow>('toolHolderSize'),
    variables: toolVariables(),
  };
  return reference;
}

/**
 * What a machined route's tool wear is costed from (MachiningWorkbookInput.tooling), on the real reference data: for a spec that times
 * a route with its tools' wear by their minutes in cut. The lines are in US dollars (1 USD per USD).
 */
export function realMachiningTooling(matClass: MaterialClass, location = 'USA', inrToUsd: number | null = 1 / 84): MachiningToolingInput {
  return { reference: realToolWearReference(), calculators: specToolWearCalculators(), material: machiningMaterialKey(matClass), location, inrToUsd, usdToLocal: 1 };
}
