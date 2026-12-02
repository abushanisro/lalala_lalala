import type { MachiningMaterialKey } from './material-key';
import type { ToolRow } from './tool-tables';

/**
 * The reference row a tool's life and cost are read from, for one operation's tool and one material.
 *
 * The rows of the tool (its type, and its series, construction and cut type where the operation names them) at the tool's size are
 * matched to the material in the order the data allows, and the result names the rung it was found on:
 *   1. cut_code            a row of the material's own cut code;
 *   2. family_hardness     a row of its cut-code family, nearest in hardness, inside the family's own hardness range (the rule the
 *                          cutting data is read by, machining-material-hardness.ts);
 *   3. same_on_all_rows    no row for the material, but every row of that tool and size carries the same life and the same cost: the
 *                          table states one figure for the tool whatever the material, so it is that figure;
 *   4. none                not found, with the reason. Nothing is taken from a row of another tool or size.
 * A table that has no row of the tool's type at all still states a tool life when every row of it carries the same one (tblMilling:
 * 83 minutes on every row): that life is the table's for its operation (`lifeOfTable`), and the price is then read elsewhere.
 */
export type ToolRowRung = 'cut_code' | 'family_hardness' | 'same_on_all_rows';

export interface ToolRowWant {
  toolType: string | null;
  toolSeries?: string | null;
  construction?: string | null;
  cutType?: string | null;
  /** The tool's size; null when the operation has none (an insert). */
  diameterMm: number | null;
}

export interface ToolRowMatch {
  row: ToolRow | null;
  rung: ToolRowRung | null;
  /** How the row was found, or why none was. */
  note: string;
  /** A life every row of the table carries, when no row of the tool was found. */
  lifeOfTable: { min: number; rows: number; column: string | null } | null;
}

const same = (a: number | null, b: number | null) => a === b || (a != null && b != null && Math.abs(a - b) < 1e-9);

/** The single life and cost a set of rows agree on, or null when they differ. */
function agreed(rows: readonly ToolRow[]): { life: number | null; cost: number | null } | null {
  if (rows.length === 0) return null;
  const first = rows[0];
  return rows.every((r) => same(r.toolLifeMin, first.toolLifeMin) && same(r.toolLifeCostUsd, first.toolLifeCostUsd))
    ? { life: first.toolLifeMin, cost: first.toolLifeCostUsd }
    : null;
}

const within = (values: readonly number[], v: number) => values.length > 0 && v >= Math.min(...values) && v <= Math.max(...values);

export function matchToolRow(table: string, rows: readonly ToolRow[], material: MachiningMaterialKey, want: ToolRowWant): ToolRowMatch {
  const none = (note: string, lifeOfTable: ToolRowMatch['lifeOfTable'] = null): ToolRowMatch => ({ row: null, rung: null, note, lifeOfTable });
  if (rows.length === 0) return none(`${table} is not staged or holds no tool rows`);

  // A life every row of the table carries is the table's own, whatever the tool.
  const firstLife = rows[0].toolLifeMin;
  const uniformLife = firstLife != null && rows.every((r) => same(r.toolLifeMin, firstLife)) ? { min: firstLife, rows: rows.length, column: rows[0].lifeColumn } : null;
  const tool = want.toolType ?? 'tool';
  let own = want.toolType ? rows.filter((r) => r.toolType === want.toolType) : [...rows];
  if (own.length === 0) return none(`${table} has no ${tool} row`, uniformLife);
  for (const [name, value, of] of [
    ['series', want.toolSeries, (r: ToolRow) => r.toolSeries],
    ['construction', want.construction, (r: ToolRow) => r.construction],
    ['cut type', want.cutType, (r: ToolRow) => r.cutType],
  ] as const) {
    if (value == null || !own.some((r) => of(r) != null)) continue;
    const kept = own.filter((r) => of(r) === value);
    if (kept.length === 0) return none(`${table} has no ${tool} row of ${name} ${value}`, uniformLife);
    own = kept;
  }

  // The tool's size: the nearest diameter the table has rows at, inside the range it covers (a size outside it is not in the table).
  const diameters = [...new Set(own.map((r) => r.diameterMm).filter((d): d is number => d != null))].sort((a, b) => a - b);
  let sized = own;
  let at = '';
  if (diameters.length > 0) {
    const size = want.diameterMm;
    if (size == null) {
      if (!agreed(own)) return none(`${table} prices ${want.toolType ?? 'the tool'} by its diameter, and the operation states none`, uniformLife);
    } else {
      if (!within(diameters, size)) {
        return none(`${table} has ${tool} rows from Ø${diameters[0]} to Ø${diameters[diameters.length - 1]} mm, not Ø${size} mm`, uniformLife);
      }
      const nearest = diameters.reduce((best, d) => (Math.abs(d - size) < Math.abs(best - size) ? d : best), diameters[0]);
      sized = own.filter((r) => r.diameterMm === nearest);
      at = ` at Ø${nearest} mm`;
    }
  }

  const keyed = sized.filter((r) => r.cutCode != null);
  if (keyed.length > 0 && material.cutCode != null) {
    const exact = keyed.filter((r) => r.cutCode === material.cutCode);
    const one = agreed(exact);
    if (exact.length > 0 && one) return { row: exact[0], rung: 'cut_code', note: `${table}: cut code ${material.cutCode}${at}`, lifeOfTable: null };
  }
  const hardness = material.hardnessHb;
  if (keyed.length > 0 && hardness != null) {
    const family = keyed.flatMap((r) => (r.cutCode != null && r.hardnessHb != null && material.families.includes(Math.trunc(r.cutCode)) ? [{ row: r, cutCode: r.cutCode, hb: r.hardnessHb }] : []));
    if (within(family.map((f) => f.hb), hardness)) {
      const nearest = family.reduce((best, f) => (Math.abs(f.hb - hardness) < Math.abs(best.hb - hardness) ? f : best), family[0]);
      return { row: nearest.row, rung: 'family_hardness', note: `${table}: cut code ${nearest.cutCode}, ${nearest.hb} HB, the nearest of the material's family${at}`, lifeOfTable: null };
    }
  }
  const one = agreed(sized);
  if (one && (one.life != null || one.cost != null)) {
    const what = keyed.length > 0 ? `no row for ${material.cutCode != null ? `cut code ${material.cutCode}` : `the ${material.source}`}; ` : '';
    return { row: sized[0], rung: 'same_on_all_rows', note: `${table}: ${what}the same on all ${sized.length} ${tool} rows${at}`, lifeOfTable: null };
  }
  return none(`${table} has no ${tool} row for ${material.cutCode != null ? `cut code ${material.cutCode}` : material.source}${at}, and its rows differ`, uniformLife);
}
