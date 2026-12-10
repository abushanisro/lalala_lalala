/**
 * A machined part that arrives as a near-net blank (a forging or a casting with its own CAD model), as the machining engines take it.
 *
 * The blank's model is kept with the part and compared with the part's own by the CAD engine (services/blank-model.service.ts,
 * cad-engine/near_net/compare.py). From that comparison, and nothing else:
 *   - the piece the machine starts from is the blank itself: its volume is the blank model's, so the metal removed is the blank's
 *     volume less the part's, exactly, and the material bought is the blank's weight;
 *   - a face the blank already made (`as_supplied`) is not machined: the features lying on such faces are left out of the plan, by
 *     the same rule that leaves out a face lying on a bar's own surface;
 *   - what is cut from solid metal (a hole or pocket the blank does not have) and what carries stock is planned by the part's own
 *     features, as for any machined part;
 *   - a lathe turns each of the part's diameters down from the blank's own surface over it, and faces the ends the blank leaves
 *     stock on (blankTurningStock): no bar is asked for.
 * A comparison that is not aligned (the two models are not in one frame) gives no blank: the part is then costed from stock, and the
 * comparison itself tells the person why.
 */
import type { CostSummaryDto } from '../../dto/cost-breakdown.dto';
import type { BlankComparison } from '../../services/blank-model.service';
import type { MachiningCostInput } from '../machining/process/cost-machining-engine';
import type { BlankTurningStock, TurnedRing } from '../machining/process/turned-diameters';

type BlankResult = NonNullable<MachiningCostInput['blankResult']>;

/** What the costing shows of the blank a part is machined from. */
export interface NearNetBlankSummary {
  fileName: string | null;
  /** The blank's and the part's volume, and the metal machined off (mm³). */
  blankVolumeMm3: number;
  partVolumeMm3: number;
  removedVolumeMm3: number;
  /** Faces of the part by what the blank leaves there. */
  faces: { asSupplied: number; allowance: number; cutFromSolid: number; notRead: number };
  /** The least, mean and greatest stock on the faces that carry some (mm); null when none does. */
  allowanceMm: { min: number; mean: number | null; max: number } | null;
  /** How the blank's material is priced, said in words: a forging's own price is not on file. */
  priceBasis: string;
}

export interface NearNetBlank {
  comparison: BlankComparison & { removed_volume_mm3: number; faces: NonNullable<BlankComparison['faces']> };
  fileName: string | null;
  /** The part's faces the blank already made (the numbering of the part's own analysis). */
  asSuppliedFaceIds: number[];
}

/** The part's blank, when it has one whose comparison with the part is usable; null otherwise (the part is then costed from stock). */
export function nearNetBlankOf(item: { blankComparison?: BlankComparison | null; blankModelName?: string | null }): NearNetBlank | null {
  const c = item.blankComparison;
  if (!c?.aligned || !Array.isArray(c.faces) || typeof c.removed_volume_mm3 !== 'number') return null;
  if (!(c.source_volume_mm3 > 0) || !(c.target_volume_mm3 > 0) || c.source_volume_mm3 < c.target_volume_mm3) return null;
  return {
    comparison: c as NearNetBlank['comparison'],
    fileName: item.blankModelName ?? null,
    asSuppliedFaceIds: c.faces.filter((f) => f.state === 'as_supplied').map((f) => f.face_id),
  };
}

/** Where a figure of the blank comes from, as the quote says it. */
export const NEAR_NET_SIZE_SOURCE = "The part's blank model, compared with the part's own model";

const r3 = (v: number) => Math.round(v * 1000) / 1000;

type Axis = 0 | 1 | 2;
/** A model's box as its low and high corner. */
interface Box { lo: [number, number, number]; hi: [number, number, number] }

/** The comparison's box ([xmin, ymin, zmin, xmax, ymax, zmax]) as two corners; null when it is not six numbers. */
function boxOf(values: readonly number[] | undefined): Box | null {
  if (values?.length !== 6 || !values.every((v) => Number.isFinite(v))) return null;
  const [x0 = 0, y0 = 0, z0 = 0, x1 = 0, y1 = 0, z1 = 0] = values;
  return { lo: [x0, y0, z0], hi: [x1, y1, z1] };
}

const CROSS: Record<Axis, [Axis, Axis]> = { 0: [1, 2], 1: [0, 2], 2: [0, 1] };

/**
 * The part's turning axis as one of the model's own axes, from the part's box: the one axis whose two cross extents are equal, and
 * equal to the largest turned diameter. Null when no axis or more than one fits (a part turned about a skew line, or one as long as it
 * is wide): nothing is then said about its ends.
 */
function turningAxisOf(box: Box, largestDiameterMm: number): Axis | null {
  const extent = (axis: Axis) => box.hi[axis] - box.lo[axis];
  const near = (a: number, b: number) => Math.abs(a - b) <= 0.01 * Math.max(a, b);
  let found: Axis | null = null;
  let fits = 0;
  for (const axis of [0, 1, 2] as const) {
    const [a, b] = CROSS[axis];
    if (near(extent(a), extent(b)) && near(extent(a), largestDiameterMm)) { found = axis; fits += 1; }
  }
  return fits === 1 ? found : null;
}

/**
 * What the blank leaves for a lathe, from the comparison: over each of the part's turned diameters (Rings) the greatest stock in front
 * of that diameter's faces, and on the part's two ends the blank's extent past the part's along the turning axis.
 *   - the greatest, not the mean: a forging's draft leaves more at one end of a diameter, and the cut starts where the stock is deepest;
 *   - a Ring whose faces the blank already made is left out (it is not turned);
 *   - a Ring none of whose faces was read is named, never guessed.
 */
/**
 * A bore of the part on its turning axis, with its diameter and the faces of its wall and bottom: what the blank is asked about (`key` is
 * `featureId#occurrenceIndex`). Only such a bore is asked: a forging is pierced or rolled about its axis, and a lathe bores about it.
 */
export interface PartHole { key: string; diameterMm: number; faceIds: readonly number[] }

/**
 * The holes the blank already carries, each with the greatest stock it leaves on the hole's wall. A forging is pierced or forged with its
 * bore undersize; drilling that bore from solid would cost metal that is not there. A hole is the blank's when every face of it that was
 * read carries an allowance or was already made: one face that bounds a cut the blank does not have (the blank is solid there) makes it a
 * hole to drill, and so does a hole none of whose faces was read.
 *
 * The stock on the wall of a bore the blank carries is less than the bore's radius: with as much or more, the blank has no opening there
 * to bore from (what was read as stock is the blank's skin beyond a hole it does not have), and the hole is drilled.
 */
export function blankBoreStock(blank: NearNetBlank, holes: readonly PartHole[]): Record<string, number> {
  const c = blank.comparison;
  const faceOf = new Map(c.faces.map((f) => [f.face_id, f]));
  const tolerance = c.face_tolerance_mm ?? 0;
  const out: Record<string, number> = {};
  for (const hole of holes) {
    const faces = hole.faceIds.flatMap((id) => faceOf.get(id) ?? []);
    const read = faces.filter((f) => f.state === 'allowance' || f.state === 'as_supplied');
    if (read.length === 0 || faces.some((f) => f.state === 'cut_from_solid')) continue;
    const stock = Math.max(0, ...read.map((f) => (f.state === 'allowance' ? f.allowance_mm?.max ?? 0 : 0)));
    if (!(hole.diameterMm > 0) || 2 * stock >= hole.diameterMm - tolerance) continue;
    out[hole.key] = stock > tolerance ? r3(stock) : 0;
  }
  return out;
}

export function blankTurningStock(blank: NearNetBlank, rings: readonly TurnedRing[], holes: readonly PartHole[] = []): BlankTurningStock {
  const c = blank.comparison;
  const faceOf = new Map(c.faces.map((f) => [f.face_id, f]));
  const tolerance = c.face_tolerance_mm ?? 0;
  const radialStockMm: Record<string, number> = {};
  const notReadRingIds: string[] = [];
  for (const ring of rings) {
    const faces = ring.faceIds.flatMap((id) => faceOf.get(id) ?? []);
    const stock = Math.max(0, ...faces.map((f) => (f.state === 'allowance' ? f.allowance_mm?.max ?? 0 : f.state === 'cut_from_solid' ? f.stock_mm ?? 0 : 0)));
    if (stock > tolerance) radialStockMm[ring.id] = r3(stock);
    else if (!faces.some((f) => f.state === 'as_supplied')) notReadRingIds.push(ring.id);
  }
  const boreStockMm = blankBoreStock(blank, holes);
  // The blank is open along the axis where the part is when it carries every one of the part's bores there.
  const carriesEveryBore = holes.length > 0 && holes.every((hole) => hole.key in boreStockMm);
  return {
    radialStockMm, notReadRingIds, endStockMm: endStock(boxOf(c.target_bbox), boxOf(c.source_bbox), rings, tolerance), source: NEAR_NET_SIZE_SOURCE,
    ...(Object.keys(boreStockMm).length > 0 ? { boreStockMm } : {}),
    ...(carriesEveryBore ? { throughBoreStockMm: Math.max(...Object.values(boreStockMm)) } : {}),
  };
}

/** How far the blank runs past the part at each end of the turning axis (mm); an end within the reading tolerance carries none. */
function endStock(part: Box | null, piece: Box | null, rings: readonly TurnedRing[], tolerance: number): [number, number] | null {
  if (!part || !piece || rings.length === 0) return null;
  const axis = turningAxisOf(part, Math.max(...rings.map((ring) => ring.diameterMm)));
  if (axis == null) return null;
  const past = (mm: number) => (mm > tolerance ? r3(mm) : 0);
  return [past(part.lo[axis] - piece.lo[axis]), past(piece.hi[axis] - part.hi[axis])];
}

/**
 * The piece the machine starts from: the blank itself. It is not a bar: a lathe turns the part's diameters (`rings`) down from the
 * blank's own surface, by the stock the blank leaves over each.
 */
export function nearNetBlankResult(blank: NearNetBlank, rings: readonly TurnedRing[] = [], holes: readonly PartHole[] = []): BlankResult {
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

/** The blank as the quote shows it. */
export function nearNetSummary(blank: NearNetBlank, priceBasis: string): NearNetBlankSummary {
  const c = blank.comparison;
  const count = (state: string) => c.faces.filter((f) => f.state === state).length;
  return {
    fileName: blank.fileName,
    blankVolumeMm3: c.source_volume_mm3,
    partVolumeMm3: c.target_volume_mm3,
    removedVolumeMm3: c.removed_volume_mm3,
    faces: { asSupplied: count('as_supplied'), allowance: count('allowance'), cutFromSolid: count('cut_from_solid'), notRead: count('not_read') },
    allowanceMm: c.allowance_mm ?? null,
    priceBasis,
  };
}

const mm = (value: number) => (Math.round(value * 100) / 100).toString();
const cm3 = (mm3: number) => (Math.round(mm3 / 10) / 100).toString();

/** A route's quote with the blank said on it: what it is machined from, how much comes off, and what the blank leaves untouched. */
export function withNearNetBlank<T extends CostSummaryDto>(cost: T, blank: NearNetBlank, priceBasis: string): T {
  const summary = nearNetSummary(blank, priceBasis);
  const a = summary.allowanceMm;
  const notes = [
    `Machined from its near-net blank${summary.fileName ? ` (${summary.fileName})` : ''}: ${cm3(summary.removedVolumeMm3)} cm³ is machined off a blank of ${cm3(summary.blankVolumeMm3)} cm³.`,
    summary.faces.asSupplied > 0 ? `${summary.faces.asSupplied} face(s) are left as the blank made them and are not machined.` : null,
    a ? `Stock on the machined faces: ${mm(a.min)} to ${mm(a.max)} mm${a.mean != null ? ` (mean ${mm(a.mean)} mm)` : ''}, on ${summary.faces.allowance} face(s).` : null,
    summary.faces.cutFromSolid > 0 ? `${summary.faces.cutFromSolid} face(s) bound features cut from solid metal (the blank does not have them).` : null,
    summary.faces.notRead > 0 ? `${summary.faces.notRead} face(s) could not be read against the blank and are planned as machined.` : null,
    priceBasis,
  ].filter((note): note is string => note !== null);
  return { ...cost, nearNetBlank: summary, warnings: [...cost.warnings, ...notes.filter((note) => !cost.warnings.includes(note))] };
}

/** One way of making the part, as the comparison shows it: the piece it starts from and what the quote comes to. */
export interface StartingPieceQuote {
  /** The piece the machine starts from, in words (the stock's size, or the blank's file). */
  startsFrom: string | null;
  /** The metal bought for one part (kg) and its cost. */
  boughtKg: number | null;
  materialCost: number;
  /** The metal machined off one part (kg): what is bought less the finished part. */
  removedKg: number | null;
  /** The machining and everything after it: its cost, and the minutes one part takes on the machines. */
  processCost: number;
  cycleTimeMin: number;
  setups: number | null;
  totalCost: number;
}

/** The same part machined from its near-net blank and from stock. `saving` is from-stock less from-blank: positive where the blank is better. */
export interface BlankCostComparison {
  /** The currency every money figure here is in: the quote's own (the factory's). */
  currency: string | null;
  currencySymbol: string | null;
  fromBlank: StartingPieceQuote | null;
  fromStock: StartingPieceQuote;
  saving: { totalCost: number; materialCost: number; processCost: number; cycleTimeMin: number; removedKg: number | null } | null;
  /** What the blank leaves on the part (faces left as forged, stock on the others); null when the part has no usable blank. */
  blank: NearNetBlankSummary | null;
}

type Quoted = Pick<CostSummaryDto, 'materialCost' | 'totalProcessCost' | 'totalCost' | 'grossWeightKg' | 'cycleTimes' | 'setupCount' | 'blankSpec' | 'nearNetBlank' | 'currency' | 'currencySymbol'>;

const money = (v: number) => Math.round(v * 100) / 100;
const kilos = (v: number) => Math.round(v * 1000) / 1000;
const minutes = (v: number) => Math.round(v * 10) / 10;

function startingPiece(quote: Quoted): StartingPieceQuote {
  const piece = quote.blankSpec ?? null;
  // The weights are the quote's own (its Blank Stock figures); they are zero, not a guess, when the material has no density on file.
  const boughtKg = piece && piece.grossWeightKg > 0 ? piece.grossWeightKg : quote.grossWeightKg > 0 ? quote.grossWeightKg : null;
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

/**
 * The two quotes of one part put side by side. `withBlank` is the part's own quote: it is the "from blank" side only when it was made
 * from one. Each side is rounded as it is shown, and the saving is the difference of the shown figures, so the table adds up.
 */
export function blankCostComparisonOf(withBlank: Quoted, fromStockQuote: Quoted): BlankCostComparison {
  const fromStock = startingPiece(fromStockQuote);
  const currency = { currency: fromStockQuote.currency ?? null, currencySymbol: fromStockQuote.currencySymbol ?? null };
  if (!withBlank.nearNetBlank) return { ...currency, fromBlank: null, fromStock, saving: null, blank: null };
  const fromBlank = startingPiece(withBlank);
  return {
    ...currency, fromBlank, fromStock, blank: withBlank.nearNetBlank,
    saving: {
      totalCost: money(fromStock.totalCost - fromBlank.totalCost),
      materialCost: money(fromStock.materialCost - fromBlank.materialCost),
      processCost: money(fromStock.processCost - fromBlank.processCost),
      cycleTimeMin: minutes(fromStock.cycleTimeMin - fromBlank.cycleTimeMin),
      removedKg: fromStock.removedKg != null && fromBlank.removedKg != null ? kilos(fromStock.removedKg - fromBlank.removedKg) : null,
    },
  };
}

