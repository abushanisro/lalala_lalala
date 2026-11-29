/**
 * The recipe of a moulded or cast body known from a picture: what the CAD engine builds in place of a plain box (its
 * shared/part_program.py). A picture shows how the outside looks (rounded corners, a domed top, walls that lean in) and never how
 * much: so the look comes from the reading as plain words (`OuterForm`), the overall size and the wall come from what the person or
 * the drawing states, and every radius, crown and angle here is an ASSUMPTION made from the look, in proportion to the size. Each one
 * is listed with the model, so the person can see what was assumed. Nothing here is a cost.
 *
 * Pure: no model call, no engine call.
 */
import type { DrawingShape } from './drawing-reading';

export const CORNERS = ['sharp', 'rounded', 'very_rounded'] as const;
export const TOPS = ['flat', 'domed'] as const;
export const TOP_EDGES = ['sharp', 'rounded'] as const;
export const TAPERS = ['none', 'slight', 'strong'] as const;
export const OPEN_SIDES = ['bottom', 'top'] as const;
/** The reader's word for a field the picture does not show. It is read as null. */
export const NOT_SHOWN = 'cannot_tell';

/** How the outside of the body looks, as far as the picture shows it. A field the picture does not show is null. */
export interface OuterForm {
  /** The upright edges, seen from above: square, visibly rounded, or so rounded that the outline is nearer an oval. */
  corners: (typeof CORNERS)[number] | null;
  top: (typeof TOPS)[number] | null;
  /** The edge around the top. */
  topEdge: (typeof TOP_EDGES)[number] | null;
  /** Whether the walls lean in toward the top. */
  taper: (typeof TAPERS)[number] | null;
  /** The side a hollow part is open on: the bottom of a cover or a cap, the top of a tray or a housing. */
  open: (typeof OPEN_SIDES)[number] | null;
}

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
const oneOf = <T extends string>(allowed: readonly T[], v: unknown): T | null => (allowed as readonly unknown[]).includes(v) ? (v as T) : null;

/** The outer form as given, each field one of its words or null. Null when it says nothing a plain box does not. */
export function outerFormFrom(raw: unknown): OuterForm | null {
  if (!isRecord(raw)) return null;
  const form: OuterForm = {
    corners: oneOf(CORNERS, raw.corners), top: oneOf(TOPS, raw.top), topEdge: oneOf(TOP_EDGES, raw.topEdge), taper: oneOf(TAPERS, raw.taper), open: oneOf(OPEN_SIDES, raw.open),
  };
  const plain = (form.corners ?? 'sharp') === 'sharp' && (form.top ?? 'flat') === 'flat' && (form.topEdge ?? 'sharp') === 'sharp' && (form.taper ?? 'none') === 'none' && form.open !== 'bottom';
  return plain ? null : form;
}

/** A box or a cylinder joined to the part or cut out of it, by the corners of the space it takes inside the overall size (part-sketch.ts). */
export interface EnginePrimitive {
  op: 'add' | 'cut';
  kind: 'box' | 'cylinder';
  axis: 'x' | 'y' | 'z';
  lo_mm: [number, number, number];
  hi_mm: [number, number, number];
  corner_mm: number;
  label: string;
}

/** What the CAD engine's /build/part-program takes. */
export interface EnginePartProgram {
  version: 1;
  envelope_mm: [number, number, number];
  base: 'box';
  draft_deg: number;
  rounding: { vertical_mm: number; top_mm: number };
  crown_mm: number;
  shell: { wall_mm: number; open: 'bottom' | 'top' } | null;
  /** The part put together from bodies and cuts, in place of one body with the stages above. */
  solids?: EnginePrimitive[];
}

// The share of the body's size each look is built at. Assumptions: a picture gives no radius, crown or angle.
const CORNER_SHARE = { rounded: 0.12, very_rounded: 0.3 } as const;      // of the narrower side
const CROWN_SHARE = 0.15;                                                // of the height
const TOP_EDGE_OF_CORNER = 0.4, TOP_EDGE_SHARE = 0.06;                   // of the corner radius, else of the narrower side
const TAPER_DEG = { slight: 2, strong: 5 } as const;
const mm = (value: number): number => Math.round(value * 10) / 10;

/**
 * The recipe for a block or a shell whose picture shows more than a box, and what was assumed in it, in words. Null when the body is
 * built as before: no outer form, or a form of another kind (a turned part and a sheet have their own builders).
 */
export function programFromForm(shape: DrawingShape, form: OuterForm | null): Recipe | null {
  if (!form || (shape.kind !== 'block' && shape.kind !== 'shell')) return null;
  const { lengthMm: x, widthMm: y, heightMm: z } = shape;
  const narrow = Math.min(x, y);
  const assumptions: string[] = [];
  const vertical = form.corners === 'rounded' || form.corners === 'very_rounded' ? mm(CORNER_SHARE[form.corners] * narrow) : 0;
  if (vertical > 0) assumptions.push(`Corners rounded at ${vertical} mm (the picture shows ${form.corners === 'very_rounded' ? 'strongly rounded' : 'rounded'} corners; the radius is assumed).`);
  // A hollow part that is open at the top has no top: its dome and its top edge would be cut away with the opening, leaving a body
  // lower than its stated height. So a top is built only on a solid body, or on a hollow one that is open underneath.
  const topless = shape.kind === 'shell' && form.open === 'top';
  const crown = form.top === 'domed' && !topless ? mm(CROWN_SHARE * z) : 0;
  if (crown > 0) assumptions.push(`Top domed by ${crown} mm (the picture shows a domed top; its depth is assumed).`);
  const top = form.topEdge === 'rounded' && !topless ? mm(Math.min(vertical > 0 ? TOP_EDGE_OF_CORNER * vertical : TOP_EDGE_SHARE * narrow, 0.3 * z)) : 0;
  if (top > 0) assumptions.push(`Top edge rounded at ${top} mm (the picture shows a rounded edge; the radius is assumed).`);
  const draft = form.taper === 'slight' || form.taper === 'strong' ? TAPER_DEG[form.taper] : 0;
  if (draft > 0) assumptions.push(`Walls leaning in by ${draft} degrees (the picture shows ${form.taper === 'strong' ? 'strongly ' : ''}tapered walls; the angle is assumed).`);
  // A closed top that was seen (domed, or with a rounded edge) means the opening is underneath, unless the picture shows otherwise.
  const open = form.open ?? (crown > 0 || top > 0 ? 'bottom' : 'top');
  if (shape.kind === 'shell' && form.open === null) assumptions.push(`Open at the ${open} (the picture does not show which side is open).`);
  return {
    program: {
      version: 1, envelope_mm: [x, y, z], base: 'box', draft_deg: draft, rounding: { vertical_mm: vertical, top_mm: top }, crown_mm: crown,
      shell: shape.kind === 'shell' ? { wall_mm: shape.wallMm, open } : null,
    },
    assumptions, notes: [],
  };
}

/** A recipe with what was assumed in it, and what of the look is not in it. */
export interface Recipe { program: EnginePartProgram; assumptions: string[]; notes: string[] }

/**
 * The same recipe with a flat, square-edged top: tried when the body with its domed top or rounded top edge does not measure as its
 * stated size (below). Null when the recipe has neither, so there is nothing to leave out. The open side stays as it was decided.
 */
export function flatTopped(recipe: Recipe): Recipe | null {
  const { program } = recipe;
  if (program.crown_mm === 0 && program.rounding.top_mm === 0) return null;
  return {
    program: { ...program, crown_mm: 0, rounding: { ...program.rounding, top_mm: 0 } },
    assumptions: recipe.assumptions.filter(a => !a.startsWith('Top domed') && !a.startsWith('Top edge rounded')),
    notes: [...recipe.notes, 'The domed top and the rounded top edge the picture shows are not in the model: the cost analysis would measure such a body larger than it is.'],
  };
}

/**
 * True when the cost analysis will measure the built body as the size that was stated: each side within half a percent, or half a
 * millimetre. `box` is the body's bounding box as the engine's analysis measures one (largest side first). A body that measures
 * larger than it is would be costed for a larger tool and machine, so it is not used.
 */
export function measuresAsStated(program: EnginePartProgram, box: { length: number; width: number; height: number }): boolean {
  const stated = [...program.envelope_mm].sort((a, b) => b - a), measured = [box.length, box.width, box.height];
  return stated.every((side, i) => Math.abs((measured[i] ?? NaN) - side) <= Math.max(0.5, 0.005 * side));
}

/** One stage of the recipe as the engine reports it. */
export interface EngineStage { id: string; status: 'applied' | 'adjusted' | 'left_out'; why: string }

/** The stages that were not built as asked, each in the engine's own words: the person is told. */
export const stageNotes = (stages: readonly EngineStage[]): string[] => stages.filter(s => s.status !== 'applied' && s.why !== '').map(s => s.why);
/** True when the hollow that was asked for is in the model: without it the part would be costed as a solid body. */
export const hollowBuilt = (program: EnginePartProgram, stages: readonly EngineStage[]): boolean => program.shell === null || stages.some(s => s.id === 'shell' && s.status === 'applied');
