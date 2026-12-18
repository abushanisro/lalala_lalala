import type { CostSummaryDto } from '../../dto/cost-breakdown.dto';
import type { BlankComparison } from '../../services/blank-model.service';
import type { MachiningCostInput } from '../machining/process/cost-machining-engine';
import type {
  BlankTurningStock,
  TurnedRing,
} from '../machining/process/turned-diameters';

type BlankResult = NonNullable<MachiningCostInput['blankResult']>;

export interface NearNetBlankSummary {
  fileName: string | null;
  blankVolumeMm3: number;
  partVolumeMm3: number;
  removedVolumeMm3: number;
  faces: { asSupplied: number; allowance: number; cutFromSolid: number; notRead: number };
  allowanceMm: { min: number; mean: number | null; max: number } | null;
  priceBasis: string;
}

export interface NearNetBlank {
  comparison: BlankComparison & {
    removed_volume_mm3: number;
    faces: NonNullable<BlankComparison['faces']>;
  };
  fileName: string | null;
  asSuppliedFaceIds: number[];
}

export function nearNetBlankOf(item: {
  blankComparison?: BlankComparison | null;
  blankModelName?: string | null;
}): NearNetBlank | null {
  const c = item.blankComparison;
  if (!c?.aligned || !Array.isArray(c.faces) || typeof c.removed_volume_mm3 !== 'number')
    return null;
  if (
    !(c.source_volume_mm3 > 0) ||
    !(c.target_volume_mm3 > 0) ||
    c.source_volume_mm3 < c.target_volume_mm3
  )
    return null;
  return {
    comparison: c as NearNetBlank['comparison'],
    fileName: item.blankModelName ?? null,
    asSuppliedFaceIds: c.faces
      .filter((f) => f.state === 'as_supplied')
      .map((f) => f.face_id),
  };
}

export const NEAR_NET_SIZE_SOURCE =
  "The part's blank model, compared with the part's own model";

const r3 = (v: number) => Math.round(v * 1000) / 1000;

type Axis = 0 | 1 | 2;
interface Box {
  lo: [number, number, number];
  hi: [number, number, number];
}

function boxOf(values: readonly number[] | undefined): Box | null {
  if (values?.length !== 6 || !values.every((v) => Number.isFinite(v))) return null;
  const [x0 = 0, y0 = 0, z0 = 0, x1 = 0, y1 = 0, z1 = 0] = values;
  return { lo: [x0, y0, z0], hi: [x1, y1, z1] };
}

const CROSS: Record<Axis, [Axis, Axis]> = { 0: [1, 2], 1: [0, 2], 2: [0, 1] };

function turningAxisOf(box: Box, largestDiameterMm: number): Axis | null {
  const extent = (axis: Axis) => box.hi[axis] - box.lo[axis];
  const near = (a: number, b: number) => Math.abs(a - b) <= 0.01 * Math.max(a, b);
  let found: Axis | null = null;
  let fits = 0;
  for (const axis of [0, 1, 2] as const) {
    const [a, b] = CROSS[axis];
    if (near(extent(a), extent(b)) && near(extent(a), largestDiameterMm)) {
      found = axis;
      fits += 1;
    }
  }
  return fits === 1 ? found : null;
}

export interface PartHole {
  key: string;
  diameterMm: number;
  faceIds: readonly number[];
}

export function blankBoreStock(
  blank: NearNetBlank,
  holes: readonly PartHole[],
): Record<string, number> {
  const c = blank.comparison;
  const faceOf = new Map(c.faces.map((f) => [f.face_id, f]));
  const tolerance = c.face_tolerance_mm ?? 0;
  const out: Record<string, number> = {};
  for (const hole of holes) {
    const faces = hole.faceIds.flatMap((id) => faceOf.get(id) ?? []);
    const read = faces.filter(
      (f) => f.state === 'allowance' || f.state === 'as_supplied',
    );
    if (read.length === 0 || faces.some((f) => f.state === 'cut_from_solid')) continue;
    const stock = Math.max(
      0,
      ...read.map((f) => (f.state === 'allowance' ? (f.allowance_mm?.max ?? 0) : 0)),
    );
    if (!(hole.diameterMm > 0) || 2 * stock >= hole.diameterMm - tolerance) continue;
    out[hole.key] = stock > tolerance ? r3(stock) : 0;
  }
  return out;
}

export function blankTurningStock(
  blank: NearNetBlank,
  rings: readonly TurnedRing[],
  holes: readonly PartHole[] = [],
): BlankTurningStock {
  const c = blank.comparison;
  const faceOf = new Map(c.faces.map((f) => [f.face_id, f]));
  const tolerance = c.face_tolerance_mm ?? 0;
  const radialStockMm: Record<string, number> = {};
  const notReadRingIds: string[] = [];
  for (const ring of rings) {
    const faces = ring.faceIds.flatMap((id) => faceOf.get(id) ?? []);
    const stock = Math.max(
      0,
      ...faces.map((f) =>
        f.state === 'allowance'
          ? (f.allowance_mm?.max ?? 0)
          : f.state === 'cut_from_solid'
            ? (f.stock_mm ?? 0)
            : 0,
      ),
    );
    if (stock > tolerance) radialStockMm[ring.id] = r3(stock);
    else if (!faces.some((f) => f.state === 'as_supplied')) notReadRingIds.push(ring.id);
  }
  const boreStockMm = blankBoreStock(blank, holes);
  const carriesEveryBore =
    holes.length > 0 && holes.every((hole) => hole.key in boreStockMm);
  return {
    radialStockMm,
    notReadRingIds,
    endStockMm: endStock(boxOf(c.target_bbox), boxOf(c.source_bbox), rings, tolerance),
    source: NEAR_NET_SIZE_SOURCE,
    ...(Object.keys(boreStockMm).length > 0 ? { boreStockMm } : {}),
    ...(carriesEveryBore
      ? { throughBoreStockMm: Math.max(...Object.values(boreStockMm)) }
      : {}),
  };
}

function endStock(
  part: Box | null,
  piece: Box | null,
  rings: readonly TurnedRing[],
  tolerance: number,
): [number, number] | null {
  if (!part || !piece || rings.length === 0) return null;
  const axis = turningAxisOf(part, Math.max(...rings.map((ring) => ring.diameterMm)));
  if (axis == null) return null;
  const past = (mm: number) => (mm > tolerance ? r3(mm) : 0);
  return [past(part.lo[axis] - piece.lo[axis]), past(piece.hi[axis] - part.hi[axis])];
}

export function nearNetBlankResult(
  blank: NearNetBlank,
  rings: readonly TurnedRing[] = [],
  holes: readonly PartHole[] = [],
): BlankResult {
  const { source_volume_mm3: blankMm3, target_volume_mm3: partMm3 } = blank.comparison;
  return {
    form: 'near_net_blank',
    sizeLabel: blank.fileName ? `near-net blank (${blank.fileName})` : 'near-net blank',
    billetVolMm3: blankMm3,
    utilizationPct: Math.round((partMm3 / blankMm3) * 1000) / 10,
    sizeSource: NEAR_NET_SIZE_SOURCE,
    turningStock: blankTurningStock(blank, rings, holes),
  };
}

export function nearNetSummary(
  blank: NearNetBlank,
  priceBasis: string,
): NearNetBlankSummary {
  const c = blank.comparison;
  const count = (state: string) => c.faces.filter((f) => f.state === state).length;
  return {
    fileName: blank.fileName,
    blankVolumeMm3: c.source_volume_mm3,
    partVolumeMm3: c.target_volume_mm3,
    removedVolumeMm3: c.removed_volume_mm3,
    faces: {
      asSupplied: count('as_supplied'),
      allowance: count('allowance'),
      cutFromSolid: count('cut_from_solid'),
      notRead: count('not_read'),
    },
    allowanceMm: c.allowance_mm ?? null,
    priceBasis,
  };
}

const mm = (value: number) => (Math.round(value * 100) / 100).toString();
const cm3 = (mm3: number) => (Math.round(mm3 / 10) / 100).toString();

export function withNearNetBlank<T extends CostSummaryDto>(
  cost: T,
  blank: NearNetBlank,
  priceBasis: string,
): T {
  const summary = nearNetSummary(blank, priceBasis);
  const a = summary.allowanceMm;
  const notes = [
    `Machined from its near-net blank${summary.fileName ? ` (${summary.fileName})` : ''}: ${cm3(summary.removedVolumeMm3)} cm³ is machined off a blank of ${cm3(summary.blankVolumeMm3)} cm³.`,
    summary.faces.asSupplied > 0
      ? `${summary.faces.asSupplied} face(s) are left as the blank made them and are not machined.`
      : null,
    a
      ? `Stock on the machined faces: ${mm(a.min)} to ${mm(a.max)} mm${a.mean != null ? ` (mean ${mm(a.mean)} mm)` : ''}, on ${summary.faces.allowance} face(s).`
      : null,
    summary.faces.cutFromSolid > 0
      ? `${summary.faces.cutFromSolid} face(s) bound features cut from solid metal (the blank does not have them).`
      : null,
    summary.faces.notRead > 0
      ? `${summary.faces.notRead} face(s) could not be read against the blank and are planned as machined.`
      : null,
    priceBasis,
  ].filter((note): note is string => note !== null);
  return {
    ...cost,
    nearNetBlank: summary,
    warnings: [
      ...cost.warnings,
      ...notes.filter((note) => !cost.warnings.includes(note)),
    ],
  };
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
  blank: NearNetBlankSummary | null;
}

type Quoted = Pick<
  CostSummaryDto,
  | 'materialCost'
  | 'totalProcessCost'
  | 'totalCost'
  | 'grossWeightKg'
  | 'cycleTimes'
  | 'setupCount'
  | 'blankSpec'
  | 'nearNetBlank'
  | 'currency'
  | 'currencySymbol'
>;

const money = (v: number) => Math.round(v * 100) / 100;
const kilos = (v: number) => Math.round(v * 1000) / 1000;
const minutes = (v: number) => Math.round(v * 10) / 10;

function startingPiece(quote: Quoted): StartingPieceQuote {
  const piece = quote.blankSpec ?? null;
  const boughtKg =
    piece && piece.grossWeightKg > 0
      ? piece.grossWeightKg
      : quote.grossWeightKg > 0
        ? quote.grossWeightKg
        : null;
  return {
    startsFrom: piece?.sizeLabel ?? null,
    boughtKg,
    materialCost: money(quote.materialCost),
    removedKg: piece && piece.grossWeightKg > 0 ? piece.wasteKg : null,
    processCost: money(quote.totalProcessCost),
    cycleTimeMin: minutes(quote.cycleTimes.totalMin),
    setups: quote.setupCount ?? null,
    totalCost: money(quote.totalCost),
  };
}

export function blankCostComparisonOf(
  withBlank: Quoted,
  fromStockQuote: Quoted,
): BlankCostComparison {
  const fromStock = startingPiece(fromStockQuote);
  const currency = {
    currency: fromStockQuote.currency ?? null,
    currencySymbol: fromStockQuote.currencySymbol ?? null,
  };
  if (!withBlank.nearNetBlank)
    return { ...currency, fromBlank: null, fromStock, saving: null, blank: null };
  const fromBlank = startingPiece(withBlank);
  return {
    ...currency,
    fromBlank,
    fromStock,
    blank: withBlank.nearNetBlank,
    saving: {
      totalCost: money(fromStock.totalCost - fromBlank.totalCost),
      materialCost: money(fromStock.materialCost - fromBlank.materialCost),
      processCost: money(fromStock.processCost - fromBlank.processCost),
      cycleTimeMin: minutes(fromStock.cycleTimeMin - fromBlank.cycleTimeMin),
      removedKg:
        fromStock.removedKg != null && fromBlank.removedKg != null
          ? kilos(fromStock.removedKg - fromBlank.removedKg)
          : null,
    },
  };
}
