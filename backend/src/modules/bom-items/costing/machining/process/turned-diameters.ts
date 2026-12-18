export interface TurnedRing {
  id: string;
  diameterMm: number;
  lengthMm: number;
  faceIds: number[];
}

export interface TurnedPart {
  diameterMm: number;
  lengthMm: number;
  diameterSource: string;
  lengthSource: string;
  rings?: readonly TurnedRing[] | null;
}

export interface TurnedCylinder {
  label: string;
  diameterMm: number;
  lengthMm: number;
  diameterSource: string;
  lengthSource: string;
  ring: TurnedRing | null;
  fromBlank?: { diameterMm: number; radialStockMm: number };
}

export interface BlankTurningStock {
  radialStockMm: Readonly<Record<string, number>>;
  notReadRingIds: readonly string[];
  endStockMm: readonly [number, number] | null;
  boreStockMm?: Readonly<Record<string, number>>;
  throughBoreStockMm?: number;
  source: string;
}

const RING_DIAMETER_SOURCE = 'CAD: turned outer diameter (Ring feature)';
const RING_LENGTH_SOURCE =
  'CAD: length of that turned diameter along the turning axis (Ring feature)';

const r2 = (n: number) => Math.round(n * 100) / 100;
const cylinderLabel = (kind: string, diameterMm: number, lengthMm: number) =>
  `${kind} Ø${r2(diameterMm)} x ${r2(lengthMm)} mm`;

export const ringLabel = (ring: Pick<TurnedRing, 'diameterMm' | 'lengthMm'>) =>
  cylinderLabel('Ring', ring.diameterMm, ring.lengthMm);

export function turnedRings(features: unknown): TurnedRing[] {
  return (Array.isArray(features) ? features : [])
    .filter(
      (f) =>
        f?.type === 'Ring' &&
        f.variant === 'outer_diameter' &&
        Number(f.params?.diameter_mm) > 0,
    )
    .map((f, i) => {
      const length = Number(f.params.length_mm);
      return {
        id: typeof f.id === 'string' ? f.id : `od_${i}`,
        diameterMm: Number(f.params.diameter_mm),
        lengthMm: length > 0 ? length : 0,
        faceIds: Array.isArray(f.face_ids)
          ? f.face_ids.filter((id: unknown): id is number => Number.isInteger(id))
          : [],
      };
    });
}

export function cylindersToTurn(
  part: TurnedPart,
  barDiameterMm: number,
): TurnedCylinder[] {
  const hasRadialStock = (diameterMm: number) => (barDiameterMm - diameterMm) / 2 > 0;
  if (!part.rings?.length) {
    return hasRadialStock(part.diameterMm)
      ? [
          {
            label: cylinderLabel('Turned diameter', part.diameterMm, part.lengthMm),
            diameterMm: part.diameterMm,
            lengthMm: part.lengthMm,
            diameterSource: part.diameterSource,
            lengthSource: part.lengthSource,
            ring: null,
          },
        ]
      : [];
  }
  return ringCylinders(part.rings.filter((ring) => hasRadialStock(ring.diameterMm)));
}

function ringCylinders(rings: readonly TurnedRing[]): TurnedCylinder[] {
  const seen = new Map<string, number>();
  return rings.map((ring) => {
    const size = cylinderLabel('Ring', ring.diameterMm, ring.lengthMm);
    const nth = (seen.get(size) ?? 0) + 1;
    seen.set(size, nth);
    return {
      label: nth > 1 ? `${size} (${nth})` : size,
      diameterMm: ring.diameterMm,
      lengthMm: ring.lengthMm,
      diameterSource: RING_DIAMETER_SOURCE,
      lengthSource: RING_LENGTH_SOURCE,
      ring,
    };
  });
}

export function cylindersToTurnFromBlank(
  part: TurnedPart,
  stock: BlankTurningStock,
): TurnedCylinder[] {
  const stockOver = (ring: TurnedRing) => stock.radialStockMm[ring.id] ?? 0;
  return ringCylinders((part.rings ?? []).filter((ring) => stockOver(ring) > 0)).map(
    (cylinder) => {
      const radialStockMm = cylinder.ring ? stockOver(cylinder.ring) : 0;
      return {
        ...cylinder,
        fromBlank: {
          diameterMm: r2(cylinder.diameterMm + 2 * radialStockMm),
          radialStockMm,
        },
      };
    },
  );
}
