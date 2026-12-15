// The unified DFM report: one shape for what the drawing (2D path) and the 3D model (3D path) say about how a part can be made.
//
// Rules every producer keeps:
//   - A finding is worked by code from facts and reference tables (memory/, staged in the database). No number in a finding comes from
//     an AI: the AI's drawing reading supplies the facts (its values, each traced to the reading), never a limit or a verdict.
//   - Every finding names its evidence (where each fact came from) and its confidence: `verified` only when every fact behind it is
//     verified (a value measured on the solid, native PMI, a sheet token in a trusted unit); `inferred` when any fact is read or derived.
//   - A check that needs the solid (walls, tool access, undercuts, interference) is `unavailable` on a part that has only a drawing,
//     never `passed`. A check whose fact the drawing does not give is `not_evaluated`, and the fact is listed under `missing`.
//   - Nothing missing is filled in: a size the drawing does not give stays absent.

import type { GtolCategory } from '../bom-items/costing/shared/tolerance/process-capability';

export const DFM_REPORT_VERSION = 'dfm_1';

/** Which input a finding or check is worked from. */
export type DfmPath = '2d' | '3d';

/** How well a fact is known. */
export type Knowledge = 'verified' | 'inferred' | 'unavailable';

export type DfmSeverity = 'critical' | 'major' | 'minor';

/**
 * Where a fact comes from:
 *   drawing_reading  the AI's reading of the drawing (a value as written on it, converted to mm): inferred, it is not traced to a sheet token.
 *   drawing_derived  worked by code from other drawing facts (a through hole's depth from the part's thickness): inferred.
 *   drawing_sheet    a token of the vector sheet (sheet_v3) in a trusted unit: verified.
 *   cad_geometry     measured on the 3D model by the CAD engine: verified.
 *   cad_pmi          the model's native AP242 PMI, or a value decoded from its drawn text that an engineer approved for this content and
 *                    this file (pmi-records.ts): verified.
 */
export type EvidenceSource = 'drawing_reading' | 'drawing_derived' | 'drawing_sheet' | 'cad_geometry' | 'cad_pmi';

export interface DfmEvidence {
  source: EvidenceSource;
  /** What on that source it is: "tolerance 3", "hole 2", "feature f12 occurrence 0", "token t41". */
  ref: string;
  /** The fact as it reads: "Ø10 H7", "4X Ø6.6 through", "wall 0.8 mm". */
  says: string;
  knowledge: Exclude<Knowledge, 'unavailable'>;
}

// ── The shared engineering representation ───────────────────────────────────────────────────────────────────────────────────────

/** A size of a feature or of the part, in mm, with where it is from. */
export interface EngDimension {
  valueMm: number;
  evidence: DfmEvidence;
}

export type EngFeatureKind = 'hole' | 'threaded_hole' | 'pocket' | 'slot' | 'keyway' | 'step' | 'bore' | 'flat' | 'groove' | 'other';

/** One feature specification and how many the part has: a hole, a pocket. A size the source does not give is absent. */
export interface EngFeature {
  id: string;
  kind: EngFeatureKind;
  count: number;
  /** null: the source does not say. */
  through: boolean | null;
  thread: string | null;
  diameter?: EngDimension;
  depth?: EngDimension;
  width?: EngDimension;
  length?: EngDimension;
  cornerRadius?: EngDimension;
  evidence: DfmEvidence;
}

/** One tolerance requirement, in the capability table's terms (process-capability.ts Requirement), on a feature of a size. */
export interface EngTolerance {
  id: string;
  category: GtolCategory;
  /** +/- mm for a size tolerance, the zone in mm for a geometric one, um for a roughness. */
  value: number;
  /** The size it is graded at (ISO 286), mm; null when it is on a surface with no size. */
  sizeMm: number | null;
  /** Whether it is on a hole (an inside diameter), an outside diameter, or neither: decides which finishing operations can hold it. */
  on: 'hole' | 'outside_diameter' | 'other';
  count: number;
  evidence: DfmEvidence;
}

/** What is known of a part, from one path. Both paths fill the same shape, so a rule on it runs on either. */
export interface EngFacts {
  path: DfmPath;
  units: { unit: 'mm' | 'inch' | null; knowledge: Knowledge; why: string };
  /** The bounding size, largest first, mm; null when the source does not give all three. */
  envelopeMm: [EngDimension, EngDimension, EngDimension] | null;
  material: { stated: string; evidence: DfmEvidence } | null;
  weightKg: EngDimension | null;
  features: EngFeature[];
  tolerances: EngTolerance[];
  generalTolerance: string | null;
}

// ── The report ──────────────────────────────────────────────────────────────────────────────────────────────────────────────

export interface DfmFinding {
  /** Stable within one report: "f1", "f2" ... so a chat or a view can cite it. */
  id: string;
  /** The check that raised it (DfmCheck.check). */
  check: string;
  path: DfmPath;
  severity: DfmSeverity;
  /** What is wrong, with the count and the worst value. */
  title: string;
  /** The limit it breaks, as the reference states it. */
  limit: string | null;
  /** The reference table or rule the limit is from. */
  reference: string;
  recommendation: string;
  confidence: Exclude<Knowledge, 'unavailable'>;
  evidence: DfmEvidence[];
  /** 3D model faces of the offending instances (viewer highlight); empty on the 2D path. */
  faces: number[];
}

/**
 * One check and its outcome.
 *   passed / failed  judged.
 *   not_evaluated    the check could run on this path, but a fact or a reference table it needs is missing (said in `detail`).
 *   unavailable      the check needs an input this report does not have: the 3D model on a drawing-only part, or a drawing on a model-only part.
 */
export interface DfmCheck {
  check: string;
  name: string;
  path: DfmPath;
  status: 'passed' | 'failed' | 'not_evaluated' | 'unavailable';
  detail: string;
  /** For `unavailable`: the input it needs. */
  needs?: 'model' | 'drawing';
}

/** Something the inputs leave open, and the checks it holds back. */
export interface MissingInfo {
  what: string;
  why: string;
  path: DfmPath;
  kind: 'missing' | 'conflict' | 'unsure';
  /** The checks that could not be judged, or were judged with less confidence, because of it. */
  holds: string[];
}

export interface DfmReport {
  version: typeof DFM_REPORT_VERSION;
  /** The process the part is judged as made by (a process group: "Stock Machining", "Sand Casting"); null when none was given. */
  process: string | null;
  inputs: { drawing: boolean; model: boolean };
  findings: DfmFinding[];
  checks: DfmCheck[];
  missing: MissingInfo[];
  summary: { critical: number; major: number; minor: number; passed: number; notEvaluated: number; unavailable: number };
}

const ORDER: DfmSeverity[] = ['critical', 'major', 'minor'];

/** The report from its parts: findings ordered most severe first and numbered, the summary counted. */
export function reportOf(input: {
  process: string | null;
  inputs: DfmReport['inputs'];
  findings: Omit<DfmFinding, 'id'>[];
  checks: DfmCheck[];
  missing: MissingInfo[];
}): DfmReport {
  const findings = [...input.findings]
    .sort((a, b) => ORDER.indexOf(a.severity) - ORDER.indexOf(b.severity))
    .map((f, i) => ({ id: `f${i + 1}`, ...f }));
  const count = (s: DfmSeverity) => findings.filter((f) => f.severity === s).length;
  const status = (s: DfmCheck['status']) => input.checks.filter((c) => c.status === s).length;
  return {
    version: DFM_REPORT_VERSION,
    process: input.process,
    inputs: input.inputs,
    findings,
    checks: input.checks,
    missing: input.missing,
    summary: {
      critical: count('critical'), major: count('major'), minor: count('minor'),
      passed: status('passed'), notEvaluated: status('not_evaluated'), unavailable: status('unavailable'),
    },
  };
}

/** A finding is verified only when every fact behind it is. */
export const confidenceOf = (evidence: readonly DfmEvidence[]): Exclude<Knowledge, 'unavailable'> =>
  evidence.length > 0 && evidence.every((e) => e.knowledge === 'verified') ? 'verified' : 'inferred';
