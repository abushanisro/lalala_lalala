// The diameters a lathe turns on a part, and which of them a given bar needs turned. Pure.
//
// The cad-engine recognises each turned outer diameter of a part as a Ring (machining_features, Ring:outer_diameter) with its own
// diameter, its length along the turning axis and its faces. A lathe turns each of them down from the bar: on a Ø16 bar, a Ø12 step of a
// part whose largest diameter is Ø14 has 2 mm of radial stock to remove, not the Ø14's 1 mm. A Ring at the bar's own diameter is the
// bar's surface: it is left as supplied. A part with no Ring features (an analysis made before they were recognised) is turned as one
// cylinder, its fallback diameter over its length.

/** One turned outer diameter of the part: a cad-engine Ring:outer_diameter feature. */
export interface TurnedRing {
  /** The feature's id in the analysis (od_0, od_1, ...). */
  id: string;
  diameterMm: number;
  /** Its length along the turning axis; 0 when the analysis has none. */
  lengthMm: number;
  /** Its CAD faces (face_map ids), lit on the model for the lines that turn it. */
  faceIds: number[];
}

/** The part as a lathe sees it: its largest turned diameter over its length (each with where it was read), and its Rings when recognised. */
export interface TurnedPart {
  diameterMm: number;
  lengthMm: number;
  diameterSource: string;
  lengthSource: string;
  rings?: readonly TurnedRing[] | null;
}

/** A cylinder the lathe turns down from the bar: one Ring, or the part's one fallback cylinder (`ring` null) when it has no Ring features. */
export interface TurnedCylinder {
  /** Names the cylinder on its line ("Ring Ø12 x 18.33 mm"); no two cylinders of a part share one. */
  label: string;
  diameterMm: number;
  lengthMm: number;
  diameterSource: string;
  lengthSource: string;
  ring: TurnedRing | null;
  /**
   * The diameter it is turned down from when that is not a bar's: the blank's own surface over it (a near-net blank), with the stock
   * on the radius that makes it. Absent: turned from the bar.
   */
  fromBlank?: { diameterMm: number; radialStockMm: number };
}

/**
 * What a near-net blank leaves for a lathe (costing/near-net), read from the comparison of the blank's model with the part's own: the
 * stock over each turned diameter and on the part's two ends. A lathe turns each diameter down from the blank's surface over it.
 */
export interface BlankTurningStock {
  /** The greatest stock on the radius (mm) the blank leaves over each turned diameter, by Ring id. A Ring the blank already made is absent. */
  radialStockMm: Readonly<Record<string, number>>;
  /** The Rings whose stock could not be read from the blank's model. */
  notReadRingIds: readonly string[];
  /** The stock on the part's two ends along the turning axis (mm); null when the turning axis is not one of the model's own axes. */
  endStockMm: readonly [number, number] | null;
  /**
   * The holes the blank already carries, by hole instance (`featureId#occurrenceIndex`): the greatest stock on the radius (mm) the blank
   * leaves on the hole's wall. Such a hole is not drilled from solid: it is bored from the blank's own bore, and one the blank made to
   * size (0) is not machined. A hole the blank is solid at is absent: it is drilled as from any stock.
   */
  boreStockMm?: Readonly<Record<string, number>>;
  /**
   * Set when the blank carries every bore the part has on its turning axis: the greatest stock on the radius (mm) it leaves on their
   * walls. The blank is then open where the part is, and an end of it is faced as far as its own bore (the part's through bore less
   * this stock on each side), not to the centre. Absent when the part has no bore on its axis or the blank is solid at one of them.
   */
  throughBoreStockMm?: number;
  /** Where these come from, for a calculation's source text. */
  source: string;
}

const RING_DIAMETER_SOURCE = 'CAD: turned outer diameter (Ring feature)';
const RING_LENGTH_SOURCE = 'CAD: length of that turned diameter along the turning axis (Ring feature)';

const r2 = (n: number) => Math.round(n * 100) / 100;
const cylinderLabel = (kind: string, diameterMm: number, lengthMm: number) => `${kind} Ø${r2(diameterMm)} x ${r2(lengthMm)} mm`;

/** A Ring as its lines name it: "Ring Ø12 x 18.33 mm". */
export const ringLabel = (ring: Pick<TurnedRing, 'diameterMm' | 'lengthMm'>) => cylinderLabel('Ring', ring.diameterMm, ring.lengthMm);

/** The part's turned outer diameters, from its analysis (feature_graph.machining_features.features), in the analysis's order. */
export function turnedRings(features: unknown): TurnedRing[] {
  return (Array.isArray(features) ? features : [])
    .filter((f) => f?.type === 'Ring' && f.variant === 'outer_diameter' && Number(f.params?.diameter_mm) > 0)
    .map((f, i) => {
      const length = Number(f.params.length_mm);
      return {
        id: typeof f.id === 'string' ? f.id : `od_${i}`,
        diameterMm: Number(f.params.diameter_mm),
        lengthMm: length > 0 ? length : 0,
        faceIds: Array.isArray(f.face_ids) ? f.face_ids.filter((id: unknown): id is number => Number.isInteger(id)) : [],
      };
    });
}

/**
 * The cylinders a lathe turns on `part` from a bar of `barDiameterMm`: every Ring smaller than the bar, each with its own diameter and
 * length; for a part with no Rings, its one fallback cylinder when the bar is larger than it. A cylinder at the bar's diameter has no
 * radial stock, so it is not turned.
 */
export function cylindersToTurn(part: TurnedPart, barDiameterMm: number): TurnedCylinder[] {
  const hasRadialStock = (diameterMm: number) => (barDiameterMm - diameterMm) / 2 > 0;
  if (!part.rings?.length) {
    return hasRadialStock(part.diameterMm)
      ? [{ label: cylinderLabel('Turned diameter', part.diameterMm, part.lengthMm), diameterMm: part.diameterMm, lengthMm: part.lengthMm, diameterSource: part.diameterSource, lengthSource: part.lengthSource, ring: null }]
      : [];
  }
  return ringCylinders(part.rings.filter((ring) => hasRadialStock(ring.diameterMm)));
}

/** Rings as the cylinders a lathe turns. Two of one size (a journal at each end) are told apart by a number, so each keeps its own steps in the line's calculation. */
function ringCylinders(rings: readonly TurnedRing[]): TurnedCylinder[] {
  const seen = new Map<string, number>();
  return rings.map((ring) => {
    const size = cylinderLabel('Ring', ring.diameterMm, ring.lengthMm);
    const nth = (seen.get(size) ?? 0) + 1;
    seen.set(size, nth);
    return { label: nth > 1 ? `${size} (${nth})` : size, diameterMm: ring.diameterMm, lengthMm: ring.lengthMm, diameterSource: RING_DIAMETER_SOURCE, lengthSource: RING_LENGTH_SOURCE, ring };
  });
}

/**
 * The cylinders a lathe turns on a part that arrives as a near-net blank: every Ring the blank leaves stock over, each turned down from
 * the blank's own surface over it (its diameter plus that stock on each side). A Ring the blank already made is left as it came. A Ring
 * whose stock was not read is not among them: the caller names that gap.
 */
export function cylindersToTurnFromBlank(part: TurnedPart, stock: BlankTurningStock): TurnedCylinder[] {
  const stockOver = (ring: TurnedRing) => stock.radialStockMm[ring.id] ?? 0;
  return ringCylinders((part.rings ?? []).filter((ring) => stockOver(ring) > 0)).map((cylinder) => {
    const radialStockMm = cylinder.ring ? stockOver(cylinder.ring) : 0;
    return { ...cylinder, fromBlank: { diameterMm: r2(cylinder.diameterMm + 2 * radialStockMm), radialStockMm } };
  });
}
