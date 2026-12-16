/**
 * Where a part's geometry comes from, as one of four states that every consumer can repeat (decision record
 * docs/architecture/adr-drawing-to-cad-scope.md):
 *
 *   native         the customer's own CAD model
 *   reconstructed  a solid built from the part's drawing and made its model: verified against the drawing, or approved by an engineer
 *   estimated      a shape placed from pixels or guessed. Nothing produces one; the name exists so that nothing enters under another
 *   drawing_only   no solid: the part is read and costed from its drawing
 *
 * The state is not stored. It follows from two records that already exist and that only the server writes: the part's files, and the
 * builds from its drawing (`drawing_models`: which solid was adopted, when, on what check, approved by whom). A part's model is
 * `reconstructed` exactly when its file is the solid of an adopted build; any other model is the customer's own. So there is nothing
 * to back-fill and no second copy that could disagree: uploading a model over a reconstructed one makes the part `native` again
 * without any code knowing.
 *
 * Pure: no database.
 */
import type { DrawingModelRow } from './drawing-model';

export const GEOMETRY_STATES = ['native', 'reconstructed', 'estimated', 'drawing_only', 'none'] as const;
export type GeometryStateName = (typeof GEOMETRY_STATES)[number];

/**
 * How a reconstructed solid came to be the part's model. `unsupported`: its build record shows neither a passed check nor an approval
 * (a record changed by hand, or a fault): shown as such, never as verified.
 */
export type GeometryValidation = 'verified' | 'approved' | 'unsupported';

export interface GeometryState {
  /** Never 'estimated': no path produces one (geometryStateOf's only outputs are the four others). */
  state: Exclude<GeometryStateName, 'estimated'>;
  /** One sentence a page or a cost sheet can print as it is. */
  says: string;
  /** For a reconstructed solid: its build and how it was validated. Null for every other state. */
  reconstruction: {
    buildId: string;
    validation: GeometryValidation;
    builder: string | null;
    verifier: string | null;
    /** The unit the drawing's numbers are printed in, and whether they were converted from inches. */
    unit: 'mm' | 'inch' | null;
    unitConverted: boolean;
    approvedBy: { id: string; name: string | null } | null;
    approvedAt: string | null;
    adoptedAt: string | null;
    /** Built from the drawing the part has now (false: the drawing was replaced since). */
    fromCurrentDrawing: boolean;
  } | null;
}

interface Part { file2dPath?: string | null; file3dPath?: string | null; fileStepPath?: string | null; fileBoardPath?: string | null }
export type AdoptedBuild = Pick<DrawingModelRow, 'id' | 'status' | 'drawing_path' | 'builder_version' | 'verifier_version' | 'verification' | 'step_path' | 'approved_by' | 'approved_at' | 'adopted_at'>;

const day = (iso: string | null): string | null => (iso && !Number.isNaN(Date.parse(iso)) ? new Date(iso).toISOString().slice(0, 10) : null);

/**
 * The part's geometry state. `adopted` are the part's builds that were made its model (any order); `names` the display names of the
 * people who approved them, when known.
 */
export function geometryStateOf(part: Part, adopted: readonly AdoptedBuild[], names: ReadonlyMap<string, string> = new Map()): GeometryState {
  const model = part.fileStepPath ?? part.file3dPath ?? null;
  if (!model) {
    if (part.fileBoardPath) return { state: 'native', says: "The customer's own board files.", reconstruction: null };
    return part.file2dPath
      ? { state: 'drawing_only', says: 'No 3D model: read and costed from the drawing.', reconstruction: null }
      : { state: 'none', says: 'No 3D model and no drawing.', reconstruction: null };
  }
  // The newest adoption of this very file: a solid adopted, replaced by an upload, is no longer the part's model.
  const builds = adopted.filter(row => row.adopted_at && row.step_path && (row.step_path === part.fileStepPath || row.step_path === part.file3dPath))
    .sort((a, b) => String(b.adopted_at).localeCompare(String(a.adopted_at)));
  const build = builds.at(0);
  if (!build) return { state: 'native', says: "The customer's own CAD model.", reconstruction: null };

  const validation: GeometryValidation = build.approved_at && build.approved_by ? 'approved' : build.status === 'verified' ? 'verified' : 'unsupported';
  const units = build.verification?.units;
  const unit = units?.unit === 'mm' || units?.unit === 'inch' ? units.unit : null;
  const approver = build.approved_by ? { id: build.approved_by, name: names.get(build.approved_by) ?? null } : null;
  const on = day(build.approved_at);
  const says = validation === 'approved'
    ? `Built from the drawing, approved by ${approver?.name ?? 'an engineer'}${on ? ` on ${on}` : ''}.`
    : validation === 'verified'
      ? 'Built from the drawing and verified against it.'
      : 'Built from the drawing: its record shows neither a passed check nor an approval.';
  return {
    state: 'reconstructed', says,
    reconstruction: {
      buildId: build.id, validation, builder: build.builder_version, verifier: build.verifier_version, unit, unitConverted: units?.converted === true,
      approvedBy: validation === 'approved' ? approver : null, approvedAt: validation === 'approved' ? build.approved_at : null, adoptedAt: build.adopted_at,
      fromCurrentDrawing: !!part.file2dPath && build.drawing_path === part.file2dPath,
    },
  };
}
