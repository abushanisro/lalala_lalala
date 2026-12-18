export interface BurrEdges {
  outsideByAngleMm: Readonly<Record<string, number>>;
  insideCornerMm: number;
}

const length = (v: unknown): number =>
  typeof v === 'number' && Number.isFinite(v) && v > 0 ? v : 0;

export function burrEdgesOf(edges: unknown): BurrEdges | null {
  const e = edges as
    | { outside_edge_length_by_angle_mm?: unknown; inside_corner_length_mm?: unknown }
    | null
    | undefined;
  const bands = e?.outside_edge_length_by_angle_mm;
  if (!bands || typeof bands !== 'object' || Array.isArray(bands)) return null;
  return {
    outsideByAngleMm: Object.fromEntries(
      Object.entries(bands as Record<string, unknown>).map(([k, v]) => [k, length(v)]),
    ),
    insideCornerMm: length(e.inside_corner_length_mm),
  };
}

export function burrEdgesOfGraph(featureGraph: unknown): BurrEdges | null {
  return burrEdgesOf(
    (
      featureGraph as
        { machining_features?: { edges?: unknown } | null } | null | undefined
    )?.machining_features?.edges,
  );
}

export interface BurrEdgeLength {
  deburredMm: number;
  bluntMm: number;
  insideMm: number;
}

export function burrEdgeLength(
  edges: BurrEdges,
  cutOffDeg: number | null,
): BurrEdgeLength {
  let deburredMm = 0;
  let bluntMm = 0;
  for (const [band, mm] of Object.entries(edges.outsideByAngleMm)) {
    const top = Number(band);
    if (cutOffDeg != null && Number.isFinite(top) && top > cutOffDeg) bluntMm += mm;
    else deburredMm += mm;
  }
  return { deburredMm, bluntMm, insideMm: edges.insideCornerMm };
}
