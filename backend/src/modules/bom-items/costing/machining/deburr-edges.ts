// The edges of a machined part that carry a burr, as its analysis measures them (cad-engine shared/edge_length.py burr_edges), and
// how much of them a deburring line travels. Pure: no database, no I/O.
//
// A burr forms where a cutter leaves the material: at an outside edge (a hole's rim among them). An inside corner (a pocket's floor
// against its wall) carries none. Nor does a blunt edge: the reference's own value says from what angle (variables
// deburrEdgeAngleCutOff, "edge wall angle at which burrs do not typically occur").

/** A part's sharp edges by kind (machining_features.edges of an analysis from mf_v7 on). */
export interface BurrEdges {
  /** Outside edges, mm, by the angle their faces meet at: each key the top of a band in degrees ("90": above 60 and up to 90), and "unknown". */
  outsideByAngleMm: Readonly<Record<string, number>>;
  /** Inside corners, mm: not deburred. */
  insideCornerMm: number;
}

const length = (v: unknown): number => (typeof v === 'number' && Number.isFinite(v) && v > 0 ? v : 0);

/** The burr edges an analysis states, or null for one made before they were measured apart (its sharp edge length is every crease). */
export function burrEdgesOf(edges: unknown): BurrEdges | null {
  const e = edges as { outside_edge_length_by_angle_mm?: unknown; inside_corner_length_mm?: unknown } | null | undefined;
  const bands = e?.outside_edge_length_by_angle_mm;
  if (!bands || typeof bands !== 'object' || Array.isArray(bands)) return null;
  return {
    outsideByAngleMm: Object.fromEntries(Object.entries(bands as Record<string, unknown>).map(([k, v]) => [k, length(v)])),
    insideCornerMm: length(e.inside_corner_length_mm),
  };
}

/** The burr edges of a part's stored analysis (its feature graph), or null where it states none. */
export function burrEdgesOfGraph(featureGraph: unknown): BurrEdges | null {
  return burrEdgesOf((featureGraph as { machining_features?: { edges?: unknown } | null } | null | undefined)?.machining_features?.edges);
}

export interface BurrEdgeLength {
  /** What is deburred, mm: the outside edges up to the cut-off angle, and those whose angle was not measured. */
  deburredMm: number;
  /** Outside edges blunter than the cut-off, mm: no burr. */
  bluntMm: number;
  /** Inside corners, mm: no burr. */
  insideMm: number;
}

/**
 * The length a deburring line travels. `cutOffDeg`: the angle from which an edge carries no burr; a band is taken whole, so one that
 * reaches above the cut-off is left out. Null: no cut-off on file, and every outside edge is deburred.
 */
export function burrEdgeLength(edges: BurrEdges, cutOffDeg: number | null): BurrEdgeLength {
  let deburredMm = 0;
  let bluntMm = 0;
  for (const [band, mm] of Object.entries(edges.outsideByAngleMm)) {
    const top = Number(band);
    if (cutOffDeg != null && Number.isFinite(top) && top > cutOffDeg) bluntMm += mm;
    else deburredMm += mm;
  }
  return { deburredMm, bluntMm, insideMm: edges.insideCornerMm };
}
