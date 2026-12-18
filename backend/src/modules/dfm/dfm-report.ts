import type { GtolCategory } from '../bom-items/costing/shared/tolerance/process-capability';

export const DFM_REPORT_VERSION = 'dfm_1';

export type DfmPath = '2d' | '3d';

export type Knowledge = 'verified' | 'inferred' | 'unavailable';

export type DfmSeverity = 'critical' | 'major' | 'minor';

export type EvidenceSource =
  'drawing_reading' | 'drawing_derived' | 'drawing_sheet' | 'cad_geometry' | 'cad_pmi';

export interface DfmEvidence {
  source: EvidenceSource;
  ref: string;
  says: string;
  knowledge: Exclude<Knowledge, 'unavailable'>;
}

export interface EngDimension {
  valueMm: number;
  evidence: DfmEvidence;
}

export type EngFeatureKind =
  | 'hole'
  | 'threaded_hole'
  | 'pocket'
  | 'slot'
  | 'keyway'
  | 'step'
  | 'bore'
  | 'flat'
  | 'groove'
  | 'other';

export interface EngFeature {
  id: string;
  kind: EngFeatureKind;
  count: number;
  through: boolean | null;
  thread: string | null;
  diameter?: EngDimension;
  depth?: EngDimension;
  width?: EngDimension;
  length?: EngDimension;
  cornerRadius?: EngDimension;
  evidence: DfmEvidence;
}

export interface EngTolerance {
  id: string;
  category: GtolCategory;
  value: number;
  sizeMm: number | null;
  on: 'hole' | 'outside_diameter' | 'other';
  count: number;
  evidence: DfmEvidence;
}

export interface EngFacts {
  path: DfmPath;
  units: { unit: 'mm' | 'inch' | null; knowledge: Knowledge; why: string };
  envelopeMm: [EngDimension, EngDimension, EngDimension] | null;
  material: { stated: string; evidence: DfmEvidence } | null;
  weightKg: EngDimension | null;
  features: EngFeature[];
  tolerances: EngTolerance[];
  generalTolerance: string | null;
}

export interface DfmFinding {
  id: string;
  check: string;
  path: DfmPath;
  severity: DfmSeverity;
  title: string;
  limit: string | null;
  reference: string;
  recommendation: string;
  confidence: Exclude<Knowledge, 'unavailable'>;
  evidence: DfmEvidence[];
  faces: number[];
}

export interface DfmCheck {
  check: string;
  name: string;
  path: DfmPath;
  status: 'passed' | 'failed' | 'not_evaluated' | 'unavailable';
  detail: string;
  needs?: 'model' | 'drawing';
}

export interface MissingInfo {
  what: string;
  why: string;
  path: DfmPath;
  kind: 'missing' | 'conflict' | 'unsure';
  holds: string[];
}

export interface DfmReport {
  version: typeof DFM_REPORT_VERSION;
  process: string | null;
  inputs: { drawing: boolean; model: boolean };
  findings: DfmFinding[];
  checks: DfmCheck[];
  missing: MissingInfo[];
  summary: {
    critical: number;
    major: number;
    minor: number;
    passed: number;
    notEvaluated: number;
    unavailable: number;
  };
}

const ORDER: DfmSeverity[] = ['critical', 'major', 'minor'];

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
  const status = (s: DfmCheck['status']) =>
    input.checks.filter((c) => c.status === s).length;
  return {
    version: DFM_REPORT_VERSION,
    process: input.process,
    inputs: input.inputs,
    findings,
    checks: input.checks,
    missing: input.missing,
    summary: {
      critical: count('critical'),
      major: count('major'),
      minor: count('minor'),
      passed: status('passed'),
      notEvaluated: status('not_evaluated'),
      unavailable: status('unavailable'),
    },
  };
}

export const confidenceOf = (
  evidence: readonly DfmEvidence[],
): Exclude<Knowledge, 'unavailable'> =>
  evidence.length > 0 && evidence.every((e) => e.knowledge === 'verified')
    ? 'verified'
    : 'inferred';
