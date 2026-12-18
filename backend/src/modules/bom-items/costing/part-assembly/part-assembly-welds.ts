export const PART_ASSEMBLY_WELDS_KEY = 'partAssemblyWelds';

export const WELD_PROCESSES = [
  'MIG Welding',
  'Spot Welding',
  'Laser Seam Welding',
] as const;
export type WeldProcess = (typeof WELD_PROCESSES)[number];
export type WeldFeature = 'Edge' | 'Blank' | 'SimpleHole';

export const WELD_OPERATIONS: Readonly<
  Record<WeldProcess, readonly { operation: string; feature: WeldFeature }[]>
> = {
  'MIG Welding': [
    { operation: 'Bevel Groove Welding', feature: 'Edge' },
    { operation: 'Fillet Welding', feature: 'Edge' },
    { operation: 'Flared Bevel Groove Welding', feature: 'Edge' },
    { operation: 'Flared V-Groove Welding', feature: 'Edge' },
    { operation: 'Groove Welding', feature: 'Blank' },
    { operation: 'J-Groove Welding', feature: 'Edge' },
    { operation: 'Other Welding', feature: 'Blank' },
    { operation: 'Plug Welding', feature: 'SimpleHole' },
    { operation: 'Square Groove Welding', feature: 'Edge' },
    { operation: 'Tack Welding', feature: 'Edge' },
    { operation: 'U-Groove Welding', feature: 'Edge' },
    { operation: 'V-Groove Welding', feature: 'Edge' },
    { operation: 'Wrap Tie Welding', feature: 'Edge' },
  ],
  'Spot Welding': [
    { operation: 'Spot Welding', feature: 'Blank' },
    { operation: 'Spot Welding', feature: 'Edge' },
  ],
  'Laser Seam Welding': [
    { operation: 'Laser Seam Welding', feature: 'Blank' },
    { operation: 'Laser Seam Welding', feature: 'Edge' },
  ],
};

export interface PartAssemblyWeld {
  id: string;
  process: WeldProcess;
  operation: string;
  feature: WeldFeature;
  count: number | null;
  lengthMm: number | null;
  sizeMm: number | null;
  thicknessMm: number | null;
  areaMm2: number | null;
  depthMm: number | null;
  bevel: boolean;
  grind: boolean;
  finishGrind: boolean;
  wireBrush: boolean;
  label: string;
  enabled: boolean;
}

type Row = Readonly<Record<string, unknown>>;
const positive = (v: unknown): number | null =>
  v == null || v === '' || !Number.isFinite(Number(v)) || Number(v) <= 0
    ? null
    : Number(v);
const text = (v: unknown): string | null =>
  typeof v === 'string' && v.trim() !== '' ? v.trim() : null;
const oneOf = <T extends string>(options: readonly T[], v: unknown): T | null =>
  typeof v === 'string' && (options as readonly string[]).includes(v) ? (v as T) : null;

export function parseWeldRow(raw: unknown, index: number): PartAssemblyWeld | null {
  if (!raw || typeof raw !== 'object') return null;
  const r = raw as Row;
  const process = oneOf(WELD_PROCESSES, r.process);
  if (!process) return null;
  const operations = WELD_OPERATIONS[process];
  const operation =
    text(r.operation) ??
    (operations.length === 2 && operations[0].operation === operations[1].operation
      ? operations[0].operation
      : null);
  const feature = oneOf<WeldFeature>(['Edge', 'Blank', 'SimpleHole'], r.feature);
  const match = operations.find(
    (o) => o.operation === operation && (feature == null || o.feature === feature),
  );
  if (!match) return null;
  const count = positive(r.count);
  return {
    id: text(r.id) ?? `weld-${index + 1}`,
    process,
    operation: match.operation,
    feature: match.feature,
    count: count == null ? null : Math.max(1, Math.round(count)),
    lengthMm: positive(r.lengthMm),
    sizeMm: positive(r.sizeMm),
    thicknessMm: positive(r.thicknessMm),
    areaMm2: positive(r.areaMm2),
    depthMm: positive(r.depthMm),
    bevel: r.bevel === true,
    grind: r.grind === true,
    finishGrind: r.finishGrind === true,
    wireBrush: r.wireBrush === true,
    label: text(r.label) ?? `${match.operation} ${index + 1}`,
    enabled: r.enabled !== false,
  };
}

export function weldTable(table: unknown): {
  welds: PartAssemblyWeld[];
  ignored: string[];
} {
  const rows = Array.isArray(table) ? table : [];
  const welds: PartAssemblyWeld[] = [];
  const ignored: string[] = [];
  rows.forEach((raw, i) => {
    const w = parseWeldRow(raw, i);
    if (w) welds.push(w);
    else {
      const r = (raw ?? {}) as Row;
      ignored.push(
        `weld table row ${i + 1}: no known weld ("${typeof r.process === 'string' ? r.process : ''}${typeof r.operation === 'string' ? ` / ${r.operation}` : ''}")`,
      );
    }
  });
  return { welds, ignored };
}
