// A machined part's near-net blank (a forging or casting with its own CAD model), as the Cost Guide shows it. Pure.
//
// The shapes mirror the backend: services/blank-model.service.ts (the blank and the CAD engine's comparison of it with the part) and
// costing/near-net/near-net-blank.ts (the part machined from its blank beside the same part machined from stock). Lengths in mm,
// volumes in mm³, masses in kg, times in minutes, money in the comparison's own currency.

export type BlankFaceState = 'as_supplied' | 'allowance' | 'cut_from_solid' | 'not_read';

/** One face of the part, by what the blank leaves in front of it. */
export interface BlankFace {
  face_id: number;
  surface: string;
  area_mm2: number;
  state: BlankFaceState;
  /** The stock on the face along its outward normal, when it carries some. */
  allowance_mm: { min: number; mean: number; max: number } | null;
  /** The depth of solid metal in front of a face the blank does not have (a hole or pocket cut from solid). */
  stock_mm: number | null;
}

export interface BlankComparison {
  comparison_version: string;
  /** False when the two models are not in one coordinate frame: nothing is then read from them. */
  aligned: boolean;
  misalignment: string | null;
  target_volume_mm3: number;
  source_volume_mm3: number;
  removed_volume_mm3?: number;
  faces?: BlankFace[];
  allowance_mm?: { min: number; mean: number | null; max: number } | null;
}

/** GET /bom-items/:id/blank-model. Every field is null for a part with no blank. */
export interface BlankModelView {
  fileName: string | null;
  comparedAt: string | null;
  comparison: BlankComparison | null;
  faces: { asSupplied: number; allowance: number; cutFromSolid: number; notRead: number } | null;
}

/** One way of making the part: the piece it starts from and what the quote comes to. */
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

/** GET /bom-items/:id/blank-model/cost-comparison. `saving` is from stock less from the blank: positive where the blank is better. */
export interface BlankCostComparison {
  currency: string | null;
  currencySymbol: string | null;
  fromBlank: StartingPieceQuote | null;
  fromStock: StartingPieceQuote;
  saving: { totalCost: number; materialCost: number; processCost: number; cycleTimeMin: number; removedKg: number | null } | null;
  /** How the blank's metal is priced, in the quote's own words; null when the part has no usable blank. */
  blank: { priceBasis: string } | null;
}

/** The blank file types the part page offers: the comparison is solid against solid, so STEP only. */
export const BLANK_MODEL_ACCEPT = '.step,.stp';

/** Whether a picked file is one the blank route takes, by its name. */
export function isBlankModelFile(name: string): boolean {
  return /\.(step|stp)$/i.test(name.trim());
}

const trim = (value: number, digits: number) => String(Math.round(value * 10 ** digits) / 10 ** digits);

/** A length in mm, to a hundredth: "3 mm", "2.54 mm". */
export const mm = (value: number) => `${trim(value, 2)} mm`;

/** A range of stock: one figure when both ends read the same, "2 to 6.09 mm" otherwise. */
export function mmRange(min: number, max: number): string {
  return trim(min, 2) === trim(max, 2) ? mm(max) : `${trim(min, 2)} to ${mm(max)}`;
}

/** A volume in cm³, to a tenth. */
export const cm3 = (mm3: number) => `${trim(mm3 / 1000, 1)} cm³`;

const SURFACE_LABELS: Record<string, string> = {
  plane: 'Flat face', cylinder: 'Round face', cone: 'Tapered face', sphere: 'Spherical face', torus: 'Fillet', bspline: 'Curved face',
};

/** A face as a person names it: its kind of surface and its number in the part's analysis. */
export function faceLabel(face: Pick<BlankFace, 'face_id' | 'surface'>): string {
  return `${SURFACE_LABELS[face.surface] ?? 'Face'} ${face.face_id}`;
}

export interface FaceGroup {
  state: BlankFaceState;
  /** What the blank leaves on these faces, in words. */
  label: string;
  count: number;
  faceIds: number[];
  /** The stock on them, where they carry some; null otherwise. */
  detail: string | null;
}

const GROUP_LABELS: Record<BlankFaceState, string> = {
  as_supplied: 'Left as the blank made them',
  allowance: 'Carry stock to machine off',
  cut_from_solid: 'Cut from solid metal',
  not_read: 'Not read',
};
const GROUP_ORDER: readonly BlankFaceState[] = ['allowance', 'cut_from_solid', 'as_supplied', 'not_read'];

/** The part's faces grouped by what the blank leaves on them, in the order a machinist asks: what is cut first, then what is left. Empty groups are left out. */
export function faceGroups(comparison: BlankComparison | null | undefined): FaceGroup[] {
  const faces = comparison?.faces ?? [];
  return GROUP_ORDER.flatMap((state) => {
    const of = faces.filter((f) => f.state === state);
    if (of.length === 0) return [];
    const stock = of.flatMap((f) => (f.allowance_mm ? [f.allowance_mm] : []));
    const depth = of.flatMap((f) => (f.stock_mm != null ? [f.stock_mm] : []));
    const detail = state === 'allowance' && stock.length > 0
      ? mmRange(Math.min(...stock.map((s) => s.min)), Math.max(...stock.map((s) => s.max)))
      : state === 'cut_from_solid' && depth.length > 0
        ? `${mmRange(Math.min(...depth), Math.max(...depth))} deep`
        : null;
    return [{ state, label: GROUP_LABELS[state], count: of.length, faceIds: of.map((f) => f.face_id), detail }];
  });
}

export interface StockFace {
  faceId: number;
  label: string;
  /** The stock on it: least to greatest, or the one figure when it is even. */
  stock: string;
  /** The greatest stock on it (mm): what the list is ordered by. */
  maxMm: number;
  areaMm2: number;
}

/** Every face that carries stock, the deepest first: where the roughing starts. */
export function stockFaces(comparison: BlankComparison | null | undefined): StockFace[] {
  return (comparison?.faces ?? [])
    .flatMap((f) => (f.state === 'allowance' && f.allowance_mm
      ? [{ faceId: f.face_id, label: faceLabel(f), stock: mmRange(f.allowance_mm.min, f.allowance_mm.max), maxMm: f.allowance_mm.max, areaMm2: f.area_mm2 }]
      : []))
    .sort((a, b) => b.maxMm - a.maxMm || a.faceId - b.faceId);
}

/** How much of the blank ends in the part, as a whole percentage; null when either volume is missing. */
export function blankYieldPct(comparison: BlankComparison | null | undefined): number | null {
  if (!comparison || !(comparison.source_volume_mm3 > 0) || !(comparison.target_volume_mm3 > 0)) return null;
  return Math.round((comparison.target_volume_mm3 / comparison.source_volume_mm3) * 100);
}

const money = (symbol: string, value: number) => `${symbol}${value.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
const kilos = (value: number | null) => (value == null ? '—' : `${trim(value, 3)} kg`);
const minutes = (value: number) => `${trim(value, 1)} min`;

/** The share of the metal bought that ends in the part ("62.6%"): bought less machined off, over bought. A dash when either mass is missing. */
function utilization(quote: StartingPieceQuote): string {
  if (quote.boughtKg == null || quote.removedKg == null || !(quote.boughtKg > 0)) return '—';
  return `${trim(Math.max(0, (quote.boughtKg - quote.removedKg) / quote.boughtKg) * 100, 1)}%`;
}

export interface ComparisonRow {
  label: string;
  fromStock: string;
  fromBlank: string;
  /** The row is a total: drawn stronger. */
  total?: true;
}

/**
 * The two quotes side by side, row by row: the piece each starts from, the metal bought and machined off, the share of the metal bought
 * that ends in the part, the machining time, the setups and the cost. Empty when the part has no from-blank quote (no usable blank).
 */
export function comparisonRows(c: BlankCostComparison | null | undefined): ComparisonRow[] {
  if (!c?.fromBlank) return [];
  const symbol = c.currencySymbol ?? '';
  const [stock, blank] = [c.fromStock, c.fromBlank];
  const setups = (n: number | null) => (n == null ? '—' : String(n));
  return [
    { label: 'Starts from', fromStock: stock.startsFrom ?? '—', fromBlank: blank.startsFrom ?? '—' },
    { label: 'Metal bought', fromStock: kilos(stock.boughtKg), fromBlank: kilos(blank.boughtKg) },
    { label: 'Machined off', fromStock: kilos(stock.removedKg), fromBlank: kilos(blank.removedKg) },
    { label: 'Material utilization', fromStock: utilization(stock), fromBlank: utilization(blank) },
    { label: 'Machining time', fromStock: minutes(stock.cycleTimeMin), fromBlank: minutes(blank.cycleTimeMin) },
    { label: 'Setups', fromStock: setups(stock.setups), fromBlank: setups(blank.setups) },
    { label: 'Material', fromStock: money(symbol, stock.materialCost), fromBlank: money(symbol, blank.materialCost) },
    { label: 'Process', fromStock: money(symbol, stock.processCost), fromBlank: money(symbol, blank.processCost) },
    { label: 'Total per part', fromStock: money(symbol, stock.totalCost), fromBlank: money(symbol, blank.totalCost), total: true },
  ];
}

export interface SavingLine {
  text: string;
  /** Whether machining from the blank is cheaper, dearer or the same as from stock. */
  tone: 'saves' | 'costs' | 'same';
}

/**
 * What the blank changes, in one sentence: the cost per part against stock (with its share of the from-stock total) and the
 * machining time. Null when there is no from-blank quote. The blank's own forging cost is not in either figure, and the sentence
 * says what is compared: machining and metal.
 */
export function savingLine(c: BlankCostComparison | null | undefined): SavingLine | null {
  if (!c?.fromBlank || !c.saving) return null;
  const symbol = c.currencySymbol ?? '';
  const { totalCost, cycleTimeMin } = c.saving;
  const share = c.fromStock.totalCost > 0 ? ` (${trim(Math.abs(totalCost / c.fromStock.totalCost) * 100, 1)}%)` : '';
  const time = Math.abs(cycleTimeMin) >= 0.05 ? `${minutes(Math.abs(cycleTimeMin))} ${cycleTimeMin > 0 ? 'less' : 'more'} machining` : null;
  if (Math.abs(totalCost) < 0.005) return { tone: 'same', text: `From the blank costs the same a part as from stock${time ? `, with ${time}` : ''}.` };
  const and = time ? ` and ${time}` : '';
  return totalCost > 0
    ? { tone: 'saves', text: `From the blank: ${money(symbol, totalCost)} less a part${share}${and}.` }
    : { tone: 'costs', text: `From the blank: ${money(symbol, -totalCost)} more a part${share}${and}.` };
}

/**
 * The metal the blank needs against the stock, in one sentence: the difference as a share of the stock's, and the two masses a part.
 * Null when there is no from-blank quote, a mass is missing, or the two are the same to the gram.
 */
export function metalLine(c: BlankCostComparison | null | undefined): string | null {
  if (!c?.fromBlank) return null;
  const [stock, blank] = [c.fromStock.boughtKg, c.fromBlank.boughtKg];
  if (stock == null || blank == null || !(stock > 0)) return null;
  const less = stock - blank;
  if (Math.abs(less) < 0.0005) return null;
  return `The blank needs ${trim((Math.abs(less) / stock) * 100, 1)}% ${less > 0 ? 'less' : 'more'} metal than the stock: ${kilos(blank)} against ${kilos(stock)} a part.`;
}


/**
 * The API camelCases every key of every response (the backend's global TransformInterceptor), but the CAD engine's comparison is declared, stored and read
 * here by its own snake_case names (`source_volume_mm3`, `face_id`, `allowance_mm`). The comparison's keys are put back to those names where it arrives,
 * so no reader sees `undefined` for a name that was renamed on the way. A key already in snake_case is left as it is.
 */
export function engineKeys<T>(value: T): T {
  if (Array.isArray(value)) return (value as unknown[]).map((item) => engineKeys(item)) as unknown as T;
  if (value !== null && typeof value === 'object' && Object.getPrototypeOf(value) === Object.prototype) {
    return Object.fromEntries(Object.entries(value as Record<string, unknown>)
      .map(([key, item]) => [key.replace(/[A-Z]/g, (letter) => `_${letter.toLowerCase()}`), engineKeys(item)])) as T;
  }
  return value;
}

/** A part's blank as the API sends it, with its comparison in the engine's own key names. */
export const blankModelView = (view: BlankModelView): BlankModelView => (view.comparison ? { ...view, comparison: engineKeys(view.comparison) } : view);
