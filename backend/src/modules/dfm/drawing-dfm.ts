// The 2D DFM path: what a drawing alone says about making the part, as a DFM report. Pure: the reference tables and the material's
// database match are passed in (dfm.service.ts reads them).
//
// It runs, on the drawing's facts (drawing-facts.ts):
//   - tolerance and surface finish against the process (capability-checks.ts, shared with the 3D path);
//   - on a machining process, the design-for-machining rules (costing/machining/dfm/machining-dfm.ts, the same rules the 3D path runs on
//     the CAD features) on the holes, pockets and slots the drawing dimensions, and on the part's overall size and stated weight;
//   - whether the database holds the stated material for the process (process_material_groups);
//   - the drawing's own missing, unsure and conflicting dimensions.
// The checks that need the solid (actual walls, tool access, undercuts, draft, interference) are listed as unavailable: a drawing does not
// show them, and nothing is assumed in their place.

import { capabilityChecks, type CapabilityReference } from './capability-checks';
import { confidenceOf, reportOf, type DfmCheck, type DfmEvidence, type DfmFinding, type DfmReport, type EngFacts, type EngFeature } from './dfm-report';
import { drawingFacts, type DrawingFactsInput } from './drawing-facts';
import { evaluateMachiningDfm, type MachiningDfmReference } from '../bom-items/costing/machining/dfm/machining-dfm';

/** Why a check that needs the solid is not run on a drawing. */
export const NEEDS_MODEL = 'Needs the 3D model: a drawing does not show it, and it is not assumed.';

/** The checks that only the solid can answer, per kind of process. */
export function geometryChecks(machined: boolean): { check: string; name: string }[] {
  return [
    { check: 'ThinWall', name: 'Actual wall thickness' },
    { check: 'ToolAccess', name: machined ? 'Tool access and number of setups' : 'Tool access for machined features' },
    { check: 'Undercut', name: 'Undercuts' },
    ...(machined ? [] : [{ check: 'Draft', name: 'Draft on walls' }]),
    { check: 'Interference', name: 'Geometric interference' },
  ];
}

/** How the database's materials hold the drawing's stated material for the process (raw-materials stated-material.ts StatedMaterialMatch). */
export interface MaterialMatch { found: 'in_process' | 'elsewhere' | 'nowhere'; reason: string; options: string[] }

export interface DrawingDfmInput {
  reading: DrawingFactsInput;
  /** The process group the part is judged as made by. */
  process: string | null;
  /** The process is a machining process (its families are machining families). */
  machined: boolean;
  capability: CapabilityReference | null;
  capabilityMissing?: readonly string[];
  machining: MachiningDfmReference | null;
  material: MaterialMatch | null;
}

/** The drawing's features as the machining rules read CAD features: one occurrence per feature the drawing counts, sizes as dimensioned. */
function asMachiningFeatures(features: readonly EngFeature[]): Record<string, unknown>[] {
  return features.flatMap((f) => {
    const times = Math.max(1, Math.min(f.count, 500));
    if (f.kind === 'hole' || f.kind === 'threaded_hole') {
      return [{
        id: f.id, feature_type: 'SimpleHole', variant: f.kind === 'threaded_hole' ? 'threaded' : f.through ? 'through' : 'blind',
        diameter_mm: f.diameter?.valueMm, occurrences: Array.from({ length: times }, () => (f.depth ? { depth_mm: f.depth.valueMm } : {})),
      }];
    }
    const type = f.kind === 'pocket' ? 'PocketV2' : f.kind === 'slot' ? 'Slot' : f.kind === 'keyway' ? 'Keyway' : null;
    if (!type) return [];
    const o: Record<string, unknown> = { width_confined: true };
    if (f.width) o.width_mm = f.width.valueMm;
    if (f.depth) o.depth_mm = f.depth.valueMm;
    if (f.cornerRadius) o.corner_radius_mm = f.cornerRadius.valueMm;
    return [{ id: f.id, feature_type: type, occurrences: Array.from({ length: times }, () => ({ ...o })) }];
  });
}

/** The evidence behind a machining finding: the features it names (with the sizes it read), or the part's size and weight. */
function evidenceOf(featureIds: readonly string[], facts: EngFacts, rule: string): DfmEvidence[] {
  if (featureIds.length === 0) {
    return rule === 'HeavyPart' ? (facts.weightKg ? [facts.weightKg.evidence] : []) : (facts.envelopeMm ?? []).map((d) => d.evidence);
  }
  return facts.features.filter((f) => featureIds.includes(f.id)).flatMap((f) =>
    [f.evidence, ...[f.diameter, f.depth, f.width, f.cornerRadius].flatMap((d) => (d ? [d.evidence] : []))]);
}

function machiningChecks(facts: EngFacts, ref: MachiningDfmReference): { findings: Omit<DfmFinding, 'id'>[]; checks: DfmCheck[] } {
  const env = facts.envelopeMm;
  const result = evaluateMachiningDfm(asMachiningFeatures(facts.features), {
    accessMeasured: false, unmeasuredReason: NEEDS_MODEL,
    dimensionsMm: env ? env.map((d) => d.valueMm) : [], weightKg: facts.weightKg?.valueMm ?? null,
  }, ref);
  const geometric = new Set(geometryChecks(true).map((g) => g.check));
  const checks: DfmCheck[] = result.checks
    .filter((c) => !geometric.has(c.rule))
    .map((c) => ({
      check: c.rule, name: c.name, path: '2d' as const,
      // A corner check the drawing gives no radius for is the solid's to answer.
      ...(c.status === 'not_evaluated' && c.detail === NEEDS_MODEL ? { status: 'unavailable' as const, needs: 'model' as const } : { status: c.status }),
      detail: c.status === 'not_evaluated' || c.status === 'passed' ? c.detail : `${c.detail} (limit: ${c.limit}; ${c.source})`,
    }));
  const findings = result.findings.filter((f) => !geometric.has(f.rule)).map((f) => {
    const evidence = evidenceOf(f.featureIds, facts, f.rule);
    return {
      check: f.rule, path: '2d' as const, severity: f.severity, title: f.label, limit: f.limit, reference: f.source,
      recommendation: f.recommendation, confidence: confidenceOf(evidence), evidence, faces: [],
    };
  });
  return { findings, checks };
}

function materialCheck(facts: EngFacts, process: string | null, match: MaterialMatch | null): { finding: Omit<DfmFinding, 'id'> | null; check: DfmCheck } {
  const base = { check: 'MaterialForProcess', name: 'The material is one the process uses', path: '2d' as const };
  if (!facts.material) return { finding: null, check: { ...base, status: 'not_evaluated', detail: 'No material is stated on the drawing.' } };
  if (!process) return { finding: null, check: { ...base, status: 'not_evaluated', detail: 'No process to judge against.' } };
  if (!match) return { finding: null, check: { ...base, status: 'not_evaluated', detail: 'The material database could not be read.' } };
  if (match.found === 'in_process') return { finding: null, check: { ...base, status: 'passed', detail: match.reason } };
  if (match.found === 'nowhere') return { finding: null, check: { ...base, status: 'not_evaluated', detail: `${match.reason} Whether ${process} uses it is not known.` } };
  return {
    check: { ...base, status: 'failed', detail: match.reason },
    finding: {
      check: base.check, path: '2d', severity: 'major',
      title: `${facts.material.stated}: the database holds it for other processes, not ${process}`,
      limit: `the material groups linked to ${process}`, reference: 'process_material_groups (material database)',
      recommendation: match.options.length
        ? `Confirm the material, or choose one ${process} uses: closest are ${match.options.slice(0, 3).join(', ')}.`
        : `Confirm the material with the designer, or choose a process that uses it.`,
      confidence: 'inferred', evidence: [facts.material.evidence], faces: [],
    },
  };
}

/** The 2D DFM report of a drawing reading. */
export function drawingDfm(input: DrawingDfmInput): DfmReport {
  const bandOfGrade = input.capability
    ? (grade: number, sizeMm: number) => {
      const um = input.capability!.iso.find((r) => sizeMm > r.aboveMm && sizeMm <= r.upToMm)?.umByGrade.get(grade);
      return um == null ? null : um / 1000;
    }
    : undefined;
  const { facts, missing } = drawingFacts(input.reading, bandOfGrade);
  const findings: Omit<DfmFinding, 'id'>[] = [];
  const checks: DfmCheck[] = [];

  const capability = capabilityChecks(facts, input.process, input.capability, input.machined, input.capabilityMissing);
  findings.push(...capability.findings);
  checks.push(...capability.checks);
  missing.push(...capability.missing);

  if (input.machined) {
    if (input.machining) {
      const m = machiningChecks(facts, input.machining);
      findings.push(...m.findings);
      checks.push(...m.checks);
    } else {
      checks.push({ check: 'MachiningRules', name: 'Design-for-machining rules', path: '2d', status: 'not_evaluated', detail: 'The machining reference tables could not be read.' });
    }
  }

  const material = materialCheck(facts, input.process, input.material);
  if (material.finding) findings.push(material.finding);
  checks.push(material.check);

  const conflicts = missing.filter((m) => m.kind === 'conflict');
  checks.push({
    check: 'DrawingConsistency', name: 'The drawing\'s dimensions agree with each other', path: '2d',
    status: conflicts.length ? 'failed' : facts.envelopeMm ? 'passed' : 'not_evaluated',
    detail: conflicts.length
      ? `${conflicts.length} disagree: ${conflicts.map((c) => c.what).join('; ')}`
      : facts.envelopeMm ? 'No hole or feature is deeper or wider than the part where the drawing gives both.' : 'No overall size to check the features against.',
  });
  for (const c of conflicts) {
    findings.push({
      check: 'DrawingConsistency', path: '2d', severity: 'major', title: c.what, limit: null, reference: 'the drawing\'s own dimensions',
      recommendation: 'Ask the designer which dimension is right before quoting: the part cannot be made as both.',
      confidence: 'inferred', evidence: [{ source: 'drawing_reading', ref: 'dimensions', says: c.why, knowledge: 'inferred' }], faces: [],
    });
  }

  for (const g of geometryChecks(input.machined)) checks.push({ ...g, path: '2d', status: 'unavailable', needs: 'model', detail: NEEDS_MODEL });

  if (facts.units.knowledge === 'unavailable' && input.reading.units !== undefined) {
    // Every finding stands on sizes whose unit is not stated: said once on each, so none reads as settled.
    for (const f of findings) f.recommendation = `${f.recommendation} (The drawing's unit is not stated: confirm it first.)`;
  }

  return reportOf({ process: input.process, inputs: { drawing: true, model: false }, findings, checks, missing });
}

