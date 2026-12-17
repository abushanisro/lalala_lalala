/**
 * Where a part's geometry comes from, as one of three states that every consumer can repeat (decision record
 * docs/architecture/adr-drawing-to-cad-scope.md):
 *
 *   native        the customer's own CAD model (or board files)
 *   drawing_only  no 3D model: the part is read and costed from its drawing
 *   none          neither a model nor a drawing
 *
 * No solid is built from a drawing or a picture, and no shape is placed from pixels or guessed: a part with only a drawing stays a
 * drawing, and its volume and area are worked out from the sizes the drawing states (drawing-measure.ts).
 *
 * The state is not stored: it follows from the part's own files, so there is nothing to back-fill and no second copy that could
 * disagree. Pure: no database.
 */
import type { DrawingShape } from './drawing-reading';

export const GEOMETRY_STATES = ['native', 'drawing_only', 'none'] as const;
export type GeometryStateName = (typeof GEOMETRY_STATES)[number];

export interface GeometryState {
  state: GeometryStateName;
  /** One sentence a page or a cost sheet can print as it is. */
  says: string;
}

interface Part { file2dPath?: string | null; file3dPath?: string | null; fileStepPath?: string | null; fileBoardPath?: string | null }

/** The part's geometry state. */
export function geometryStateOf(part: Part): GeometryState {
  if (part.fileStepPath ?? part.file3dPath) return { state: 'native', says: "The customer's own CAD model." };
  if (part.fileBoardPath) return { state: 'native', says: "The customer's own board files." };
  return part.file2dPath
    ? { state: 'drawing_only', says: 'No 3D model: read and costed from the drawing.' }
    : { state: 'none', says: 'No 3D model and no drawing.' };
}

/**
 * Whether a part's 3D model is of the part its drawing draws, by size: the first thing to know of a part that has both, since a model
 * that is another part's is analysed and costed like any other. The sizes are the two the part already keeps: the overall size the
 * drawing states (statedSizeMm), and the box the analysis measured the model to.
 *
 * This is not the cost summary's comparison (drawing-cad-consistency.ts), which lists every size that is not the same to half a
 * millimetre. A right model is often not the same to half a millimetre: it carries the pins and inserts fitted to the part, which the
 * drawing's overall size leaves out, and a drawing's overall size is sometimes read off two views. That moves one size, or all three
 * a little. Another part's model moves them a lot (anotherPartBySize). Said of the right model, "does not match" is a false alarm
 * that sends a person to upload the same file again.
 *
 * Null when there is nothing to compare: no model, no drawing, or one of the two sizes is not known.
 */
export interface ModelAgainstDrawing {
  /** False when the model is another part's by size. True does not say the sizes are identical: the cost summary lists that. */
  agrees: boolean;
  /** Each overall size, smallest first (mm): which edge is the "length" is a convention the two need not share. */
  drawingMm: [number, number, number];
  modelMm: [number, number, number];
  says: string;
}

/**
 * How far one overall size of a model may be from the drawing's and still be the same part's: a tenth of the drawing's size. Fitted
 * hardware and a size read off two views stay inside it on a part's long sizes; a model in other units (25.4 times) or of another
 * part does not.
 */
export const SAME_PART_SIZE_ALLOWANCE = 0.1;

/**
 * True when a model's box is another part's, each size smallest first: its longest size is out of the allowance, or two of its three
 * sizes are. One short size alone may be out and the part still be the drawing's: a pin standing out of a plate doubles the plate's
 * thickness in the model's box and moves nothing else.
 */
export function anotherPartBySize(drawingMm: readonly [number, number, number], modelMm: readonly [number, number, number]): boolean {
  const out = drawingMm.map((stated, i) => Math.abs(modelMm[i]! - stated) > SAME_PART_SIZE_ALLOWANCE * stated);
  return out[2]! || out.filter(Boolean).length >= 2;
}

/** What a page asks of a part's geometry: its state, and whether its model and its drawing are the same size. */
export interface PartGeometry extends GeometryState { modelAgainstDrawing: ModelAgainstDrawing | null }

interface SizedPart extends Part {
  maxLength?: number | null; maxWidth?: number | null; maxHeight?: number | null;
  drawingIntelligence?: Record<string, unknown> | null;
}

const size = (values: readonly unknown[]): [number, number, number] | null => {
  const numbers = values.map(Number);
  return numbers.length === 3 && numbers.every(n => Number.isFinite(n) && n > 0) ? (numbers.sort((a, b) => a - b) as [number, number, number]) : null;
};

/**
 * The overall size a drawing states, smallest first (mm). From the form the drawing's reading dimensions when it has one: a block's
 * three sizes, a turned part's largest diameter (twice) and the sum of its lengths. A sheet's stated length and width may be its flat
 * blank's, which a bent model's box is not, so a sheet form gives none. Else the size the drawing's first reading kept with the part.
 */
export function statedSizeMm(shape: DrawingShape | null | undefined, drawingIntelligence: Record<string, unknown> | null | undefined): [number, number, number] | null {
  if (shape?.kind === 'block') return size([shape.lengthMm, shape.widthMm, shape.heightMm]);
  if (shape?.kind === 'turned') {
    const diameter = Math.max(0, ...shape.segments.map(s => Number(s.diameterMm) || 0));
    return size([diameter, diameter, shape.segments.reduce((sum, s) => sum + (Number(s.lengthMm) || 0), 0)]);
  }
  if (shape?.kind === 'sheet') return null;
  const stated = (drawingIntelligence?.['dimensions_mm'] ?? null) as { L?: unknown; W?: unknown; H?: unknown } | null;
  return stated ? size([stated.L, stated.W, stated.H]) : null;
}

/** `shape`: the overall form of the part's kept drawing reading, when it has one. */
export function modelAgainstDrawing(part: SizedPart, shape?: DrawingShape | null): ModelAgainstDrawing | null {
  if (!(part.fileStepPath ?? part.file3dPath) || !part.file2dPath) return null;
  const drawingMm = statedSizeMm(shape, part.drawingIntelligence);
  const modelMm = size([part.maxLength, part.maxWidth, part.maxHeight]);
  if (!drawingMm || !modelMm) return null;
  const agrees = !anotherPartBySize(drawingMm, modelMm);
  const mm = (values: readonly number[]) => `${values.join(' × ')} mm`;
  return {
    agrees, drawingMm, modelMm,
    says: agrees
      ? `The 3D model (${mm(modelMm)}) is the size of the part the drawing states (${mm(drawingMm)}).`
      : `The 3D model is ${mm(modelMm)} and the drawing states ${mm(drawingMm)}: the model is not this drawing's part.`,
  };
}
