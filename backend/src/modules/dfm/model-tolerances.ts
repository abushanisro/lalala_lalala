// The 3D path's tolerances: what the model's own PMI states, judged against the process like the drawing's. Pure.
//
// The PMI is read and placed on the model's features by auto-detect.ts detectTolerances (FeatureToleranceService.get), the same reading the
// Tolerance Editor and the costing use; nothing here reads a record again. Only an `interpretable` model record becomes a fact: native
// verified PMI, or a decoded value an engineer approved for exactly this content and this file (pmi-records.ts), in mm, with no modifier,
// on a detected feature of the kind it is about. Every other model record is listed under `missing` with the reason detectTolerances gives
// (awaiting an engineer, a conflict, an unread annotation); it is never judged and never guessed.
//
// The drawing's reading of the same tolerance is left to the model: where the reading states the same category and value on the same model
// features, the model's verified value is judged and the reading's is not judged a second time (`coveredReadings`). Where they differ,
// detectTolerances marks both for review and the conflict is listed; the drawing path still judges its own value.

import { capabilityChecks, type CapabilityReference } from './capability-checks';

import type { DfmCheck, DfmFinding, EngFacts, EngTolerance, MissingInfo } from './dfm-report';
import type { DetectedTolerance, ToleranceDetection, ToleranceReviewCode } from '../bom-items/costing/shared/tolerance/auto-detect';
import type { FeatureInstance } from '../bom-items/costing/shared/tolerance/feature-tolerances';

const HOLE_TYPES: ReadonlySet<string> = new Set(['SimpleHole', 'MultiStepHole']);

/** Review codes that mean two sources disagree, and codes that mean a value waits on a person. */
const CONFLICT: ReadonlySet<ToleranceReviewCode> = new Set<ToleranceReviewCode>(['record_conflict', 'duplicate_differs', 'drawing_cad_conflict']);
const UNSURE: ReadonlySet<ToleranceReviewCode> = new Set<ToleranceReviewCode>(['decoded_unapproved', 'stale_or_rejected']);

const same = (a: number, b: number) => Math.abs(a - b) < 1e-6;

export interface ModelTolerances {
  /** The verified tolerances, one per record and feature size. */
  tolerances: EngTolerance[];
  /** The model faces of each tolerance, by its evidence ref: the findings' viewer highlight. */
  faces: ReadonlyMap<string, number[]>;
  missing: MissingInfo[];
  /** Indexes into the drawing reading's tolerances that state the same requirement as a verified model record. */
  coveredReadings: ReadonlySet<number>;
  /** How many model records there are at all (datums and basic dimensions included). */
  records: number;
}

/** The model's verified tolerances and what of its PMI cannot be judged, from the part's tolerance detection. */
export function modelTolerances(detection: ToleranceDetection, instances: readonly FeatureInstance[]): ModelTolerances {
  const byKey = new Map(instances.flatMap((i) => (i.key ? [[i.key, i] as const] : [])));
  const model = detection.detected.filter((d) => d.origin === 'model_pmi');
  const tolerances: EngTolerance[] = [];
  const faces = new Map<string, number[]>();
  const missing: MissingInfo[] = [];
  for (const d of model) {
    if (d.status === 'not_a_requirement') continue;
    const { category, value } = d;
    if (d.status === 'review' || category == null || value == null) {
      const code = d.reviewCode;
      missing.push({
        what: `PMI ${d.stated} (${d.annotationRef})`, why: d.reason, path: '3d',
        kind: code && CONFLICT.has(code) ? 'conflict' : code && UNSURE.has(code) ? 'unsure' : 'missing', holds: ['ToleranceCapability'],
      });
      continue;
    }
    // One fact per feature size: ISO 286 grades a tolerance at the size it is on, so features of different sizes are judged apart.
    const owners = d.featureKeys.map((k) => byKey.get(k)).filter((i): i is FeatureInstance => !!i);
    const bySize = new Map<string, FeatureInstance[]>();
    for (const o of owners) {
      const size = o.sizeMm == null ? 'none' : o.sizeMm.toFixed(3);
      bySize.set(size, [...(bySize.get(size) ?? []), o]);
    }
    [...bySize.values()].forEach((group, n) => {
      const id = bySize.size > 1 ? `PMI ${d.annotationRef} (${n + 1})` : `PMI ${d.annotationRef}`;
      const approved = d.basis === 'engineer_approved' ? ', approved by an engineer' : '';
      const ref = `${id} on ${group.map((o) => o.label).join(', ')}${approved}`;
      tolerances.push({
        id, category, value, sizeMm: group[0]?.sizeMm ?? null,
        on: group.every((o) => HOLE_TYPES.has(o.featureType)) ? 'hole' : 'other', count: group.length,
        evidence: { source: 'cad_pmi', ref, says: d.stated, knowledge: 'verified' },
      });
      faces.set(ref, [...new Set(group.flatMap((o) => o.faceIds))]);
    });
  }
  return { tolerances, faces, missing, coveredReadings: coveredBy(model, detection.detected), records: model.length };
}

/** The reading's tolerances (recordId `reading:<n>`) that state a verified model record's category and value on the same features. */
function coveredBy(model: readonly DetectedTolerance[], all: readonly DetectedTolerance[]): Set<number> {
  const verified = model.flatMap((d) => (d.status === 'interpretable' && d.category && d.value != null ? [{ ...d, value: d.value }] : []));
  const out = new Set<number>();
  for (const r of all) {
    const n = /^reading:(\d+)$/.exec(r.recordId);
    const value = r.value;
    if (!n || r.status !== 'interpretable' || value == null) continue;
    if (verified.some((m) => m.category === r.category && same(m.value, value) && m.featureKeys.some((k) => r.featureKeys.includes(k)))) out.add(Number(n[1]));
  }
  return out;
}

/**
 * The model's tolerances against `process` (capability-checks.ts, the rule the drawing path runs), each finding with the faces it is on.
 * With no verified tolerance the check is not evaluated, with why.
 */
export function modelToleranceChecks(
  mt: ModelTolerances, process: string | null, ref: CapabilityReference | null, machined: boolean, refMissing: readonly string[] = [],
): { findings: Omit<DfmFinding, 'id'>[]; checks: DfmCheck[]; missing: MissingInfo[] } {
  if (mt.tolerances.length === 0) {
    const waiting = mt.missing.length;
    const detail = mt.records === 0
      ? 'The 3D model carries no PMI tolerances.'
      : `None of the model's ${mt.records} PMI record${mt.records === 1 ? '' : 's'} is a verified tolerance on a detected feature${waiting ? `; ${waiting} listed under missing information` : ''}.`;
    return { findings: [], checks: [{ check: 'ToleranceCapability', name: 'Tolerances the process holds', path: '3d', status: 'not_evaluated', detail }], missing: [] };
  }
  const facts: EngFacts = {
    path: '3d', units: { unit: 'mm', knowledge: 'verified', why: 'PMI records stated in millimetres' }, envelopeMm: null, material: null,
    weightKg: null, features: [], tolerances: mt.tolerances, generalTolerance: null,
  };
  const r = capabilityChecks(facts, process, ref, machined, refMissing);
  return {
    // A PMI record carries no roughness: only the tolerance check is the model's.
    checks: r.checks.filter((c) => c.check === 'ToleranceCapability'),
    findings: r.findings.map((f) => ({ ...f, faces: f.evidence.flatMap((e) => mt.faces.get(e.ref) ?? []) })),
    missing: r.missing,
  };
}
