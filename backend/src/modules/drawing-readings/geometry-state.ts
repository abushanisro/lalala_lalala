import type { DrawingShape } from './drawing-reading';

export const GEOMETRY_STATES = ['native', 'drawing_only', 'none'] as const;
export type GeometryStateName = (typeof GEOMETRY_STATES)[number];

export interface GeometryState {
  state: GeometryStateName;
  says: string;
}

interface Part {
  file2dPath?: string | null;
  file3dPath?: string | null;
  fileStepPath?: string | null;
  fileBoardPath?: string | null;
}

export function geometryStateOf(part: Part): GeometryState {
  if (part.fileStepPath ?? part.file3dPath)
    return { state: 'native', says: "The customer's own CAD model." };
  if (part.fileBoardPath)
    return { state: 'native', says: "The customer's own board files." };
  return part.file2dPath
    ? { state: 'drawing_only', says: 'No 3D model: read and costed from the drawing.' }
    : { state: 'none', says: 'No 3D model and no drawing.' };
}

export interface ModelAgainstDrawing {
  agrees: boolean;
  drawingMm: [number, number, number];
  modelMm: [number, number, number];
  says: string;
}

export const SAME_PART_SIZE_ALLOWANCE = 0.1;

export function anotherPartBySize(
  drawingMm: readonly [number, number, number],
  modelMm: readonly [number, number, number],
): boolean {
  const out = drawingMm.map(
    (stated, i) => Math.abs(modelMm[i]! - stated) > SAME_PART_SIZE_ALLOWANCE * stated,
  );
  return out[2]! || out.filter(Boolean).length >= 2;
}

export interface PartGeometry extends GeometryState {
  modelAgainstDrawing: ModelAgainstDrawing | null;
}

interface SizedPart extends Part {
  maxLength?: number | null;
  maxWidth?: number | null;
  maxHeight?: number | null;
  drawingIntelligence?: Record<string, unknown> | null;
}

const size = (values: readonly unknown[]): [number, number, number] | null => {
  const numbers = values.map(Number);
  return numbers.length === 3 && numbers.every((n) => Number.isFinite(n) && n > 0)
    ? (numbers.sort((a, b) => a - b) as [number, number, number])
    : null;
};

export function statedSizeMm(
  shape: DrawingShape | null | undefined,
  drawingIntelligence: Record<string, unknown> | null | undefined,
): [number, number, number] | null {
  if (shape?.kind === 'block')
    return size([shape.lengthMm, shape.widthMm, shape.heightMm]);
  if (shape?.kind === 'turned') {
    const diameter = Math.max(0, ...shape.segments.map((s) => Number(s.diameterMm) || 0));
    return size([
      diameter,
      diameter,
      shape.segments.reduce((sum, s) => sum + (Number(s.lengthMm) || 0), 0),
    ]);
  }
  if (shape?.kind === 'sheet') return null;
  const stated = (drawingIntelligence?.['dimensions_mm'] ?? null) as {
    L?: unknown;
    W?: unknown;
    H?: unknown;
  } | null;
  return stated ? size([stated.L, stated.W, stated.H]) : null;
}

export function modelAgainstDrawing(
  part: SizedPart,
  shape?: DrawingShape | null,
): ModelAgainstDrawing | null {
  if (!(part.fileStepPath ?? part.file3dPath) || !part.file2dPath) return null;
  const drawingMm = statedSizeMm(shape, part.drawingIntelligence);
  const modelMm = size([part.maxLength, part.maxWidth, part.maxHeight]);
  if (!drawingMm || !modelMm) return null;
  const agrees = !anotherPartBySize(drawingMm, modelMm);
  const mm = (values: readonly number[]) => `${values.join(' × ')} mm`;
  return {
    agrees,
    drawingMm,
    modelMm,
    says: agrees
      ? `The 3D model (${mm(modelMm)}) is the size of the part the drawing states (${mm(drawingMm)}).`
      : `The 3D model is ${mm(modelMm)} and the drawing states ${mm(drawingMm)}: the model is not this drawing's part.`,
  };
}
