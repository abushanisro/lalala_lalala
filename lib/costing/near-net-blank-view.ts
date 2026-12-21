export type BlankFaceState = 'as_supplied' | 'allowance' | 'cut_from_solid' | 'not_read';

export interface BlankFace {
  face_id: number;
  surface: string;
  area_mm2: number;
  state: BlankFaceState;
  allowance_mm: { min: number; mean: number; max: number } | null;
  stock_mm: number | null;
}

export interface BlankComparison {
  comparison_version: string;
  aligned: boolean;
  misalignment: string | null;
  target_volume_mm3: number;
  source_volume_mm3: number;
  removed_volume_mm3?: number;
  faces?: BlankFace[];
  allowance_mm?: { min: number; mean: number | null; max: number } | null;
}

export interface BlankModelView {
  fileName: string | null;
  comparedAt: string | null;
  comparison: BlankComparison | null;
  faces: {
    asSupplied: number;
    allowance: number;
    cutFromSolid: number;
    notRead: number;
  } | null;
}

export interface StartingPieceQuote {
  startsFrom: string | null;
  boughtKg: number | null;
  materialCost: number;
  removedKg: number | null;
  processCost: number;
  cycleTimeMin: number;
  setups: number | null;
  totalCost: number;
}

export interface BlankCostComparison {
  currency: string | null;
  currencySymbol: string | null;
  fromBlank: StartingPieceQuote | null;
  fromStock: StartingPieceQuote;
  saving: {
    totalCost: number;
    materialCost: number;
    processCost: number;
    cycleTimeMin: number;
    removedKg: number | null;
  } | null;
  blank: { priceBasis: string } | null;
}

export const BLANK_MODEL_ACCEPT = '.step,.stp';

export function isBlankModelFile(name: string): boolean {
  return /\.(step|stp)$/i.test(name.trim());
}

const trim = (value: number, digits: number) =>
  String(Math.round(value * 10 ** digits) / 10 ** digits);

export const mm = (value: number) => `${trim(value, 2)} mm`;

export function mmRange(min: number, max: number): string {
  return trim(min, 2) === trim(max, 2) ? mm(max) : `${trim(min, 2)} to ${mm(max)}`;
}

export const cm3 = (mm3: number) => `${trim(mm3 / 1000, 1)} cm³`;

const SURFACE_LABELS: Record<string, string> = {
  plane: 'Flat face',
  cylinder: 'Round face',
  cone: 'Tapered face',
  sphere: 'Spherical face',
  torus: 'Fillet',
  bspline: 'Curved face',
};

export function faceLabel(face: Pick<BlankFace, 'face_id' | 'surface'>): string {
  return `${SURFACE_LABELS[face.surface] ?? 'Face'} ${face.face_id}`;
}

export interface FaceGroup {
  state: BlankFaceState;
  label: string;
  count: number;
  faceIds: number[];
  detail: string | null;
}

const GROUP_LABELS: Record<BlankFaceState, string> = {
  as_supplied: 'Left as the blank made them',
  allowance: 'Carry stock to machine off',
  cut_from_solid: 'Cut from solid metal',
  not_read: 'Not read',
};
const GROUP_ORDER: readonly BlankFaceState[] = [
  'allowance',
  'cut_from_solid',
  'as_supplied',
  'not_read',
];

export function faceGroups(comparison: BlankComparison | null | undefined): FaceGroup[] {
  const faces = comparison?.faces ?? [];
  return GROUP_ORDER.flatMap((state) => {
    const of = faces.filter((f) => f.state === state);
    if (of.length === 0) return [];
    const stock = of.flatMap((f) => (f.allowance_mm ? [f.allowance_mm] : []));
    const depth = of.flatMap((f) => (f.stock_mm != null ? [f.stock_mm] : []));
    const detail =
      state === 'allowance' && stock.length > 0
        ? mmRange(
            Math.min(...stock.map((s) => s.min)),
            Math.max(...stock.map((s) => s.max)),
          )
        : state === 'cut_from_solid' && depth.length > 0
          ? `${mmRange(Math.min(...depth), Math.max(...depth))} deep`
          : null;
    return [
      {
        state,
        label: GROUP_LABELS[state],
        count: of.length,
        faceIds: of.map((f) => f.face_id),
        detail,
      },
    ];
  });
}

export interface StockFace {
  faceId: number;
  label: string;
  stock: string;
  maxMm: number;
  areaMm2: number;
}

export function stockFaces(comparison: BlankComparison | null | undefined): StockFace[] {
  return (comparison?.faces ?? [])
    .flatMap((f) =>
      f.state === 'allowance' && f.allowance_mm
        ? [
            {
              faceId: f.face_id,
              label: faceLabel(f),
              stock: mmRange(f.allowance_mm.min, f.allowance_mm.max),
              maxMm: f.allowance_mm.max,
              areaMm2: f.area_mm2,
            },
          ]
        : [],
    )
    .sort((a, b) => b.maxMm - a.maxMm || a.faceId - b.faceId);
}

export function blankYieldPct(
  comparison: BlankComparison | null | undefined,
): number | null {
  if (
    !comparison ||
    !(comparison.source_volume_mm3 > 0) ||
    !(comparison.target_volume_mm3 > 0)
  )
    return null;
  return Math.round((comparison.target_volume_mm3 / comparison.source_volume_mm3) * 100);
}

const money = (symbol: string, value: number) =>
  `${symbol}${value.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
const kilos = (value: number | null) =>
  value == null ? 'Not set' : `${trim(value, 3)} kg`;
const minutes = (value: number) => `${trim(value, 1)} min`;

function utilization(quote: StartingPieceQuote): string {
  if (quote.boughtKg == null || quote.removedKg == null || !(quote.boughtKg > 0))
    return 'Not set';
  return `${trim(Math.max(0, (quote.boughtKg - quote.removedKg) / quote.boughtKg) * 100, 1)}%`;
}

export interface ComparisonRow {
  label: string;
  fromStock: string;
  fromBlank: string;
  total?: true;
}

export function comparisonRows(
  c: BlankCostComparison | null | undefined,
): ComparisonRow[] {
  if (!c?.fromBlank) return [];
  const symbol = c.currencySymbol ?? '';
  const [stock, blank] = [c.fromStock, c.fromBlank];
  const setups = (n: number | null) => (n == null ? 'Not set' : String(n));
  return [
    {
      label: 'Starts from',
      fromStock: stock.startsFrom ?? 'Not set',
      fromBlank: blank.startsFrom ?? 'Not set',
    },
    {
      label: 'Metal bought',
      fromStock: kilos(stock.boughtKg),
      fromBlank: kilos(blank.boughtKg),
    },
    {
      label: 'Machined off',
      fromStock: kilos(stock.removedKg),
      fromBlank: kilos(blank.removedKg),
    },
    {
      label: 'Material utilization',
      fromStock: utilization(stock),
      fromBlank: utilization(blank),
    },
    {
      label: 'Machining time',
      fromStock: minutes(stock.cycleTimeMin),
      fromBlank: minutes(blank.cycleTimeMin),
    },
    { label: 'Setups', fromStock: setups(stock.setups), fromBlank: setups(blank.setups) },
    {
      label: 'Material',
      fromStock: money(symbol, stock.materialCost),
      fromBlank: money(symbol, blank.materialCost),
    },
    {
      label: 'Process',
      fromStock: money(symbol, stock.processCost),
      fromBlank: money(symbol, blank.processCost),
    },
    {
      label: 'Total per part',
      fromStock: money(symbol, stock.totalCost),
      fromBlank: money(symbol, blank.totalCost),
      total: true,
    },
  ];
}

export interface SavingLine {
  text: string;
  tone: 'saves' | 'costs' | 'same';
}

export function savingLine(c: BlankCostComparison | null | undefined): SavingLine | null {
  if (!c?.fromBlank || !c.saving) return null;
  const symbol = c.currencySymbol ?? '';
  const { totalCost, cycleTimeMin } = c.saving;
  const share =
    c.fromStock.totalCost > 0
      ? ` (${trim(Math.abs(totalCost / c.fromStock.totalCost) * 100, 1)}%)`
      : '';
  const time =
    Math.abs(cycleTimeMin) >= 0.05
      ? `${minutes(Math.abs(cycleTimeMin))} ${cycleTimeMin > 0 ? 'less' : 'more'} machining`
      : null;
  if (Math.abs(totalCost) < 0.005)
    return {
      tone: 'same',
      text: `From the blank costs the same a part as from stock${time ? `, with ${time}` : ''}.`,
    };
  const and = time ? ` and ${time}` : '';
  return totalCost > 0
    ? {
        tone: 'saves',
        text: `From the blank: ${money(symbol, totalCost)} less a part${share}${and}.`,
      }
    : {
        tone: 'costs',
        text: `From the blank: ${money(symbol, -totalCost)} more a part${share}${and}.`,
      };
}

export function metalLine(c: BlankCostComparison | null | undefined): string | null {
  if (!c?.fromBlank) return null;
  const [stock, blank] = [c.fromStock.boughtKg, c.fromBlank.boughtKg];
  if (stock == null || blank == null || !(stock > 0)) return null;
  const less = stock - blank;
  if (Math.abs(less) < 0.0005) return null;
  return `The blank needs ${trim((Math.abs(less) / stock) * 100, 1)}% ${less > 0 ? 'less' : 'more'} metal than the stock: ${kilos(blank)} against ${kilos(stock)} a part.`;
}

export function engineKeys<T>(value: T): T {
  if (Array.isArray(value))
    return (value as unknown[]).map((item) => engineKeys(item)) as unknown as T;
  if (
    value !== null &&
    typeof value === 'object' &&
    Object.getPrototypeOf(value) === Object.prototype
  ) {
    return Object.fromEntries(
      Object.entries(value as Record<string, unknown>).map(([key, item]) => [
        key.replace(/[A-Z]/g, (letter) => `_${letter.toLowerCase()}`),
        engineKeys(item),
      ]),
    ) as T;
  }
  return value;
}

export const blankModelView = (view: BlankModelView): BlankModelView =>
  view.comparison ? { ...view, comparison: engineKeys(view.comparison) } : view;
