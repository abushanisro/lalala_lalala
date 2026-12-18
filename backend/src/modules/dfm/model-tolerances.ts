import { capabilityChecks, type CapabilityReference } from './capability-checks';

import type {
  DfmCheck,
  DfmFinding,
  EngFacts,
  EngTolerance,
  MissingInfo,
} from './dfm-report';
import type {
  DetectedTolerance,
  ToleranceDetection,
  ToleranceReviewCode,
} from '../bom-items/costing/shared/tolerance/auto-detect';
import type { FeatureInstance } from '../bom-items/costing/shared/tolerance/feature-tolerances';

const HOLE_TYPES: ReadonlySet<string> = new Set(['SimpleHole', 'MultiStepHole']);

const CONFLICT: ReadonlySet<ToleranceReviewCode> = new Set<ToleranceReviewCode>([
  'record_conflict',
  'duplicate_differs',
  'drawing_cad_conflict',
]);
const UNSURE: ReadonlySet<ToleranceReviewCode> = new Set<ToleranceReviewCode>([
  'decoded_unapproved',
  'stale_or_rejected',
]);

const same = (a: number, b: number) => Math.abs(a - b) < 1e-6;

export interface ModelTolerances {
  tolerances: EngTolerance[];
  faces: ReadonlyMap<string, number[]>;
  missing: MissingInfo[];
  coveredReadings: ReadonlySet<number>;
  records: number;
}

export function modelTolerances(
  detection: ToleranceDetection,
  instances: readonly FeatureInstance[],
): ModelTolerances {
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
        what: `PMI ${d.stated} (${d.annotationRef})`,
        why: d.reason,
        path: '3d',
        kind:
          code && CONFLICT.has(code)
            ? 'conflict'
            : code && UNSURE.has(code)
              ? 'unsure'
              : 'missing',
        holds: ['ToleranceCapability'],
      });
      continue;
    }
    const owners = d.featureKeys
      .map((k) => byKey.get(k))
      .filter((i): i is FeatureInstance => !!i);
    const bySize = new Map<string, FeatureInstance[]>();
    for (const o of owners) {
      const size = o.sizeMm == null ? 'none' : o.sizeMm.toFixed(3);
      bySize.set(size, [...(bySize.get(size) ?? []), o]);
    }
    [...bySize.values()].forEach((group, n) => {
      const id =
        bySize.size > 1 ? `PMI ${d.annotationRef} (${n + 1})` : `PMI ${d.annotationRef}`;
      const approved = d.basis === 'engineer_approved' ? ', approved by an engineer' : '';
      const ref = `${id} on ${group.map((o) => o.label).join(', ')}${approved}`;
      tolerances.push({
        id,
        category,
        value,
        sizeMm: group[0]?.sizeMm ?? null,
        on: group.every((o) => HOLE_TYPES.has(o.featureType)) ? 'hole' : 'other',
        count: group.length,
        evidence: { source: 'cad_pmi', ref, says: d.stated, knowledge: 'verified' },
      });
      faces.set(ref, [...new Set(group.flatMap((o) => o.faceIds))]);
    });
  }
  return {
    tolerances,
    faces,
    missing,
    coveredReadings: coveredBy(model, detection.detected),
    records: model.length,
  };
}

function coveredBy(
  model: readonly DetectedTolerance[],
  all: readonly DetectedTolerance[],
): Set<number> {
  const verified = model.flatMap((d) =>
    d.status === 'interpretable' && d.category && d.value != null
      ? [{ ...d, value: d.value }]
      : [],
  );
  const out = new Set<number>();
  for (const r of all) {
    const n = /^reading:(\d+)$/.exec(r.recordId);
    const value = r.value;
    if (!n || r.status !== 'interpretable' || value == null) continue;
    if (
      verified.some(
        (m) =>
          m.category === r.category &&
          same(m.value, value) &&
          m.featureKeys.some((k) => r.featureKeys.includes(k)),
      )
    )
      out.add(Number(n[1]));
  }
  return out;
}

export function modelToleranceChecks(
  mt: ModelTolerances,
  process: string | null,
  ref: CapabilityReference | null,
  machined: boolean,
  refMissing: readonly string[] = [],
): { findings: Omit<DfmFinding, 'id'>[]; checks: DfmCheck[]; missing: MissingInfo[] } {
  if (mt.tolerances.length === 0) {
    const waiting = mt.missing.length;
    const detail =
      mt.records === 0
        ? 'The 3D model carries no PMI tolerances.'
        : `None of the model's ${mt.records} PMI record${mt.records === 1 ? '' : 's'} is a verified tolerance on a detected feature${waiting ? `; ${waiting} listed under missing information` : ''}.`;
    return {
      findings: [],
      checks: [
        {
          check: 'ToleranceCapability',
          name: 'Tolerances the process holds',
          path: '3d',
          status: 'not_evaluated',
          detail,
        },
      ],
      missing: [],
    };
  }
  const facts: EngFacts = {
    path: '3d',
    units: {
      unit: 'mm',
      knowledge: 'verified',
      why: 'PMI records stated in millimetres',
    },
    envelopeMm: null,
    material: null,
    weightKg: null,
    features: [],
    tolerances: mt.tolerances,
    generalTolerance: null,
  };
  const r = capabilityChecks(facts, process, ref, machined, refMissing);
  return {
    checks: r.checks.filter((c) => c.check === 'ToleranceCapability'),
    findings: r.findings.map((f) => ({
      ...f,
      faces: f.evidence.flatMap((e) => mt.faces.get(e.ref) ?? []),
    })),
    missing: r.missing,
  };
}
