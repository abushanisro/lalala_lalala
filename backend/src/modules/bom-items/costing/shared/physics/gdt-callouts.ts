type GdtCalloutSource = 'step_pmi' | 'drawing';

export interface GdtCallout {
  type: string;
  toleranceMm: number;
  datum: string;
  confidence: number | null;
  source: GdtCalloutSource;
  faceIds: string[];
}

interface RawCallout {
  type?: unknown;
  tolerance?: unknown;
  datum?: unknown;
  confidence?: unknown;
  face_ids?: unknown;
}

function toCallout(c: RawCallout, source: GdtCalloutSource): GdtCallout | null {
  const type = typeof c?.type === 'string' ? c.type.trim().toLowerCase() : '';
  const tolerance = Number(c?.tolerance);
  if (!type || !Number.isFinite(tolerance) || tolerance <= 0) return null;
  const faceIds =
    source === 'step_pmi' && Array.isArray(c.face_ids)
      ? c.face_ids.filter((f): f is string => typeof f === 'string')
      : [];
  return {
    type,
    toleranceMm: tolerance,
    datum: typeof c.datum === 'string' ? c.datum : '',
    confidence: typeof c.confidence === 'number' ? c.confidence : null,
    source,
    faceIds,
  };
}

export function resolveGdtCallouts(
  featureGraph: unknown,
  drawingIntelligence: unknown,
): GdtCallout[] {
  const pmi = (
    featureGraph as { pmi?: { status?: string; gdt_callouts?: RawCallout[] } } | null
  )?.pmi;
  if (pmi?.status === 'read' && Array.isArray(pmi.gdt_callouts)) {
    const fromModel = pmi.gdt_callouts
      .map((c) => toCallout(c, 'step_pmi'))
      .filter((c): c is GdtCallout => c !== null);
    if (fromModel.length > 0) return fromModel;
  }
  const drawing = (drawingIntelligence as { gdt_callouts?: RawCallout[] } | null)
    ?.gdt_callouts;
  return Array.isArray(drawing)
    ? drawing
        .map((c) => toCallout(c, 'drawing'))
        .filter((c): c is GdtCallout => c !== null)
    : [];
}

export function drawingGdtCallouts(drawingIntelligence: unknown): GdtCallout[] {
  const drawing = (drawingIntelligence as { gdt_callouts?: RawCallout[] } | null)
    ?.gdt_callouts;
  return Array.isArray(drawing)
    ? drawing
        .map((c) => toCallout(c, 'drawing'))
        .filter((c): c is GdtCallout => c !== null)
    : [];
}
