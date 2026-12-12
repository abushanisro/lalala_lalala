/**
 * The reference export's cutting-tool data, read out of the machining lookup tables as they are staged (machining_reference_data).
 *
 * Each operation's own table carries, beside its speeds and feeds, the tool the data is for (tool type and series), how long one of
 * its cutting edges lasts at those speeds (tool life, minutes) and what one such life costs (tool life cost, USD). The tables were
 * staged in the shapes their source files had: a plain row array, an object with `rows`, or a document whose tool life and cost are
 * stated once for every material with the materials (and their diameter breakpoints) nested inside. A tool row here is one staged row
 * in one shape, whichever the table's was, so the tool-wear code reads every table the same way. Nothing is added: a table with no tool
 * life or no cost has rows that say so (null), and the wear of its tool is then priced from elsewhere or named as not costed.
 */
export interface ToolRow {
  table: string;
  toolType: string | null;
  toolSeries: string | null;
  /** The material cut code the row is for (its integer part is the cut-code family); null when the table is not keyed by material. */
  cutCode: number | null;
  hardnessHb: number | null;
  /** The tool diameter (or the breakpoint) the row is for; null when the table has none. */
  diameterMm: number | null;
  construction: string | null;
  cutType: string | null;
  toolLifeMin: number | null;
  toolLifeCostUsd: number | null;
  /** The tool is priced by the minute it cuts (wire EDM): `toolLifeCostUsd` is then the cost of one minute and the life is one minute. */
  pricedPerMinute: boolean;
  /** The row as the lookup-table viewer shows it (its identifying columns), or null when the value is the table's own, stated for every row. */
  key: Record<string, string | number> | null;
  /** The viewer's column the life and the cost are in. */
  lifeColumn: string | null;
  costColumn: string | null;
}

type Raw = Record<string, unknown>;

const isRecord = (v: unknown): v is Raw => !!v && typeof v === 'object' && !Array.isArray(v);
const num = (v: unknown): number | null => {
  const n = typeof v === 'number' ? v : typeof v === 'string' && v.trim() !== '' ? Number(v) : Number.NaN;
  return Number.isFinite(n) ? n : null;
};
const text = (v: unknown): string | null => (typeof v === 'string' && v.trim() !== '' ? v.trim() : null);

/** A column name with its case, spaces, units and punctuation removed: "Tool Life (min)", "ToolLifeMin" and "tool_life_min" are one column. */
const plain = (name: string) => name.toLowerCase().replace(/[^a-z0-9]/g, '');

/** The first of a row's columns whose plain name is one of `names`: its own spelling and its value. */
function column(row: Raw, names: readonly string[]): { name: string; value: unknown } | null {
  for (const [name, value] of Object.entries(row)) if (names.includes(plain(name))) return { name, value };
  return null;
}

const TOOL_TYPE = ['tooltype'];
const TOOL_SERIES = ['toolseries'];
const CUT_CODE = ['materialcutcodename', 'materialcutcode'];
const HARDNESS = ['hardness'];
const DIAMETER = ['diametermm', 'diameter'];
const CONSTRUCTION = ['construction'];
const CUT_TYPE = ['cuttype'];
const LIFE = ['toollifemin'];
const COST = ['toollifecostusd'];
const COST_PER_MIN = ['toollifecostusdpermin'];

/** The scalar columns that tell one row of a table from another in the viewer. */
function rowKey(row: Raw): Record<string, string | number> {
  const out: Record<string, string | number> = {};
  for (const names of [TOOL_SERIES, CUT_TYPE, CUT_CODE, HARDNESS, DIAMETER, CONSTRUCTION]) {
    const c = column(row, names);
    if (c && (typeof c.value === 'string' || (typeof c.value === 'number' && Number.isFinite(c.value)))) out[c.name] = c.value;
  }
  return out;
}

function flatRow(table: string, row: Raw): ToolRow {
  const life = column(row, LIFE);
  const perMinute = column(row, COST_PER_MIN);
  const cost = perMinute ?? column(row, COST);
  return {
    table,
    toolType: text(column(row, TOOL_TYPE)?.value),
    toolSeries: text(column(row, TOOL_SERIES)?.value),
    cutCode: num(column(row, CUT_CODE)?.value),
    hardnessHb: num(column(row, HARDNESS)?.value),
    diameterMm: num(column(row, DIAMETER)?.value),
    construction: text(column(row, CONSTRUCTION)?.value),
    cutType: (() => { const c = column(row, CUT_TYPE)?.value; return typeof c === 'number' ? String(c) : text(c); })(),
    toolLifeMin: perMinute ? 1 : num(life?.value),
    toolLifeCostUsd: num(cost?.value),
    pricedPerMinute: !!perMinute,
    key: rowKey(row),
    lifeColumn: perMinute ? null : life?.name ?? null,
    costColumn: cost?.name ?? null,
  };
}

/**
 * A document table (tblDrilling, tblGeneralTurning, the deep bore tables, tblGrooveMilling, tblKeyseatMill): the tool, its life and its
 * cost are stated once on the document, the cost sometimes per diameter breakpoint; the materials are nested. One tool row per material
 * and breakpoint (per material when the cost has no breakpoints), each carrying the document's own life and cost: they are the same
 * for every material, which is what the document says.
 */
function documentRows(table: string, doc: Raw): ToolRow[] {
  const life = num(doc.tool_life_min);
  const flatCost = num(doc.tool_life_cost_usd);
  const byDiameter = isRecord(doc.tool_life_cost_usd_by_diameter) ? doc.tool_life_cost_usd_by_diameter : null;
  const constructions = isRecord(doc.construction_by_diameter) ? doc.construction_by_diameter : {};
  const materials = Array.isArray(doc.materials) ? doc.materials.filter(isRecord) : [];
  const base = {
    table, toolType: text(doc.tool_type), toolSeries: text(doc.tool_series), cutType: text(doc.cut_type), pricedPerMinute: false,
    toolLifeMin: life, key: null,
    lifeColumn: life != null ? 'tool_life_min' : null,
  };
  const breakpoints = byDiameter ? Object.entries(byDiameter).map(([d, cost]) => ({ diameterMm: num(d), cost: num(cost), construction: text(constructions[d]) })) : [];
  const perMaterial = (m: Raw | null): ToolRow[] => {
    const material = { cutCode: m ? num(m.material_cut_code) : null, hardnessHb: m ? num(m.hardness) : null };
    if (breakpoints.length === 0) {
      return [{ ...base, ...material, diameterMm: null, construction: null, toolLifeCostUsd: flatCost, costColumn: flatCost != null ? 'tool_life_cost_usd' : null }];
    }
    return breakpoints.map((b) => ({
      ...base, ...material, diameterMm: b.diameterMm, construction: b.construction, toolLifeCostUsd: b.cost,
      costColumn: b.cost != null ? 'tool_life_cost_usd_by_diameter' : null,
    }));
  };
  return materials.length > 0 ? materials.flatMap((m) => perMaterial(m)) : perMaterial(null);
}

/**
 * A tool list (tblDovetailToolParameters): the tool, its series and its life are stated once on the document, the life in seconds, and
 * each tool of the list has its own diameter and price. One tool row per tool, for every material (the list names none).
 */
function toolListRows(table: string, doc: Raw, tools: unknown[]): ToolRow[] {
  const lifeS = num(doc.tool_life_s);
  return tools.filter(isRecord).map((tool) => {
    const cost = num(tool.tool_cost_usd);
    return {
      table, toolType: text(doc.tool_type), toolSeries: text(doc.tool_series), cutType: text(doc.cut_type), pricedPerMinute: false,
      cutCode: null, hardnessHb: null, diameterMm: num(tool.tool_diameter_mm), construction: text(doc.construction),
      toolLifeMin: lifeS != null ? lifeS / 60 : null, toolLifeCostUsd: cost, key: null,
      lifeColumn: lifeS != null ? 'tool_life_s' : null, costColumn: cost != null ? 'tool_cost_usd' : null,
    };
  });
}

/** Every tool row of a staged machining lookup table, whatever shape it was staged in. A table that is absent or holds no rows has none. */
export function toolRowsOf(table: string, raw: unknown): ToolRow[] {
  if (Array.isArray(raw)) return raw.filter(isRecord).map((r) => flatRow(table, r));
  if (!isRecord(raw)) return [];
  if (Array.isArray(raw.rows)) return raw.rows.filter(isRecord).map((r) => flatRow(table, r));
  if (Array.isArray(raw.tools) && 'tool_life_s' in raw) return toolListRows(table, raw, raw.tools);
  if ('tool_life_min' in raw || 'tool_life_cost_usd' in raw || 'tool_life_cost_usd_by_diameter' in raw) return documentRows(table, raw);
  return [];
}
