/**
 * Stage 5 of a solid from a vector PDF drawing: what a build of a part's solid is, and when it may be the part's 3D model.
 *
 * The cad-engine builds the body from the sheet and its interpretation and measures it against the sheet (POST /drawing/build); its
 * status is the verifier's. Here the interpretation's own review is added: a solid whose interpretation an engineer must look at is never
 * `verified`, whatever the verifier found, and a sheet the model called no part drawing is not built at all. A `verified` solid is the
 * part's model at once; a `needs_review` one only once an engineer approves it. Until then the part keeps its drawing-measured cost.
 *
 * The drawing's unit is checked here once more (the engine's unit contract, drawing3d/units.py): a solid is `verified` only when the
 * engine's answer carries a unit record that is confirmed. An answer without one (an engine from before the contract) is never verified.
 *
 * A solid is built from one sheet of the drawing. When the file has other sheets that are not blank (drawing-document.ts), the solid was
 * checked against part of the drawing only: it is never `verified` by itself.
 *
 * Pure: no engine call, no database.
 */
import { documentView, unreadReason, type DrawingDocument, type DrawingDocumentView } from './drawing-document';
import type { DrawingInterpretation } from './drawing-interpretation';
import type { ModelPreview } from '../model-previews/model-previews.service';

export type DrawingModelStatus = 'building' | 'verified' | 'needs_review' | 'not_built' | 'not_vector' | 'failed';

/** A build still `building` after this long stopped with its server (a restart): it is shown as failed and may be started again. */
export const BUILD_STALE_MS = 20 * 60 * 1000;

/**
 * What unit the drawing's numbers are printed in and how that was decided, as the engine's verifier answers it (drawing3d/units.py and
 * verify.py). Every size of the solid is in millimetres: `converted` says its numbers were inches, at `mmPerUnit` (25.4).
 *   stated    a note of the drawing states the unit                      shown     no note; the title block's scale shows millimetres
 *   inferred  no note; the scale shows inches (converted, to confirm)    unknown   nothing on the sheet says it (built as millimetres)
 *   conflict  a note states one unit and the scale shows the other       mixed     both units are stated, or a size carries another unit
 * `ok`: the record can be trusted and the solid, measured against the paper at the title block's scale, is not 25.4 times off it.
 */
export interface DrawingUnits {
  unit: 'mm' | 'inch' | null;
  status: string;
  converted: boolean;
  mmPerUnit: number | null;
  why: string | null;
  ok: boolean;
  declared?: Array<{ unit: string; token: string | null; text: string }>;
  paper?: { sizes: number; agree: number; unitOff: number; result: string };
}

const TRUSTED_UNITS = new Set(['stated', 'shown']);

/** Whether a build's unit is confirmed: a trusted record of a known unit (inches converted), which the verifier's own checks agree with. */
export function unitsConfirmed(units: Partial<DrawingUnits> | null | undefined): boolean {
  if (!units || units.ok !== true || !TRUSTED_UNITS.has(String(units.status))) return false;
  return units.unit === 'mm' ? units.converted !== true : units.unit === 'inch' && units.converted === true && units.mmPerUnit === 25.4;
}

/** The engine's answer to POST /drawing/build (drawing3d/build_api.py). */
export interface EngineBuild {
  version: string;
  status: string;
  reason: string | null;
  kind: string;
  verification: { version?: string; mismatches?: string[]; views?: Array<{ checked?: boolean }>; sizes?: Array<{ ok?: boolean }>; units?: Partial<DrawingUnits> } & Record<string, unknown>;
  flags: unknown[];
  coordinates: unknown[];
  measured: unknown;
  stepBase64: string;
}

/** What is said of a build whose engine answered no unit record. */
export const NO_UNIT_RECORD = "The engine did not say what unit the drawing's numbers are in: an engineer must confirm the solid's size.";

/**
 * The build's status: the verifier's `verified` only when the drawing's unit is confirmed, every sheet of the drawing that is not blank
 * was read (`unread`: drawing-document.ts unreadSheets) and the interpretation leaves nothing for an engineer either. Every other built
 * solid is `needs_review`, with the verifier's reason first, then the unit's, then the sheets', else the interpretation's first review item.
 */
export function builtStatus(
  engine: Pick<EngineBuild, 'status' | 'reason'> & { verification?: Pick<EngineBuild['verification'], 'units'> }, interpretation: Pick<DrawingInterpretation, 'review'>,
  unread: number[] = [],
): { status: 'verified' | 'needs_review'; reason: string | null } {
  if (engine.status !== 'verified') return { status: 'needs_review', reason: engine.reason || 'The solid does not match the drawing everywhere.' };
  const units = engine.verification?.units;
  if (!unitsConfirmed(units)) return { status: 'needs_review', reason: units?.why || NO_UNIT_RECORD };
  if (unread.length > 0) return { status: 'needs_review', reason: unreadReason(unread) };
  if (interpretation.review.length === 0) return { status: 'verified', reason: null };
  return { status: 'needs_review', reason: `The drawing's interpretation needs an engineer: ${interpretation.review[0]}` };
}

/** A row of drawing_models, as read. */
export interface DrawingModelRow {
  id: string;
  bom_item_id: string;
  status: DrawingModelStatus;
  reason: string | null;
  drawing_path: string;
  sheet_version: string | null;
  interpreter: string | null;
  interpretation_model: string | null;
  builder_version: string | null;
  verifier_version: string | null;
  interpretation: DrawingInterpretation | null;
  verification: EngineBuild['verification'] | null;
  step_path: string | null;
  /** The drawing file as a document: every page classed (drawing-document.ts). Null before migration 1253, or when it could not be classed. */
  document?: DrawingDocument | null;
  approved_by: string | null;
  approved_at: string | null;
  adopted_at: string | null;
  created_at: string;
  finished_at: string | null;
}

export const DRAWING_MODEL_COLUMNS =
  'id, bom_item_id, status, reason, drawing_path, sheet_version, interpreter, interpretation_model, builder_version, verifier_version, '
  + 'interpretation, verification, document, step_path, approved_by, approved_at, adopted_at, created_at, finished_at';

/** What the pages show of the part's latest build. */
export interface DrawingModelView {
  id: string;
  status: DrawingModelStatus;
  reason: string | null;
  /** Built from the drawing the part has now (a newer drawing is built again). */
  current: boolean;
  /** The part's 3D model is this solid. */
  adopted: boolean;
  approvedAt: string | null;
  createdAt: string;
  finishedAt: string | null;
  /** What an engineer must look at: the verifier's mismatches, then the interpretation's review. */
  mismatches: string[];
  review: string[];
  /** Views checked against the solid, and printed sizes that measure on it, of how many. */
  views: { checked: number; of: number };
  sizes: { checked: number; of: number };
  versions: { sheet: string | null; interpreter: string | null; model: string | null; builder: string | null; verifier: string | null };
  /**
   * The unit the drawing's numbers are printed in, kept with the solid: `converted` when they were inches (the solid is in millimetres),
   * `confirmed` when nothing about the unit is left for an engineer, and `why` in the engine's own words. Null: no solid, or one built
   * before units were recorded.
   */
  units: { unit: 'mm' | 'inch' | null; status: string; converted: boolean; confirmed: boolean; why: string | null } | null;
  /**
   * The drawing file's sheets, each with what it is (CAD lines, a picture, notes) and which one the solid is built from. Null: the
   * file is no PDF, or it was built before its pages were classed.
   */
  document: DrawingDocumentView | null;
  /** A signed link to the solid (STEP), when one was built. */
  stepUrl: string | null;
  /**
   * The solid as a browser draws it (its mesh and picture), made by the model preview queue like any stored model: a STEP cannot be
   * drawn in the page, and an engineer approves only what they can see. Null when no solid was built.
   */
  preview: ModelPreview | null;
}

export function drawingModelView(
  row: DrawingModelRow, part: { file2dPath?: string | null; fileStepPath?: string | null }, links: { stepUrl: string | null; preview: ModelPreview | null }, now = Date.now(),
): DrawingModelView {
  const stale = row.status === 'building' && now - Date.parse(row.created_at) > BUILD_STALE_MS;
  const views = row.verification?.views ?? [];
  const sizes = row.verification?.sizes ?? [];
  return {
    id: row.id,
    status: stale ? 'failed' : row.status,
    reason: stale ? 'The build stopped before it finished: build it again.' : row.reason,
    current: !!part.file2dPath && row.drawing_path === part.file2dPath,
    adopted: !!row.adopted_at && !!row.step_path && row.step_path === part.fileStepPath,
    approvedAt: row.approved_at,
    createdAt: row.created_at,
    finishedAt: row.finished_at,
    mismatches: row.verification?.mismatches ?? [],
    review: row.interpretation?.review ?? [],
    views: { checked: views.filter(v => v.checked).length, of: views.length },
    sizes: { checked: sizes.filter(s => s.ok === true).length, of: sizes.length },
    versions: { sheet: row.sheet_version, interpreter: row.interpreter, model: row.interpretation_model, builder: row.builder_version, verifier: row.verifier_version },
    units: unitsView(row.verification?.units),
    document: documentView(row.document),
    stepUrl: links.stepUrl,
    preview: row.step_path ? links.preview : null,
  };
}

function unitsView(units: Partial<DrawingUnits> | null | undefined): DrawingModelView['units'] {
  if (!units || typeof units.status !== 'string') return null;
  return {
    unit: units.unit === 'mm' || units.unit === 'inch' ? units.unit : null, status: units.status, converted: units.converted === true,
    confirmed: unitsConfirmed(units), why: typeof units.why === 'string' ? units.why : null,
  };
}

/**
 * Whether a solid may be built for the part: it needs a drawing, and no model of its own. A part whose model is a solid built from its
 * drawing (adopted earlier) may be built again: a newer drawing, reader or verifier.
 */
export function buildRefusal(part: { file2dPath?: string | null; file3dPath?: string | null; fileStepPath?: string | null; fileBoardPath?: string | null }, adoptedSteps: string[]): string | null {
  if (!part.file2dPath) return 'The part has no drawing to build a solid from.';
  if (part.fileBoardPath) return 'The part is a board: it is measured from its board files, not built from its drawing.';
  const ownModel = part.fileStepPath ?? part.file3dPath;
  if (ownModel && !adoptedSteps.includes(part.fileStepPath ?? '')) return 'The part has its own 3D model: it is measured from it, not built from its drawing.';
  return null;
}

/** The STEP file's name: the part's name, safe for a file store, marked as built from its drawing. */
export function stepFileName(partName: string | null | undefined): string {
  const safe = (partName ?? '').normalize('NFKD').replace(/[^A-Za-z0-9._-]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 80);
  return `${safe || 'part'}-from-drawing.step`;
}
