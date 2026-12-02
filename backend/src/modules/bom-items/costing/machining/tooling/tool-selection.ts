/**
 * The reference export's tool list, read for one operation's tool: which series of a tool type can be the tool at a size
 * (tblSystemToolDeclarations: each series with the sizes it is made in, whether it carries inserts, its tool material and the virtual
 * series it stands under), what a series changes of its parent's figures (tblToolSeriesMultipliers), and the holder a tool of a
 * diameter sits in (toolHolderSize). Selection only narrows: the tool an operation is cut with is the one its cutting data is for.
 */
export interface ToolDeclaration {
  ToolType: string;
  ToolSeries: string;
  HasInserts: boolean | string;
  MinSeriesSizeMm: number;
  MaxSeriesSizeMm: number;
  ParentToolSeriesName?: string | null;
  Precedence?: number | null;
  ToolMaterial: string;
  Virtual?: boolean | string;
}

export interface ToolSeriesMultiplier { ToolSeries: string; ColumnName: string; Multiplier: number }
export interface ToolHolderRow { ToolHolderType: string; ToolDiameterMm: number; ToolHolderDiameterMm: number }

const truthy = (v: unknown) => v === true || String(v).toLowerCase() === 'true';

/** A series made in every size states its range as 0 to 0. */
const anySize = (d: ToolDeclaration) => d.MinSeriesSizeMm === 0 && d.MaxSeriesSizeMm === 0;

/**
 * The series of a tool type that can be the tool at a size, in the reference's own order of preference (Precedence, lowest first):
 * every candidate, so a caller with more than one can cost each and keep the cheaper. A size no series is made in has none.
 */
export function toolCandidates(declarations: readonly ToolDeclaration[], toolType: string, sizeMm: number | null): ToolDeclaration[] {
  return declarations
    .filter((d) => d.ToolType === toolType && (sizeMm == null || anySize(d) || (sizeMm >= d.MinSeriesSizeMm && sizeMm <= d.MaxSeriesSizeMm)))
    .sort((a, b) => (a.Precedence ?? 0) - (b.Precedence ?? 0));
}

/** A declared series: its tool material and whether it carries inserts. Null when the reference does not list the series. */
export function toolDeclaration(declarations: readonly ToolDeclaration[], toolSeries: string | null | undefined): { toolMaterial: string; hasInserts: boolean } | null {
  const d = toolSeries ? declarations.find((x) => x.ToolSeries === toolSeries) : undefined;
  return d ? { toolMaterial: d.ToolMaterial, hasInserts: truthy(d.HasInserts) } : null;
}

/** What a series changes of the life or the cost of its tool (1 when the reference states no multiplier for it). */
export function seriesMultiplier(multipliers: readonly ToolSeriesMultiplier[], toolSeries: string | null | undefined, column: 'toolLife' | 'toolLifeCost' | 'toolCost'): { value: number; stated: boolean } {
  const row = toolSeries ? multipliers.find((m) => m.ToolSeries === toolSeries && m.ColumnName === column) : undefined;
  return row && Number.isFinite(row.Multiplier) && row.Multiplier > 0 ? { value: row.Multiplier, stated: true } : { value: 1, stated: false };
}

/** The holder a tool of a diameter sits in: the smallest of the holder type's bands that reaches the diameter. */
export function toolHolder(holders: readonly ToolHolderRow[], toolDiameterMm: number | null, type = 'Virtual Holder Standard'): { type: string; toolDiameterMm: number; diameterMm: number } | null {
  if (toolDiameterMm == null) return null;
  const bands = holders.filter((h) => h.ToolHolderType === type && h.ToolDiameterMm >= toolDiameterMm).sort((a, b) => a.ToolDiameterMm - b.ToolDiameterMm);
  if (bands.length === 0) return null;
  return { type: bands[0].ToolHolderType, toolDiameterMm: bands[0].ToolDiameterMm, diameterMm: bands[0].ToolHolderDiameterMm };
}
