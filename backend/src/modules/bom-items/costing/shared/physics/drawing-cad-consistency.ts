type MismatchStatus = 'match' | 'mismatch' | 'drawing_only' | 'cad_only';
type MismatchSeverity = 'critical' | 'warning' | 'info';

export interface FactMismatch {
  fact: string;
  label: string;
  drawingValue: string;
  cadValue: string;
  status: MismatchStatus;
  severity: MismatchSeverity;
  message: string;
  v2FeatureIds?: string[];
}

function numericMatch(epsilonMm: number) {
  return (drawing: number, cad: number) => Math.abs(drawing - cad) <= epsilonMm + 1e-9;
}

function exactIntMatch(drawing: number, cad: number): boolean {
  return Math.round(drawing) === Math.round(cad);
}

function buildNumeric(args: {
  fact: string;
  label: string;
  severity: MismatchSeverity;
  drawing: number | null;
  cad: number | null;
  compare: (drawing: number, cad: number) => boolean;
  unit: string;
  v2FeatureIds?: string[];
}): FactMismatch | null {
  const { fact, label, severity, drawing, cad, compare, unit, v2FeatureIds } = args;
  const fmt = (v: number) => `${v} ${unit}`;
  if (drawing == null && cad == null) return null;
  if (drawing == null) {
    return {
      fact,
      label,
      drawingValue: 'Not set',
      cadValue: fmt(cad!),
      status: 'cad_only',
      severity: 'info',
      message: `${label}: only the 3D model has this (${fmt(cad!)}): the drawing carries no value.`,
      ...(v2FeatureIds ? { v2FeatureIds } : {}),
    };
  }
  if (cad == null) {
    return {
      fact,
      label,
      drawingValue: fmt(drawing),
      cadValue: 'Not set',
      status: 'drawing_only',
      severity: 'info',
      message: `${label}: only the drawing has this (${fmt(drawing)}): the 3D model carries no value.`,
    };
  }
  const match = compare(drawing, cad);
  return {
    fact,
    label,
    drawingValue: fmt(drawing),
    cadValue: fmt(cad),
    status: match ? 'match' : 'mismatch',
    severity,
    message: match
      ? `${label}: drawing (${fmt(drawing)}) and 3D model (${fmt(cad)}) agree.`
      : `${label}: drawing says ${fmt(drawing)}, the 3D model measures ${fmt(cad)}. These should be the same part.`,
    ...(v2FeatureIds ? { v2FeatureIds } : {}),
  };
}

export function drawingStatedBendCount(
  drawingIntelligence: Record<string, unknown> | null | undefined,
): number | null {
  const n = Math.round(Number(drawingIntelligence?.bend_count));
  return Number.isFinite(n) && n > 0 ? n : null;
}

export function drawingStatedThreadCount(
  threads: readonly unknown[] | null | undefined,
): number | null {
  const list = (threads ?? []) as ReadonlyArray<{
    count?: unknown;
    countStated?: unknown;
    extractionSource?: unknown;
  }>;
  if (list.length === 0) return null;
  const stated = list.every(
    (t) =>
      t.countStated === true ||
      (t.countStated == null &&
        (t.extractionSource !== 'drawing_text' || Number(t.count) > 1)),
  );
  return stated ? list.reduce((s, t) => s + (Number(t.count) || 1), 0) : null;
}

export interface DrawingFacts {
  bendCount: number | null;
  sheetThicknessMm: number | null;
  threadCount: number | null;
  dimensionsMm: [number, number, number] | null;
}

export interface CadFacts {
  bendCount: number | null;
  sheetThicknessMm: number | null;
  threadCount: number | null;
  dimensionsMm: [number, number, number] | null;
  bendFeatureIds?: string[];
  threadFeatureIds?: string[];
}

export function detectDrawingCadMismatches(
  drawing: DrawingFacts,
  cad: CadFacts,
): FactMismatch[] {
  const results: (FactMismatch | null)[] = [];

  results.push(
    buildNumeric({
      fact: 'bendCount',
      label: 'Bend count',
      severity: 'critical',
      drawing: drawing.bendCount,
      cad: cad.bendCount,
      compare: exactIntMatch,
      unit: 'bends',
      v2FeatureIds: cad.bendFeatureIds,
    }),
  );

  results.push(
    buildNumeric({
      fact: 'sheetThicknessMm',
      label: 'Sheet thickness',
      severity: 'warning',
      drawing: drawing.sheetThicknessMm,
      cad: cad.sheetThicknessMm,
      compare: numericMatch(0.1),
      unit: 'mm',
    }),
  );

  results.push(
    buildNumeric({
      fact: 'threadCount',
      label: 'Thread count',
      severity: 'critical',
      drawing: drawing.threadCount,
      cad: cad.threadCount,
      compare: exactIntMatch,
      unit: 'threads',
      v2FeatureIds: cad.threadFeatureIds,
    }),
  );

  const dLabel = 'Overall dimensions';
  if (drawing.dimensionsMm == null && cad.dimensionsMm == null) {
    // Nothing to compare: no row.
  } else if (drawing.dimensionsMm == null) {
    const c = [...cad.dimensionsMm!].sort((a, b) => a - b);
    results.push({
      fact: 'dimensionsMm',
      label: dLabel,
      drawingValue: 'Not set',
      cadValue: c.join(' × '),
      status: 'cad_only',
      severity: 'info',
      message: `${dLabel}: only the 3D model has this (${c.join(' × ')} mm).`,
    });
  } else if (cad.dimensionsMm == null) {
    const d = [...drawing.dimensionsMm].sort((a, b) => a - b);
    results.push({
      fact: 'dimensionsMm',
      label: dLabel,
      drawingValue: d.join(' × '),
      cadValue: 'Not set',
      status: 'drawing_only',
      severity: 'info',
      message: `${dLabel}: only the drawing has this (${d.join(' × ')} mm).`,
    });
  } else {
    const d = [...drawing.dimensionsMm].sort((a, b) => a - b);
    const c = [...cad.dimensionsMm].sort((a, b) => a - b);
    const eps = numericMatch(0.5);
    const match = d.every((v, i) => eps(v, c[i]!));
    results.push({
      fact: 'dimensionsMm',
      label: dLabel,
      drawingValue: `${d.join(' × ')} mm`,
      cadValue: `${c.join(' × ')} mm`,
      status: match ? 'match' : 'mismatch',
      severity: 'warning',
      message: match
        ? `${dLabel}: drawing (${d.join(' × ')} mm) and 3D model (${c.join(' × ')} mm) agree.`
        : `${dLabel}: drawing says ${d.join(' × ')} mm, the 3D model measures ${c.join(' × ')} mm. These should be the same part.`,
    });
  }

  return results.filter((r): r is FactMismatch => r !== null);
}
