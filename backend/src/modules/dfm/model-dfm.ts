// The 3D DFM path: the part's own process engine judges its CAD analysis (machining, forging, plastic molding or sand casting, as the
// part's page asks them: cost-studio/part-dfm.service.ts), and its result is put in the unified report's shape. Nothing is judged here.
//
// Every finding stands on what the CAD engine measured on the solid: its evidence is `cad_geometry`, verified. The geometry checks the
// brief names (actual walls, tool access, undercuts, draft, interference) are reported for every part: from the engine's own check when it
// has one, else as not evaluated with why. Interference is between the parts of an assembly (/assembly/interference), never of one part.

import type { DfmCheck, DfmFinding } from './dfm-report';
import type { DfmEngine, DfmOutcome, PartDfm } from '../cost-studio/part-dfm';

/** The geometry checks of the brief and the engines' rules that answer them. */
const GEOMETRY_RULES: readonly { check: string; name: string; rules: readonly string[] }[] = [
  { check: 'ThinWall', name: 'Actual wall thickness', rules: ['ThinWall', 'ThinSection'] },
  { check: 'ToolAccess', name: 'Tool access and number of setups', rules: ['ToolAccess'] },
  { check: 'Undercut', name: 'Undercuts', rules: ['InaccessibleFeature'] },
  { check: 'Draft', name: 'Draft on walls', rules: ['InsufficientDraftAngle'] },
];

const REFERENCE: Readonly<Record<DfmEngine, string>> = {
  machining: 'machining DFM rules (tblOperationSizeRanges, machining variables, tblDrillSizeChart, tblMachiningMinWall)',
  forging: 'forging DFM rules (forging manufacturability reference)',
  'plastic molding': 'plastic molding DFM rules (molding reference data)',
  'sand casting': 'sand casting DFM rules (sand casting reference data)',
};

export const INTERFERENCE_DETAIL = 'Interference is between the placed parts of an assembly (CAD engine /assembly/interference), not within one part.';

/** The 3D findings and checks of a part's engine result. */
export function modelDfm(dfm: PartDfm): { findings: Omit<DfmFinding, 'id'>[]; checks: DfmCheck[]; notes: string[] } {
  const checks: DfmCheck[] = [];
  if (!dfm.judged) {
    const why = dfm.notes.join(' ') || `The part has no analysis the ${dfm.engine} checks can judge.`;
    for (const g of GEOMETRY_RULES) checks.push({ check: g.check, name: g.name, path: '3d', status: 'not_evaluated', detail: why });
    checks.push({ check: 'Interference', name: 'Geometric interference', path: '3d', status: 'not_evaluated', detail: INTERFERENCE_DETAIL });
    return { findings: [], checks, notes: dfm.notes };
  }
  const findings = dfm.issues.map((issue): Omit<DfmFinding, 'id'> => ({
    check: issue.rule, path: '3d', severity: issue.severity, title: issue.issue, limit: issue.limit || null, reference: REFERENCE[dfm.engine],
    recommendation: issue.advice, confidence: 'verified',
    evidence: [{ source: 'cad_geometry', ref: issue.places.length ? `${issue.places.length} place${issue.places.length === 1 ? '' : 's'} on the 3D model` : 'the 3D model', says: issue.issue, knowledge: 'verified' }],
    faces: [...new Set(issue.places.flat())],
  }));
  const byRule = new Map<string, DfmOutcome[]>();
  for (const o of dfm.outcomes) byRule.set(o.rule, [...(byRule.get(o.rule) ?? []), o]);
  const geometric = new Set(GEOMETRY_RULES.flatMap((g) => g.rules));
  // The engine's own checks, under its own rule names (a geometry rule is reported once, under the brief's name below).
  for (const [rule, outcomes] of byRule) {
    if (geometric.has(rule)) continue;
    checks.push({ check: rule, name: outcomes[0].name, path: '3d', status: worst(outcomes), detail: outcomes.map((o) => o.detail).filter(Boolean).join('; ') || `${dfm.engine} rules` });
  }
  for (const g of GEOMETRY_RULES) {
    const outcomes = g.rules.flatMap((r) => byRule.get(r) ?? []);
    checks.push(outcomes.length
      ? { check: g.check, name: g.name, path: '3d', status: worst(outcomes), detail: outcomes.map((o) => o.detail || o.name).join('; ') }
      : { check: g.check, name: g.name, path: '3d', status: 'not_evaluated', detail: `The ${dfm.engine} rules have no ${g.name.toLowerCase()} check.` });
  }
  checks.push({ check: 'Interference', name: 'Geometric interference', path: '3d', status: 'not_evaluated', detail: INTERFERENCE_DETAIL });
  return { findings, checks, notes: dfm.notes };
}

/** One outcome of several outcomes of a check: failed if any failed, passed if any passed and none failed. */
function worst(outcomes: readonly DfmOutcome[]): DfmCheck['status'] {
  if (outcomes.some((o) => o.status === 'failed')) return 'failed';
  return outcomes.some((o) => o.status === 'passed') ? 'passed' : 'not_evaluated';
}
